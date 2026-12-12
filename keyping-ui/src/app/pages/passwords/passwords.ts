import { ChangeDetectorRef, Component, HostListener, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { NgClass, NgFor, NgIf, NgStyle } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription } from 'rxjs';
import {
  AttachmentMeta,
  ElectronService,
  EntryKind,
  EnvImportPlan,
  EnvImportResult,
  EnvScope,
  PasswordMeta,
  PublicCustomField
} from '../../core/electron.service';
import { PasswordCountService } from '../../core/password-count.service';
import { MasterLockService } from '../../core/master-lock.service';
import { RevealToggleComponent } from '../../components/reveal-toggle/reveal-toggle';
import { TranslatePipe } from '../../core/translate.pipe';
import { I18nService } from '../../core/i18n.service';
import { SERVICE_ICON_REGISTRY } from '../../core/icons/icon-registry';
import { resolveEntryIcon } from '../../core/icons/service-icon.resolver';
import { EntryIconService } from '../../core/icons/entry-icon.service';
import { checkEntryUrl } from '../../core/url-utils';
import { ComboboxComponent } from '../../components/combobox/combobox';
import { EntryFormComponent, folderOptions } from '../../components/entry-form/entry-form';
import { EntryFormModel, formFromEntry, patchFromForm, validateEntryForm } from '../../components/entry-form/entry-form.model';
import { VaultSuggestions, collectSuggestions } from '../../core/vault-suggestions';
import { attachmentErrorKey, fileToBase64, formatBytes, MAX_ATTACHMENT_BYTES } from '../../core/attachments';
import { folderName, joinFolder, normalizeFolderPath, parentFolder } from '../../../../core/folders';
import {
  CredentialHit,
  KindFilter,
  ProjectNode,
  SortMode,
  TreeNode,
  VaultView,
  buildProjects,
  buildTree,
  compareEntries,
  daysLeft,
  daysUntil,
  entryEnvironments,
  expiryState,
  inView,
  kindOf,
  loadRecent,
  normalizeSearch,
  pushRecent,
  searchCredentials,
  stateFor
} from './vault-view';

type StrengthFilter = 'all' | 'strong' | 'medium' | 'weak';
type Density = 'compact' | 'comfortable';
type FolderDialog =
  | { mode: 'create'; parent: string; name: string; error?: string }
  | { mode: 'rename'; path: string; name: string; error?: string }
  | { mode: 'move'; path: string; target: string; error?: string };
type EnvDialog = {
  scope: EnvScope | string;
  title: string;
  /** Solo en proyectos: entorno elegido ('' = todos). */
  project?: string;
  environment?: string;
  environments?: string[];
  names: string[]; duplicates: string[]; skipped: string[]; password: string; busy: boolean; error?: string; done?: string;
};
type MergeDialog = { items: { entry: PasswordMeta; checked: boolean }[]; label: string; project: string; busy: boolean; error?: string };
type ImportDialog = {
  text: string;
  project: string;
  environment: string;
  plan: EnvImportPlan | null;
  targets: Record<number, string>;
  busy: boolean;
  error?: string;
  result?: EnvImportResult;
};
type Preview = { name: string; kind: 'image'; dataUrl: string } | { name: string; kind: 'text'; text: string };

const DENSITY_KEY = 'keyping.density';
const EXPANDED_KEY = 'keyping.folders.expanded';
const SORT_KEY = 'keyping.sort';

@Component({
  selector: 'app-passwords',
  standalone: true,
  imports: [NgFor, NgIf, NgClass, NgStyle, FormsModule, TranslatePipe, ComboboxComponent, EntryFormComponent, RevealToggleComponent],
  templateUrl: './passwords.html',
  styleUrls: ['./passwords.scss']
})
export class PasswordsComponent implements OnInit, OnDestroy {
  @ViewChild(EntryFormComponent) editForm?: EntryFormComponent;

  loading = true;
  loadError = false;
  entries: PasswordMeta[] = [];
  explicitFolders: string[] = [];
  suggestions: VaultSuggestions = { folders: [], tags: [], usernames: [], emails: [], fieldNames: [] };

  // Vista
  view: VaultView = { type: 'all' };
  kindFilter: KindFilter = 'all';
  readonly kindList: Exclude<KindFilter, 'all'>[] = ['service', 'password', 'apiKey', 'note', 'document'];
  includeSubfolders = true;
  sort: SortMode = 'name';
  density: Density = 'compact';
  expanded = new Set<string>();
  expandedProjects = new Set<string>();
  /** Filtro de entorno de las credenciales de la ficha abierta ('' = todas). */
  credEnvFilter = '';
  recentIds: string[] = [];

  // Búsqueda y filtros (los de 1.x se mantienen)
  searchTerm = '';
  strengthFilter: StrengthFilter = 'all';
  onlyNoTwoFactor = false;
  onlyDuplicates = false;
  onlyNoChangeUrl = false;
  dateFilterMode: 'any' | 'created' | 'updated' = 'any';
  dateFrom = '';
  dateTo = '';
  filtersCollapsed = true;
  duplicateIds = new Set<string>();
  private searchIndex = new Map<string, { key: string; text: string }>();

  // Selección y detalle
  selected: PasswordMeta | null = null;
  revealed: Record<string, string | undefined> = {};
  revealedFields: Record<string, string | undefined> = {};
  copyingId: string | null = null;
  copySecondsLeft = 0;
  private copyTimer: any;
  detailError: string | null = null;
  detailNotice: string | null = null;

  // Edición
  editingDetail = false;
  editModel: EntryFormModel | null = null;
  savingEdit = false;

  // Historial
  history: PasswordMeta[] = [];
  historyLoading = false;
  historyError?: string;
  historyModalOpen = false;

  // Adjuntos
  attBusy = false;
  attError: string | null = null;
  preview: Preview | null = null;
  attUsage: { used: number; limit: number } | null = null;
  renamingAtt: { id: string; name: string } | null = null;
  readonly formatBytes = formatBytes;

  // Menús y diálogos
  folderMenu: { visible: boolean; x: number; y: number; path: string } = { visible: false, x: 0, y: 0, path: '' };
  folderDialog: FolderDialog | null = null;
  envDialog: EnvDialog | null = null;
  mergeDialog: MergeDialog | null = null;
  importDialog: ImportDialog | null = null;
  deleteConfirmEntry: PasswordMeta | null = null;
  dragEntryId: string | null = null;
  dragFolder: string | null = null;
  dropTarget: string | null = null;

  // Demo (sin entradas)
  showDemo = false;
  demoEntries: PasswordMeta[] = this.buildDemoEntries();

  private lockSub?: Subscription;
  private vaultChangedUnsub?: () => void;

  constructor(
    private es: ElectronService,
    private passwordCountSvc: PasswordCountService,
    private router: Router,
    private route: ActivatedRoute,
    private master: MasterLockService,
    private i18n: I18nService,
    private cdr: ChangeDetectorRef,
    readonly icons: EntryIconService
  ) {
    this.loadPrefs();
  }

  // ------------------------------------------------------------------ ciclo de vida

  async ngOnInit(): Promise<void> {
    this.lockSub = this.master.state$.subscribe(state => {
      if (state === 'locked') {
        this.revealed = {};
        this.revealedFields = {};
        this.preview = null;
        this.envDialog = null;
        this.importDialog = null;
      }
    });
    this.recentIds = loadRecent();
    // Cambios aprobados desde la conexión con Claude: se recarga la lista.
    this.vaultChangedUnsub = this.es.onVaultChanged(() => void this.loadEntries());
    await this.loadEntries();
    const q = this.route.snapshot.queryParamMap;
    const v = q.get('view');
    if (v === 'expiring' || v === 'pinned' || v === 'recent') this.view = { type: v };
    const preselect = q.get('select');
    if (preselect) {
      const match = this.entries.find(e => e.id === preselect);
      if (match) await this.onSelect(match);
    }
    if (q.get('attFailed')) this.detailNotice = this.t('att.error.someFailed', { count: q.get('attFailed')! });
  }

  ngOnDestroy(): void {
    this.lockSub?.unsubscribe();
    this.vaultChangedUnsub?.();
    clearInterval(this.copyTimer);
  }

  private loadPrefs(): void {
    try {
      const d = localStorage.getItem(DENSITY_KEY);
      if (d === 'compact' || d === 'comfortable') this.density = d;
      const s = localStorage.getItem(SORT_KEY);
      if (s === 'name' || s === 'updated' || s === 'created' || s === 'expires') this.sort = s;
      const ex = JSON.parse(localStorage.getItem(EXPANDED_KEY) || '[]');
      if (Array.isArray(ex)) this.expanded = new Set(ex.filter((x: unknown) => typeof x === 'string'));
    } catch {
      // preferencias por defecto
    }
  }

  private savePref(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch {
      // sin almacenamiento local
    }
  }

  async loadEntries(): Promise<void> {
    this.loading = true;
    const previouslySelectedId = this.selected?.id;
    this.loadError = false;
    try {
      try {
        this.entries = await this.es.listPasswords();
      } catch {
        // Bóveda ilegible o sesión cerrada: se informa en vez de mostrar una lista vacía o la demo.
        this.loadError = true;
        this.entries = [];
        this.showDemo = false;
        this.selected = null;
        return;
      }
      this.explicitFolders = await this.es.listFolders().catch(() => []);
      this.suggestions = collectSuggestions(this.entries, this.explicitFolders);
      this.passwordCountSvc.setLocalCount(this.entries.length);
      this.showDemo = this.entries.length === 0 && this.isDemoAllowed();
      if (previouslySelectedId && !this.showDemo) {
        this.selected = this.entries.find(e => e.id === previouslySelectedId) || null;
      }
      if (this.view.type === 'folder' && !this.suggestions.folders.includes((this.view as any).path)) {
        this.view = { type: 'all' };
      }
      await this.refreshDuplicateIndex();
      if (this.showDemo) {
        this.selected = this.demoEntries[0] || null;
        this.history = [];
        return;
      }
      if (this.selected) await this.loadHistory(this.selected.id);
      else this.history = [];
    } finally {
      this.loading = false;
    }
  }

  private async loadHistory(entryId: string): Promise<void> {
    this.historyLoading = true;
    this.historyError = undefined;
    try {
      this.history = await this.es.getPasswordHistory(entryId);
    } catch {
      this.historyError = this.t('passwords.history.error');
      this.history = [];
    } finally {
      this.historyLoading = false;
    }
  }

  private async refreshDuplicateIndex(): Promise<void> {
    this.duplicateIds = new Set<string>();
    if (!this.entries.length) return;
    const rows = (await window.keyping?.getPasswordHashes?.()) ?? [];
    const map = new Map<string, string[]>();
    for (const { id, hash } of rows) {
      if (!map.has(hash)) map.set(hash, []);
      map.get(hash)!.push(id);
    }
    for (const ids of map.values()) if (ids.length > 1) ids.forEach(id => this.duplicateIds.add(id));
  }

  // ------------------------------------------------------------------ vista, filtros y orden

  private get baseEntries(): PasswordMeta[] {
    return this.showDemo ? this.demoEntries : this.entries;
  }

  get viewEntries(): PasswordMeta[] {
    return this.baseEntries;
  }

  get tree(): TreeNode[] {
    const list = this.baseEntries.filter(e => this.kindFilter === 'all' || kindOf(e) === this.kindFilter);
    return buildTree(this.showDemo ? [] : this.explicitFolders, list, this.expanded);
  }

  get hasActiveFilters(): boolean {
    return this.onlyNoChangeUrl || this.strengthFilter !== 'all' || this.onlyNoTwoFactor || this.onlyDuplicates ||
      this.dateFilterMode !== 'any' || !!this.dateFrom || !!this.dateTo;
  }

  /** Entradas que cumplen búsqueda y filtros (sin tener en cuenta la vista ni el tipo). */
  get filteredEntries(): PasswordMeta[] {
    const term = normalizeSearch(this.searchTerm);
    const fromTs = this.parseDateInput(this.dateFrom);
    const toTs = this.parseDateInput(this.dateTo, true);
    return this.baseEntries.filter(e => {
      if (term && !this.matchesSearch(e, term)) return false;
      const isPwd = kindOf(e) === 'password';
      if (this.strengthFilter !== 'all' && (!isPwd || this.strengthLabel(e) !== this.strengthFilter)) return false;
      if (this.onlyNoTwoFactor && (!isPwd || e.twoFactorEnabled)) return false;
      if (this.onlyDuplicates && !this.duplicateIds.has(e.id)) return false;
      if (this.onlyNoChangeUrl && (!isPwd || e.passwordChangeUrl)) return false;
      if (!this.matchesDateRange(e, fromTs, toTs)) return false;
      return true;
    });
  }

  /** Lo que muestra la lista: filtros + vista (carpeta, fijados...) + tipo, ordenado. */
  get listEntries(): PasswordMeta[] {
    // Con búsqueda, se busca en toda la bóveda aunque haya una carpeta elegida (es lo que se espera).
    const view: VaultView = this.searchTerm.trim() ? { type: 'all' } : this.view;
    const opts = { includeSubfolders: this.includeSubfolders, recentIds: this.recentIds };
    return this.filteredEntries
      .filter(e => (this.kindFilter === 'all' || kindOf(e) === this.kindFilter) && inView(e, view, opts))
      .sort((a, b) => compareEntries(a, b, this.sort, view, this.recentIds));
  }

  /** Cuántos hay de cada tipo en la vista actual (con búsqueda y filtros, sin el filtro de tipo). */
  get kindCounts(): Record<KindFilter, number> {
    const c: Record<KindFilter, number> = { all: 0, service: 0, password: 0, apiKey: 0, note: 0, document: 0 };
    const view: VaultView = this.searchTerm.trim() ? { type: 'all' } : this.view;
    const opts = { includeSubfolders: this.includeSubfolders, recentIds: this.recentIds };
    for (const e of this.filteredEntries) {
      if (!inView(e, view, opts)) continue;
      c.all++;
      c[kindOf(e)]++;
    }
    return c;
  }

  get pinnedCount(): number { return this.baseEntries.filter(e => e.pinned).length; }
  get expiringCount(): number { return this.baseEntries.filter(e => expiryState(e) !== null).length; }
  get expiredCount(): number { return this.baseEntries.filter(e => expiryState(e) === 'expired').length; }
  get unfiledCount(): number { return this.baseEntries.filter(e => !normalizeFolderPath(e.folder)).length; }
  get recentCount(): number { return this.recentIds.filter(id => this.baseEntries.some(e => e.id === id)).length; }

  get viewTitle(): string {
    if (this.searchTerm.trim()) return this.t('vault.view.search');
    switch (this.view.type) {
      case 'all': return this.t('vault.view.all');
      case 'pinned': return this.t('vault.view.pinned');
      case 'recent': return this.t('vault.view.recent');
      case 'expiring': return this.t('vault.view.expiring');
      case 'unfiled': return this.t('passwords.defaultFolder');
      case 'tag': return `#${this.view.tag}`;
      case 'folder': return this.view.path.split('/').join(' › ');
      case 'project': return this.view.environment ? `${this.view.project} · ${this.view.environment}` : this.view.project;
    }
  }

  get currentFolder(): string {
    return this.view.type === 'folder' ? this.view.path : '';
  }

  get currentProject(): { project: string; environment?: string } | null {
    return this.view.type === 'project' ? { project: this.view.project, environment: this.view.environment } : null;
  }

  /** 2.1: proyectos con sus entornos (barra lateral). */
  get projects(): ProjectNode[] {
    return buildProjects(this.baseEntries);
  }

  isView(type: VaultView['type'], arg?: string, env?: string): boolean {
    if (this.view.type !== type) return false;
    if (type === 'folder') return (this.view as any).path === arg;
    if (type === 'tag') return (this.view as any).tag === arg;
    if (type === 'project') return (this.view as any).project === arg && ((this.view as any).environment || '') === (env || '');
    return true;
  }

  toggleProject(name: string, ev?: Event): void {
    ev?.stopPropagation();
    const k = name.toLocaleLowerCase();
    if (this.expandedProjects.has(k)) this.expandedProjects.delete(k);
    else this.expandedProjects.add(k);
  }

  projectExpanded(name: string): boolean {
    return this.expandedProjects.has(name.toLocaleLowerCase());
  }

  setView(view: VaultView): void {
    this.view = view;
    this.searchTerm = '';
    if (view.type === 'project') {
      this.expandedProjects.add(view.project.toLocaleLowerCase());
      this.credEnvFilter = view.environment || '';
    }
    if (view.type === 'folder') {
      // Despliega los antecesores para que la carpeta elegida se vea en el árbol.
      const segs = view.path.split('/');
      for (let i = 1; i < segs.length; i++) this.expanded.add(segs.slice(0, i).join('/'));
      this.persistExpanded();
    }
  }

  setKindFilter(k: KindFilter): void {
    this.kindFilter = this.kindFilter === k && k !== 'all' ? 'all' : k;
  }

  setSort(s: SortMode): void {
    this.sort = s;
    this.savePref(SORT_KEY, s);
  }

  toggleDensity(): void {
    this.density = this.density === 'compact' ? 'comfortable' : 'compact';
    this.savePref(DENSITY_KEY, this.density);
  }

  toggleExpanded(path: string, ev?: Event): void {
    ev?.stopPropagation();
    if (this.expanded.has(path)) this.expanded.delete(path);
    else this.expanded.add(path);
    this.persistExpanded();
  }

  private persistExpanded(): void {
    this.savePref(EXPANDED_KEY, JSON.stringify([...this.expanded]));
  }

  resetFilters(): void {
    this.strengthFilter = 'all';
    this.onlyNoTwoFactor = false;
    this.onlyDuplicates = false;
    this.onlyNoChangeUrl = false;
    this.dateFilterMode = 'any';
    this.clearDateFilter();
  }

  setStrengthFilter(level: StrengthFilter): void {
    this.strengthFilter = this.strengthFilter === level ? 'all' : level;
  }

  clearDateFilter(): void {
    this.dateFrom = '';
    this.dateTo = '';
  }

  toggleFilters(): void {
    this.filtersCollapsed = !this.filtersCollapsed;
  }

  // ------------------------------------------------------------------ búsqueda

  private matchesSearch(entry: PasswordMeta, normalizedTerm: string): boolean {
    if (!normalizedTerm) return true;
    if (this.matchesTwitterAlias(normalizedTerm)) return this.isTwitterEntry(entry);
    const haystack = this.searchHaystack(entry);
    return normalizedTerm.split(' ').every(word => haystack.includes(word));
  }

  // Texto indexado por entrada: nombre, usuario, correo, enlaces y dominios, servicio, ruta de carpetas,
  // etiquetas, tipo, variable de entorno, campos personalizados visibles (nombre y valor), nombres de los
  // ocultos y nombres de adjuntos. Se cachea por versión de la entrada.
  private searchHaystack(entry: PasswordMeta): string {
    const key = `${entry.updatedAt ?? ''}|${entry.label ?? ''}|${entry.folder ?? ''}|${(entry.tags || []).join(',')}|${entry.loginUrl ?? ''}|${entry.passwordChangeUrl ?? ''}|${(entry.attachments || []).length}`;
    const cached = this.searchIndex.get(entry.id);
    if (cached && cached.key === key) return cached.text;

    const hosts: string[] = [];
    const urls = [entry.loginUrl, entry.passwordChangeUrl, ...(entry.customFields || []).filter(f => f.type === 'url').map(f => f.value)];
    for (const url of urls) {
      const res = checkEntryUrl(url);
      if (res.ok) {
        hosts.push(res.host, res.host.replace(/^www\./, ''));
        try { hosts.push(decodeURIComponent(res.host)); } catch { /* no-op */ }
      }
    }
    const serviceId = entry.detectedService || resolveEntryIcon(entry).serviceId;
    const service = SERVICE_ICON_REGISTRY.find(s => s.id === serviceId);
    const fields: (string | undefined)[] = [
      entry.label,
      entry.username,
      entry.email,
      entry.loginUrl,
      entry.passwordChangeUrl,
      ...hosts,
      service && serviceId !== 'generic' ? service.displayName : undefined,
      entry.folder,
      (entry.folder || '').split('/').join(' '),
      ...(entry.tags || []),
      ...(entry.tags || []).map(t => `#${t}`),
      this.t('kind.' + kindOf(entry)),
      entry.envName,
      ...(entry.customFields || []).flatMap(f => (f.type === 'hidden' ? [f.name] : [f.name, f.value])),
      ...(entry.customFields || []).flatMap(f => [f.env, f.environment, f.note]),
      ...(entry.projects || []),
      entry.environment,
      ...(entry.attachments || []).map(a => a.name)
    ];
    const text = normalizeSearch(fields.filter(Boolean).join(' \u0000 '));
    this.searchIndex.set(entry.id, { key, text });
    return text;
  }

  onSearchKeydown(ev: KeyboardEvent): void {
    if (ev.key === 'Escape') {
      this.searchTerm = '';
      return;
    }
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      this.focusRow(0);
      return;
    }
    if (ev.key !== 'Enter') return;
    const first = this.listEntries[0];
    if (first) {
      ev.preventDefault();
      void this.onSelect(first);
    }
  }

  /** Flechas arriba/abajo recorren la lista; Enter abre; C copia el secreto. */
  onRowKeydown(ev: KeyboardEvent, index: number, entry: PasswordMeta): void {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      this.focusRow(index + (ev.key === 'ArrowDown' ? 1 : -1));
    } else if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      void this.onSelect(entry);
    } else if ((ev.key === 'c' || ev.key === 'C') && !ev.ctrlKey && !ev.metaKey) {
      ev.preventDefault();
      void this.onCopy(entry);
    }
  }

  private focusRow(index: number): void {
    const rows = document.querySelectorAll<HTMLElement>('.passwords-page .row-item');
    if (!rows.length) return;
    const i = Math.max(0, Math.min(rows.length - 1, index));
    rows[i].focus();
  }

  private matchesTwitterAlias(term: string): boolean {
    if (!term) return false;
    if (term === 'x') return true;
    if (term.length < 2) return false;
    return 'twitter'.startsWith(term) || term.startsWith('twit');
  }

  private isTwitterEntry(entry: PasswordMeta): boolean {
    if (entry.detectedService === 'twitterx' || entry.iconName === 'twitterx') return true;
    const label = (entry.label || '').trim().toLowerCase();
    const loginUrl = (entry.loginUrl || '').toLowerCase();
    if (label === 'x' || label.includes('twitter')) return true;
    if (loginUrl.includes('x.com') || loginUrl.includes('twitter.com')) return true;
    if ((entry.username || '').toLowerCase().includes('twitter') || (entry.email || '').toLowerCase().includes('twitter')) return true;
    return resolveEntryIcon(entry).serviceId === 'twitterx';
  }

  private parseDateInput(value: string, endOfDay = false): number | null {
    if (!value) return null;
    const ts = Date.parse(value);
    if (Number.isNaN(ts)) return null;
    return endOfDay ? ts + 24 * 60 * 60 * 1000 - 1 : ts;
  }

  private matchesDateRange(entry: PasswordMeta, from?: number | null, to?: number | null): boolean {
    const hasFrom = typeof from === 'number';
    const hasTo = typeof to === 'number';
    if (!hasFrom && !hasTo) return true;
    const created = entry.createdAt;
    const updated = entry.updatedAt || entry.createdAt;
    const target = this.dateFilterMode === 'created' ? created : this.dateFilterMode === 'updated' ? updated : Math.max(created, updated);
    if (hasFrom && target < (from as number)) return false;
    if (hasTo && target > (to as number)) return false;
    return true;
  }

  // ------------------------------------------------------------------ presentación

  kindOf(e: PasswordMeta): EntryKind {
    return kindOf(e);
  }

  isPwd(e: PasswordMeta): boolean {
    return kindOf(e) === 'password';
  }

  folderLabel(path: string | undefined): string {
    const p = normalizeFolderPath(path);
    return p ? p.split('/').join(' › ') : this.t('passwords.defaultFolder');
  }

  /** Ruta relativa a la carpeta que se está viendo (en subcarpetas), para no repetir lo obvio. */
  rowFolder(e: PasswordMeta): string {
    const p = normalizeFolderPath(e.folder);
    if (!p) return '';
    const base = this.searchTerm.trim() ? '' : this.currentFolder;
    if (base && p === base) return '';
    const rel = base && p.startsWith(base + '/') ? p.slice(base.length + 1) : p;
    return rel.split('/').join(' › ');
  }

  getSecondaryLine(entry: PasswordMeta): string | null {
    if (kindOf(entry) === 'service') {
      const who = entry.username?.trim() || entry.email?.trim();
      const n = this.credentialsOf(entry).length;
      const count = n ? (n === 1 ? this.t('cred.countOne') : this.t('cred.count', { count: n })) : '';
      return [who, count].filter(Boolean).join(' · ') || null;
    }
    if (entry.username?.trim()) return entry.username;
    if (entry.email?.trim()) return entry.email;
    if (kindOf(entry) === 'apiKey' && entry.envName) return entry.envName;
    if (kindOf(entry) === 'document' && entry.attachments?.length) {
      return this.t('att.count', { count: entry.attachments.length });
    }
    return null;
  }

  getDateLabel(entry: PasswordMeta): string {
    const hasUpdate = entry.updatedAt && entry.updatedAt !== entry.createdAt;
    const ts = hasUpdate ? entry.updatedAt! : entry.createdAt;
    return this.t(hasUpdate ? 'passwords.meta.updated' : 'passwords.meta.created', { date: this.fmtDate(ts) });
  }

  expiryState(e: PasswordMeta): 'expired' | 'expiring' | null {
    return expiryState(e);
  }

  expiryLabel(e: PasswordMeta): string {
    const d = daysLeft(e);
    if (d === null) return '';
    if (d < 0) return this.t('expiry.expiredAgo', { days: -d });
    if (d === 0) return this.t('expiry.today');
    return this.t('expiry.inDays', { days: d });
  }

  expiryDate(e: PasswordMeta): string {
    return e.expiresAt ? new Date(e.expiresAt).toLocaleDateString(this.i18n.currentLanguage) : '';
  }

  twoFactorLabel(entry: PasswordMeta): string {
    return entry.twoFactorEnabled ? this.t('common.enabled') : this.t('common.disabled');
  }

  isMultiline(v: string | undefined | null): boolean {
    return typeof v === 'string' && v.includes('\n');
  }

  maskPassword(len: number): string {
    return '•'.repeat(Math.min(Math.max(len || 8, 6), 32));
  }

  fmtDate(ts: number): string {
    try {
      return new Date(ts).toLocaleString(this.i18n.currentLanguage, { dateStyle: 'medium', timeStyle: 'short' } as any);
    } catch {
      return new Date(ts).toLocaleString();
    }
  }

  strengthLabel(entry: PasswordMeta): 'strong' | 'medium' | 'weak' {
    const mask = entry.classMask || 0;
    let variety = 0;
    for (const bit of [1, 2, 4, 8]) if (mask & bit) variety++;
    const len = entry.length || 0;
    if ((len >= 20 && variety >= 3) || (len >= 16 && variety >= 4)) return 'strong';
    if ((len >= 12 && variety >= 3) || (len >= 14 && variety >= 2)) return 'medium';
    return 'weak';
  }

  maskToChips(mask: number): string[] {
    const chips: string[] = [];
    if (mask & 1) chips.push('a-z');
    if (mask & 2) chips.push('A-Z');
    if (mask & 4) chips.push('0-9');
    if (mask & 8) chips.push('#$%');
    return chips;
  }

  secretTitleKey(e: PasswordMeta): string {
    return ({ password: 'passwords.detail.passwordTitle', apiKey: 'form.apiKey', note: 'form.noteContent', document: 'form.docNote', service: 'form.accessPassword' } as const)[kindOf(e)];
  }

  hasSecret(e: PasswordMeta): boolean {
    const k = kindOf(e);
    return (k !== 'document' && k !== 'service') || (e.length || 0) > 0;
  }

  // ------------------------------------------------------------------ credenciales (2.1)

  /** Credenciales de una entrada: campos que no son enlaces sueltos. */
  credentialsOf(e: PasswordMeta): PublicCustomField[] {
    return (e.customFields || []).filter(f => f.type !== 'url' || !!f.role);
  }

  /** Enlaces sueltos de una ficha (sin datos de credencial). */
  linksOf(e: PasswordMeta): PublicCustomField[] {
    return (e.customFields || []).filter(f => f.type === 'url' && !f.role);
  }

  /** Entornos de las credenciales de la ficha (para el filtro). */
  credEnvironments(e: PasswordMeta): string[] {
    return entryEnvironments(e);
  }

  visibleCredentials(e: PasswordMeta): PublicCustomField[] {
    const env = this.credEnvFilter.toLocaleLowerCase();
    return this.credentialsOf(e).filter(f => !env || !f.environment || f.environment.toLocaleLowerCase() === env);
  }

  fieldExpiryState(f: PublicCustomField): 'expired' | 'expiring' | null {
    return stateFor(daysUntil(f.expiresAt));
  }

  fieldExpiryLabel(f: PublicCustomField): string {
    const d = daysUntil(f.expiresAt);
    if (d === null) return '';
    if (d < 0) return this.t('expiry.expiredAgo', { days: -d });
    if (d === 0) return this.t('expiry.today');
    return this.t('expiry.inDays', { days: d });
  }

  fieldExpiryDate(f: PublicCustomField): string {
    return f.expiresAt ? new Date(f.expiresAt).toLocaleDateString(this.i18n.currentLanguage) : '';
  }

  roleLabel(f: PublicCustomField): string {
    if (f.role) return this.t('cred.role.' + f.role);
    return this.t(f.type === 'hidden' ? 'cred.role.secret' : 'fields.type.' + f.type);
  }

  /** Cuántas credenciales caducadas tiene la entrada (insignia de la lista). */
  expiredCredentials(e: PasswordMeta): number {
    return (e.customFields || []).filter(f => this.fieldExpiryState(f) === 'expired').length;
  }

  /** 2.1: credenciales que encajan con la búsqueda (se pueden copiar sin abrir la ficha). */
  get credentialHits(): CredentialHit[] {
    if (!this.searchTerm.trim()) return [];
    return searchCredentials(this.filteredEntries, this.searchTerm);
  }

  fieldOf(hit: CredentialHit): PublicCustomField | undefined {
    return hit.entry.customFields?.find(f => f.id === hit.fieldId);
  }

  async copyHit(hit: CredentialHit, ev?: Event): Promise<void> {
    const f = this.fieldOf(hit);
    if (f) await this.copyField(hit.entry, f, ev);
  }

  trackHit(_i: number, h: CredentialHit): string { return `${h.entry.id}:${h.fieldId}`; }
  trackProject(_i: number, p: ProjectNode): string { return p.name; }

  trackEntry(_i: number, e: PasswordMeta): string { return e.id; }
  trackNode(_i: number, n: TreeNode): string { return n.path; }
  trackField(_i: number, f: PublicCustomField): string { return f.id; }
  trackAtt(_i: number, a: AttachmentMeta): string { return a.id; }

  // ------------------------------------------------------------------ copiar, mostrar, abrir

  private markUsed(id: string): void {
    if (this.showDemo) return;
    this.recentIds = pushRecent(this.recentIds, id);
  }

  private startCopyCountdown(key: string): void {
    this.copyingId = key;
    this.copySecondsLeft = 20;
    clearInterval(this.copyTimer);
    this.copyTimer = setInterval(() => {
      this.copySecondsLeft--;
      if (this.copySecondsLeft <= 0) {
        clearInterval(this.copyTimer);
        this.copyingId = null;
      }
      this.cdr.markForCheck();
    }, 1000);
  }

  async onCopy(entry: PasswordMeta, ev?: Event): Promise<void> {
    ev?.stopPropagation();
    if (this.showDemo || !this.hasSecret(entry)) return;
    try {
      if (!(await this.es.copyPassword(entry.id))) return;
      this.startCopyCountdown(entry.id);
      this.markUsed(entry.id);
    } catch {
      // nada que mostrar: el portapapeles no cambió
    }
  }

  async copyText(value: string | undefined, ev?: Event): Promise<void> {
    ev?.stopPropagation();
    if (!value) return;
    try {
      await window.keyping?.copyText?.(value);
    } catch {
      // sin portapapeles
    }
  }

  async copyField(entry: PasswordMeta, f: PublicCustomField, ev?: Event): Promise<void> {
    ev?.stopPropagation();
    if (this.showDemo) return;
    if (f.type === 'hidden') {
      if (await this.es.copyField(entry.id, f.id)) {
        this.startCopyCountdown(`${entry.id}:${f.id}`);
        this.markUsed(entry.id);
      }
    } else {
      await this.copyText(f.value);
    }
  }

  async toggleField(entry: PasswordMeta, f: PublicCustomField): Promise<void> {
    if (this.showDemo) return;
    const key = `${entry.id}:${f.id}`;
    if (this.revealedFields[key] !== undefined) {
      this.revealedFields[key] = undefined;
      return;
    }
    const v = await this.es.getFieldValue(entry.id, f.id);
    if (v !== null) {
      this.revealedFields[key] = v;
      this.markUsed(entry.id);
    }
  }

  async toggleShow(entry: PasswordMeta): Promise<void> {
    if (this.showDemo) return;
    if (this.revealed[entry.id] !== undefined) {
      this.revealed[entry.id] = undefined;
      return;
    }
    try {
      const pwd = await this.es.getPassword(entry.id);
      if (pwd !== null) {
        this.revealed[entry.id] = pwd;
        this.markUsed(entry.id);
      }
    } catch {
      // sesión cerrada
    }
  }

  async openUrl(url: string | undefined, ev?: Event, entry?: PasswordMeta): Promise<void> {
    ev?.stopPropagation();
    if (this.showDemo || !url) return;
    try {
      await this.es.openExternal(url);
      if (entry) this.markUsed(entry.id);
    } catch {
      // enlace no válido: el proceso principal lo rechaza
    }
  }

  /** Acceso directo desde la lista: abre el enlace para cambiar la contraseña sin pasar por el detalle. */
  async openChangeUrl(entry: PasswordMeta, ev?: Event): Promise<void> {
    ev?.stopPropagation();
    ev?.preventDefault();
    if (this.showDemo || !entry.passwordChangeUrl) return;
    await this.openUrl(entry.passwordChangeUrl, undefined, entry);
  }

  async togglePin(entry: PasswordMeta, ev?: Event): Promise<void> {
    ev?.stopPropagation();
    if (this.showDemo) return;
    try {
      const updated = await this.es.updateEntry(entry.id, { pinned: !entry.pinned });
      this.replaceEntry(entry.id, updated);
    } catch {
      this.detailError = this.t('passwords.error.saveFailed');
    }
  }

  private replaceEntry(oldId: string, updated: PasswordMeta): void {
    this.entries = this.entries.map(e => (e.id === oldId ? { ...updated } : e));
    if (!this.entries.some(e => e.id === updated.id)) this.entries.push(updated);
    if (this.selected?.id === oldId) this.selected = this.entries.find(e => e.id === updated.id) || null;
    this.suggestions = collectSuggestions(this.entries, this.explicitFolders);
  }

  // ------------------------------------------------------------------ selección y detalle

  async onSelect(entry: PasswordMeta): Promise<void> {
    if (this.editingDetail && this.selected?.id !== entry.id) this.cancelDetailEdit();
    if (this.selected?.id !== entry.id) {
      const env = this.view.type === 'project' ? this.view.environment || '' : '';
      this.credEnvFilter = env && entryEnvironments(entry).includes(env.toLocaleLowerCase()) ? env : '';
    }
    this.selected = entry;
    this.detailError = null;
    this.attError = null;
    this.renamingAtt = null;
    if (this.showDemo) {
      this.history = [];
      return;
    }
    await this.loadHistory(entry.id);
  }

  closeDetail(): void {
    this.cancelDetailEdit();
    this.selected = null;
  }

  async startDetailEdit(): Promise<void> {
    if (this.showDemo || !this.selected) return;
    const e = this.selected;
    const hidden: Record<string, string> = {};
    for (const f of e.customFields || []) {
      if (f.type === 'hidden') hidden[f.id] = (await this.es.getFieldValue(e.id, f.id)) ?? '';
    }
    this.editModel = formFromEntry(e, hidden);
    // Las notas y documentos se editan sobre el texto actual; contraseñas y claves se dejan en blanco
    // (vacío = sin cambios), como en 1.x.
    if (kindOf(e) === 'note' || kindOf(e) === 'document') this.editModel.secret = (await this.es.getPassword(e.id)) ?? '';
    this.editingDetail = true;
    this.detailError = null;
  }

  cancelDetailEdit(): void {
    this.editingDetail = false;
    this.editModel = null;
    this.detailError = null;
  }

  async saveDetailEdit(): Promise<void> {
    if (this.showDemo || !this.selected || !this.editModel || this.savingEdit) return;
    const err = this.editForm?.validate() ?? validateEntryForm(this.editModel, 'edit')?.error ?? null;
    if (err) {
      this.detailError = this.t(err);
      return;
    }
    const before = this.selected;
    const m = this.editModel;
    const patch = patchFromForm(m);
    const icon = this.icons.resolveForSave(before, patch);
    this.savingEdit = true;
    this.detailError = null;
    let currentId = before.id;
    try {
      const kind = kindOf(before);
      const secretChanged = (kind === 'note' || kind === 'document')
        ? m.secret !== ((await this.es.getPassword(before.id)) ?? '')
        : !!m.secret;
      if (secretChanged) {
        const updated = await this.es.updatePassword(currentId, m.secret);
        if (updated.id !== currentId) {
          delete this.revealed[currentId];
          currentId = updated.id;
        }
      }
      const updated = await this.es.updateEntry(currentId, { ...patch, ...icon });
      this.revealed = {};
      this.revealedFields = {};
      this.editingDetail = false;
      this.editModel = null;
      await this.loadEntries();
      this.selected = this.entries.find(e => e.id === updated.id) || null;
      if (this.selected) await this.loadHistory(this.selected.id);
    } catch (e) {
      const msg = String((e as any)?.message || '');
      this.detailError = this.t(msg.includes('invalid-url') ? 'passwords.error.invalidUrl'
        : msg.includes('invalid-env-name') ? 'form.error.envName'
        : msg.includes('invalid-password') ? 'form.error.kindChange'
        : 'passwords.error.saveFailed');
      if (currentId !== before.id) {
        await this.loadEntries();
        this.selected = this.entries.find(x => x.id === currentId) || this.selected;
      }
    } finally {
      this.savingEdit = false;
    }
  }

  // ------------------------------------------------------------------ eliminar

  requestDelete(entry: PasswordMeta): void {
    if (!this.showDemo) this.deleteConfirmEntry = entry;
  }

  cancelDelete(): void {
    this.deleteConfirmEntry = null;
  }

  async confirmDelete(): Promise<void> {
    const entry = this.deleteConfirmEntry;
    if (!entry) return;
    this.deleteConfirmEntry = null;
    const order = this.listEntries.map(e => e.id);
    await this.es.deletePassword(entry.id);
    this.entries = this.entries.filter(e => e.id !== entry.id);
    this.passwordCountSvc.setLocalCount(this.entries.length);
    delete this.revealed[entry.id];
    if (this.selected?.id === entry.id) {
      const i = order.indexOf(entry.id);
      const nextId = order[i + 1] ?? order[i - 1];
      this.selected = this.entries.find(e => e.id === nextId) || null;
      this.cancelDetailEdit();
    }
    this.showDemo = this.entries.length === 0 && this.isDemoAllowed();
    this.suggestions = collectSuggestions(this.entries, this.explicitFolders);
    if (this.selected) await this.loadHistory(this.selected.id);
    await this.refreshDuplicateIndex();
  }

  // ------------------------------------------------------------------ historial

  async onRestoreVersion(entry: PasswordMeta): Promise<void> {
    if (this.showDemo) return;
    try {
      const restored = await this.es.restorePasswordVersion(entry.id);
      this.revealed = {};
      this.revealedFields = {};
      await this.loadEntries();
      const match = this.entries.find(e => e.id === restored.id);
      if (match) await this.onSelect(match);
    } catch {
      this.historyError = this.t('passwords.history.error');
    }
  }

  async onClearHistory(): Promise<void> {
    if (this.showDemo || !this.selected) return;
    if (!confirm(this.t('passwords.history.confirmClear'))) return;
    await this.es.clearPasswordHistory(this.selected.id);
    await this.loadEntries();
  }

  openHistoryModal(): void {
    if (!this.showDemo && this.history.length) this.historyModalOpen = true;
  }

  closeHistoryModal(): void {
    this.historyModalOpen = false;
  }

  hiddenFieldsOf(e: PasswordMeta): PublicCustomField[] {
    return (e.customFields || []).filter(f => f.type === 'hidden');
  }

  // ------------------------------------------------------------------ adjuntos

  private async refreshAttachmentUsage(): Promise<void> {
    try {
      this.attUsage = await this.es.getAttachmentUsage();
    } catch {
      this.attUsage = null;
    }
  }

  async pickAttachments(): Promise<void> {
    if (this.showDemo || !this.selected || this.attBusy) return;
    this.attBusy = true;
    this.attError = null;
    try {
      const res = await this.es.pickAttachments(this.selected.id);
      if (res.rejected.length) {
        this.attError = res.rejected.map(r => `${r.name}: ${this.t(attachmentErrorKey(r.reason), { max: formatBytes(MAX_ATTACHMENT_BYTES) })}`).join(' · ');
      }
      if (res.added.length) await this.reloadSelected();
    } finally {
      this.attBusy = false;
    }
  }

  onDetailDragOver(ev: DragEvent): void {
    if (this.selected && !this.showDemo && ev.dataTransfer?.types?.includes('Files')) {
      ev.preventDefault();
      this.dropTarget = '__detail__';
    }
  }

  onDetailDragLeave(): void {
    if (this.dropTarget === '__detail__') this.dropTarget = null;
  }

  async onDetailDrop(ev: DragEvent): Promise<void> {
    if (!this.selected || this.showDemo) return;
    const files = Array.from(ev.dataTransfer?.files || []);
    if (!files.length) return;
    ev.preventDefault();
    this.dropTarget = null;
    this.attBusy = true;
    this.attError = null;
    const errors: string[] = [];
    let added = 0;
    for (const file of files.slice(0, 20)) {
      if (file.size > MAX_ATTACHMENT_BYTES) {
        errors.push(`${file.name}: ${this.t('att.error.tooLarge', { max: formatBytes(MAX_ATTACHMENT_BYTES) })}`);
        continue;
      }
      try {
        await this.es.addAttachmentData(this.selected.id, { name: file.name, mime: file.type || undefined, dataBase64: await fileToBase64(file) });
        added++;
      } catch (err) {
        errors.push(`${file.name}: ${this.t(attachmentErrorKey(err), { max: formatBytes(MAX_ATTACHMENT_BYTES) })}`);
      }
    }
    this.attBusy = false;
    if (errors.length) this.attError = errors.join(' · ');
    if (added) await this.reloadSelected();
  }

  private async reloadSelected(): Promise<void> {
    const id = this.selected?.id;
    await this.loadEntries();
    this.selected = this.entries.find(e => e.id === id) || this.selected;
    await this.refreshAttachmentUsage();
  }

  async saveAttachment(a: AttachmentMeta): Promise<void> {
    if (!this.selected) return;
    try {
      await this.es.saveAttachment(this.selected.id, a.id);
      this.markUsed(this.selected.id);
    } catch (err) {
      this.attError = this.t(attachmentErrorKey(err));
    }
  }

  canPreview(a: AttachmentMeta): boolean {
    return /^(image\/(png|jpeg|gif|webp|bmp)|text\/plain)$/.test(a.mime);
  }

  async previewAttachment(a: AttachmentMeta): Promise<void> {
    if (!this.selected) return;
    try {
      const p = await this.es.previewAttachment(this.selected.id, a.id);
      if (!p) return;
      this.preview = p.kind === 'image' ? { name: a.name, kind: 'image', dataUrl: p.dataUrl } : { name: a.name, kind: 'text', text: p.text };
      this.markUsed(this.selected.id);
    } catch (err) {
      this.attError = this.t(attachmentErrorKey(err));
    }
  }

  closePreview(): void {
    this.preview = null;
  }

  startRenameAttachment(a: AttachmentMeta): void {
    this.renamingAtt = { id: a.id, name: a.name };
  }

  async confirmRenameAttachment(): Promise<void> {
    if (!this.selected || !this.renamingAtt) return;
    const { id, name } = this.renamingAtt;
    this.renamingAtt = null;
    if (!name.trim()) return;
    await this.es.renameAttachment(this.selected.id, id, name.trim());
    await this.reloadSelected();
  }

  async removeAttachment(a: AttachmentMeta): Promise<void> {
    if (!this.selected) return;
    if (!confirm(this.t('att.removeConfirm', { name: a.name }))) return;
    await this.es.removeAttachment(this.selected.id, a.id);
    await this.reloadSelected();
  }

  // ------------------------------------------------------------------ carpetas

  onFolderContextMenu(ev: MouseEvent, path: string): void {
    ev.preventDefault();
    ev.stopPropagation();
    if (this.showDemo) return;
    this.folderMenu = { visible: true, x: Math.min(ev.clientX, window.innerWidth - 240), y: Math.min(ev.clientY, window.innerHeight - 280), path };
  }

  openFolderMenu(ev: MouseEvent, path: string): void {
    const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    this.onFolderContextMenu({ preventDefault() {}, stopPropagation() {}, clientX: r.right, clientY: r.bottom } as any, path);
    ev.stopPropagation();
  }

  closeFolderMenu(): void {
    if (this.folderMenu.visible) this.folderMenu = { visible: false, x: 0, y: 0, path: '' };
  }

  newFolder(parent = ''): void {
    this.closeFolderMenu();
    this.folderDialog = { mode: 'create', parent, name: '' };
  }

  renameFolder(path: string): void {
    this.closeFolderMenu();
    this.folderDialog = { mode: 'rename', path, name: folderName(path) };
  }

  moveFolderDialog(path: string): void {
    this.closeFolderMenu();
    this.folderDialog = { mode: 'move', path, target: parentFolder(path) };
  }

  get moveTargets() {
    const d = this.folderDialog;
    const from = d && d.mode === 'move' ? d.path : '';
    return folderOptions(this.suggestions.folders.filter(f => f !== from && !f.startsWith(from + '/')));
  }

  async confirmFolderDialog(): Promise<void> {
    const d = this.folderDialog;
    if (!d) return;
    try {
      if (d.mode === 'create') {
        const name = d.name.trim();
        if (!name) return void (d.error = this.t('passwords.folder.renameEmpty'));
        const path = await this.es.createFolder(joinFolder(d.parent, name));
        this.folderDialog = null;
        await this.loadEntries();
        this.setView({ type: 'folder', path });
      } else if (d.mode === 'rename') {
        const name = d.name.trim().replace(/\//g, '-');
        if (!name) return void (d.error = this.t('passwords.folder.renameEmpty'));
        const to = joinFolder(parentFolder(d.path), name);
        await this.es.moveFolder(d.path, to);
        this.folderDialog = null;
        this.remapExpanded(d.path, to);
        await this.loadEntries();
        if (this.view.type === 'folder' && (this.view.path === d.path || this.view.path.startsWith(d.path + '/'))) {
          this.setView({ type: 'folder', path: to + this.view.path.slice(d.path.length) });
        }
      } else {
        const to = joinFolder(d.target, folderName(d.path));
        await this.es.moveFolder(d.path, to);
        this.folderDialog = null;
        this.remapExpanded(d.path, to);
        await this.loadEntries();
        this.setView({ type: 'folder', path: to });
      }
    } catch (err) {
      d.error = this.t(String((err as any)?.message || '').includes('folder-into-itself') ? 'folder.error.intoItself' : 'passwords.error.saveFailed');
    }
  }

  private remapExpanded(from: string, to: string): void {
    const next = new Set<string>();
    for (const p of this.expanded) {
      if (p === from || p.startsWith(from + '/')) next.add(to + p.slice(from.length));
      else next.add(p);
    }
    this.expanded = next;
    this.persistExpanded();
  }

  async deleteFolder(path: string): Promise<void> {
    this.closeFolderMenu();
    const parent = parentFolder(path);
    const ok = confirm(this.t('folder.deleteConfirm', { folder: this.folderLabel(path), target: this.folderLabel(parent) }));
    if (!ok) return;
    await this.es.deleteFolder(path);
    if (this.view.type === 'folder' && (this.view.path === path || this.view.path.startsWith(path + '/'))) {
      this.view = parent ? { type: 'folder', path: parent } : { type: 'all' };
    }
    await this.loadEntries();
  }

  addInFolder(path: string): void {
    this.closeFolderMenu();
    this.router.navigate(['/add'], { queryParams: { folder: path } });
  }

  goToAddPassword(): void {
    if (this.showDemo) return;
    const folder = this.currentFolder;
    this.router.navigate(['/add'], folder ? { queryParams: { folder } } : {});
  }

  // Arrastrar: una entrada a una carpeta la mueve; una carpeta a otra la convierte en subcarpeta.
  onEntryDragStart(entry: PasswordMeta, ev: DragEvent): void {
    if (this.showDemo) return;
    this.dragEntryId = entry.id;
    ev.dataTransfer?.setData('text/plain', entry.label || entry.id);
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move';
  }

  onFolderDragStart(path: string, ev: DragEvent): void {
    if (this.showDemo) return;
    this.dragFolder = path;
    ev.dataTransfer?.setData('text/plain', path);
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move';
  }

  onDragEnd(): void {
    this.dragEntryId = null;
    this.dragFolder = null;
    this.dropTarget = null;
  }

  onTreeDragOver(target: string, ev: DragEvent): void {
    if (this.dragEntryId || (this.dragFolder && this.dragFolder !== target && !target.startsWith(this.dragFolder + '/'))) {
      ev.preventDefault();
      this.dropTarget = target;
    }
  }

  async onTreeDrop(target: string, ev: DragEvent): Promise<void> {
    ev.preventDefault();
    const entryId = this.dragEntryId;
    const folder = this.dragFolder;
    this.onDragEnd();
    try {
      if (entryId) {
        const entry = this.entries.find(e => e.id === entryId);
        if (!entry || normalizeFolderPath(entry.folder) === target) return;
        const updated = await this.es.updateEntry(entryId, { folder: target });
        this.replaceEntry(entryId, updated);
      } else if (folder && folder !== target && !target.startsWith(folder + '/')) {
        const to = joinFolder(target, folderName(folder));
        if (to === folder) return;
        await this.es.moveFolder(folder, to);
        this.remapExpanded(folder, to);
        if (target) this.expanded.add(target);
        await this.loadEntries();
      }
    } catch {
      this.detailError = this.t('passwords.error.saveFailed');
    }
  }

  // ------------------------------------------------------------------ .env

  async openEnvDialog(path: string): Promise<void> {
    this.closeFolderMenu();
    try {
      const p = await this.es.previewEnv(path);
      this.envDialog = { scope: path, title: this.folderLabel(path), names: p.names, duplicates: p.duplicates, skipped: p.skipped || [], password: '', busy: false };
    } catch {
      this.detailError = this.t('passwords.error.saveFailed');
    }
  }

  /** 2.1: .env de un proyecto (y entorno): junta las credenciales de todas sus fichas. */
  async openProjectEnvDialog(project: string, environment = ''): Promise<void> {
    const node = this.projects.find(p => p.name.toLocaleLowerCase() === project.toLocaleLowerCase());
    const environments = node?.environments.map(e => e.name) || [];
    this.envDialog = { scope: { project }, title: project, project, environment, environments, names: [], duplicates: [], skipped: [], password: '', busy: false };
    await this.refreshProjectEnv();
  }

  async refreshProjectEnv(): Promise<void> {
    const d = this.envDialog;
    if (!d || !d.project) return;
    d.scope = d.environment ? { project: d.project, environment: d.environment } : { project: d.project };
    d.done = undefined;
    d.error = undefined;
    try {
      const p = await this.es.previewEnv(d.scope);
      d.names = p.names;
      d.duplicates = p.duplicates;
      d.skipped = p.skipped || [];
    } catch {
      d.error = this.t('env.error.generic');
    }
  }

  closeEnvDialog(): void {
    if (this.envDialog) this.envDialog.password = '';
    this.envDialog = null;
  }

  async runEnv(action: 'copy' | 'save'): Promise<void> {
    const d = this.envDialog;
    if (!d || d.busy || !d.password) return;
    d.busy = true;
    d.error = undefined;
    d.done = undefined;
    try {
      if (action === 'copy') {
        const r = await this.es.copyEnv(d.scope, d.password);
        d.done = this.t('env.copied', { count: r.count });
      } else {
        const r = await this.es.saveEnv(d.scope, d.password);
        d.done = r.saved ? this.t('env.saved', { count: r.count }) : undefined;
      }
      d.password = '';
    } catch (err) {
      const msg = String((err as any)?.message || '');
      d.error = this.t(msg.includes('env-wrong-password') ? 'env.error.password' : msg.includes('env-cooldown') ? 'env.error.cooldown' : 'env.error.generic');
    } finally {
      d.busy = false;
    }
  }

  // ------------------------------------------------------------------ juntar en una ficha (2.1)

  /** Abre «Juntar en una ficha» con las entradas de una carpeta (y subcarpetas) ya marcadas. */
  openMergeDialog(path: string): void {
    this.closeFolderMenu();
    if (this.showDemo) return;
    const items = this.entries
      .filter(e => inView(e, { type: 'folder', path }, { includeSubfolders: true, recentIds: [] }))
      .sort((a, b) => compareEntries(a, b, 'name', { type: 'all' }, []))
      .map(entry => ({ entry, checked: true }));
    const base = items.find(i => kindOf(i.entry) === 'service') || items.find(i => kindOf(i.entry) === 'password');
    const project = path.split('/')[0] && this.suggestions.projects?.some(p => p.toLocaleLowerCase() === path.split('/')[0].toLocaleLowerCase()) ? path.split('/')[0] : '';
    this.mergeDialog = { items, label: base?.entry.label || folderName(path), project, busy: false };
  }

  /** Lo que pasa con cada entrada al juntarla (para explicarlo en el diálogo). */
  mergeRole(e: PasswordMeta, d: MergeDialog): string {
    const base = d.items.find(i => i.checked && kindOf(i.entry) === 'service') || d.items.find(i => i.checked && kindOf(i.entry) === 'password');
    if (base?.entry.id === e.id) return this.t('merge.asAccess');
    return this.t('merge.asCredential');
  }

  get mergeCount(): number {
    return this.mergeDialog?.items.filter(i => i.checked).length || 0;
  }

  async confirmMerge(): Promise<void> {
    const d = this.mergeDialog;
    if (!d || d.busy) return;
    const ids = d.items.filter(i => i.checked).map(i => i.entry.id);
    if (ids.length < 2) return void (d.error = this.t('merge.error.two'));
    d.busy = true;
    d.error = undefined;
    try {
      const res = await this.es.mergeIntoService(ids, { label: d.label.trim() || undefined, projects: d.project.trim() ? [d.project.trim()] : [] });
      this.mergeDialog = null;
      await this.loadEntries();
      await this.passwordCountSvc.refreshFromDisk();
      const created = this.entries.find(e => e.id === res.entry.id);
      if (created) await this.onSelect(created);
      this.detailNotice = this.t('merge.done', { count: res.merged + 1 });
    } catch (err) {
      const msg = String((err as any)?.message || '');
      d.error = this.t(msg.includes('too-many') ? 'merge.error.tooMany' : msg.includes('too-long') ? 'merge.error.tooLong' : 'passwords.error.saveFailed');
    } finally {
      if (this.mergeDialog) this.mergeDialog.busy = false;
    }
  }

  // ------------------------------------------------------------------ importar .env (2.1)

  openImportDialog(): void {
    if (this.showDemo) return;
    const p = this.currentProject;
    this.importDialog = { text: '', project: p?.project || '', environment: p?.environment || '', plan: null, targets: {}, busy: false };
  }

  closeImportDialog(): void {
    if (this.importDialog) this.importDialog.text = '';
    this.importDialog = null;
  }

  async onImportFile(ev: Event): Promise<void> {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) await this.loadImportFile(file);
  }

  async onImportDrop(ev: DragEvent): Promise<void> {
    ev.preventDefault();
    const file = ev.dataTransfer?.files?.[0];
    if (file) await this.loadImportFile(file);
  }

  private async loadImportFile(file: File): Promise<void> {
    const d = this.importDialog;
    if (!d) return;
    if (file.size > 512 * 1024) return void (d.error = this.t('envImport.error.tooLarge'));
    d.text = await file.text();
    await this.previewImport();
  }

  async previewImport(): Promise<void> {
    const d = this.importDialog;
    if (!d || d.busy) return;
    d.error = undefined;
    d.result = undefined;
    if (!d.text.trim()) return void (d.plan = null);
    d.busy = true;
    try {
      d.plan = await this.es.envImportPreview(d.text, { project: d.project.trim() || undefined, environment: d.environment.trim() || undefined, targets: d.targets });
      if (!d.plan.items.length) d.error = this.t('envImport.error.empty');
    } catch {
      d.error = this.t('envImport.error.generic');
    } finally {
      d.busy = false;
    }
  }

  /** Destinos posibles de una línea: fichas de servicio existentes, una nueva y no importar. */
  get importTargets(): { value: string; label: string }[] {
    const fichas = this.entries
      .filter(e => kindOf(e) === 'service')
      .sort((a, b) => (a.label || '').localeCompare(b.label || ''))
      .map(e => ({ value: e.id, label: e.label || this.t('passwords.list.noLabel') }));
    return fichas;
  }

  async setImportTarget(line: number, target: string): Promise<void> {
    const d = this.importDialog;
    if (!d) return;
    d.targets = { ...d.targets, [line]: target };
    await this.previewImport();
  }

  get importCounts(): { add: number; update: number; same: number; skip: number } {
    const c = { add: 0, update: 0, same: 0, skip: 0 };
    for (const i of this.importDialog?.plan?.items || []) c[i.action]++;
    return c;
  }

  async applyImport(): Promise<void> {
    const d = this.importDialog;
    if (!d || d.busy || !d.plan) return;
    d.busy = true;
    d.error = undefined;
    try {
      d.result = await this.es.envImportApply(d.text, { project: d.project.trim() || undefined, environment: d.environment.trim() || undefined, targets: d.targets });
      d.text = '';
      d.plan = null;
      await this.loadEntries();
      await this.passwordCountSvc.refreshFromDisk();
    } catch {
      d.error = this.t('envImport.error.generic');
    } finally {
      d.busy = false;
    }
  }

  // ------------------------------------------------------------------ eventos globales

  @HostListener('document:click')
  onDocumentClick(): void {
    this.closeFolderMenu();
  }

  @HostListener('document:keydown.escape', ['$event'])
  onEsc(ev: KeyboardEvent | Event): void {
    (ev as KeyboardEvent).stopPropagation?.();
    if (this.preview) return void (this.preview = null);
    if (this.envDialog) return this.closeEnvDialog();
    if (this.importDialog) return this.closeImportDialog();
    if (this.mergeDialog) return void (this.mergeDialog = null);
    if (this.folderDialog) return void (this.folderDialog = null);
    if (this.historyModalOpen) return this.closeHistoryModal();
    this.closeFolderMenu();
    this.cancelDelete();
  }

  @HostListener('document:kp-toggle-filters', ['$event'])
  onToggleFilters(ev: Event): void {
    const open = (ev as CustomEvent<{ open?: boolean }>).detail?.open;
    this.filtersCollapsed = typeof open === 'boolean' ? !open : !this.filtersCollapsed;
  }

  @HostListener('document:kp-demo-disable')
  onDemoDisable(): void {
    if (!this.showDemo) return;
    this.showDemo = false;
    this.selected = null;
    this.history = [];
  }

  @HostListener('document:kp-demo-enable')
  async onDemoEnable(): Promise<void> {
    if (this.entries.length > 0) return;
    this.showDemo = true;
    this.selected = this.demoEntries[0] || null;
    this.history = [];
    this.cdr.markForCheck();
  }

  @HostListener('document:kp-select-first-password')
  async onSelectFirstPassword(): Promise<void> {
    const first = this.listEntries[0];
    if (!first) return;
    await this.onSelect(first);
    this.cdr.markForCheck();
  }

  // ------------------------------------------------------------------ utilidades

  private t(key: string, params?: Record<string, string | number>): string {
    return this.i18n.translate(key, params);
  }

  private isDemoAllowed(): boolean {
    try {
      return localStorage.getItem('keyping.demo.disabled') !== '1';
    } catch {
      return true;
    }
  }

  private buildDemoEntries(): PasswordMeta[] {
    const now = Date.now();
    const mk = (id: string, label: string, folder: string, extra: Partial<PasswordMeta> = {}): PasswordMeta => ({
      id, label, folder, createdAt: now - 86_400_000, updatedAt: now - 43_200_000, length: 18, classMask: 15, ...extra
    });
    return [
      mk('demo-1', 'Gmail', 'Personal', { email: 'alex@example.com', loginUrl: 'https://mail.google.com', twoFactorEnabled: true, pinned: true }),
      mk('demo-2', 'Banco Online', 'Personal/Finanzas', { username: 'abperez', loginUrl: 'https://banco.example.com', twoFactorEnabled: true, length: 20 }),
      mk('demo-3', 'GitHub', 'Trabajo', { email: 'dev@example.com', username: 'devuser', loginUrl: 'https://github.com', length: 24, tags: ['dev'] }),
      mk('demo-4', 'OpenAI', 'Trabajo/Proyecto', { kind: 'apiKey', envName: 'OPENAI_API_KEY', length: 51, tags: ['producción'], expiresAt: now + 12 * 86_400_000,
        customFields: [{ id: 'f1', name: 'Uso', type: 'url', value: 'https://platform.example.com/usage' }] }),
      mk('demo-5', 'Códigos de recuperación', 'Personal', { kind: 'note', length: 120 })
    ];
  }
}
