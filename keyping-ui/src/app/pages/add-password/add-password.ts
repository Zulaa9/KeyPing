import { Component, OnInit, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NgFor, NgIf, NgTemplateOutlet } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { CredentialRole, ElectronService, EntryKind, EntryTemplate, PasswordMeta } from '../../core/electron.service';
import { PasswordCountService } from '../../core/password-count.service';
import { TranslatePipe } from '../../core/translate.pipe';
import { I18nService } from '../../core/i18n.service';
import { resolveEntryIcon } from '../../core/icons/service-icon.resolver';
import { EntryFormComponent, KINDS } from '../../components/entry-form/entry-form';
import { EntryFormModel, emptyForm, patchFromForm, validateEntryForm } from '../../components/entry-form/entry-form.model';
import { VaultSuggestions, collectSuggestions } from '../../core/vault-suggestions';
import { BUILT_IN_TEMPLATES, BuiltInTemplate, SERVICE_TEMPLATES } from '../../../../core/templates';
import { MAX_ATTACHMENT_BYTES, fileToBase64, formatBytes } from '../../core/attachments';

type TemplateCard = {
  id: string;
  name: string;
  kind: EntryKind;
  builtIn: boolean;
  fields: { name: string; type: 'text' | 'url' | 'hidden'; role?: CredentialRole; env?: string }[];
  env?: boolean;
  /** 2.1: plantilla de ficha de servicio (con nombre de marca y enlace de acceso). */
  service?: boolean;
  label?: string;
  loginUrl?: string;
};
type QueuedFile = { file: File; error?: string };

/** Alta de un elemento: plantilla → formulario → adjuntos (se suben tras crear la entrada). */
@Component({
  selector: 'app-add-password',
  standalone: true,
  imports: [FormsModule, NgIf, NgFor, NgTemplateOutlet, TranslatePipe, EntryFormComponent],
  templateUrl: './add-password.html',
  styleUrls: ['./add-password.scss']
})
export class AddPasswordComponent implements OnInit {
  @ViewChild(EntryFormComponent) form?: EntryFormComponent;

  model: EntryFormModel = emptyForm();
  suggestions: VaultSuggestions = { folders: [], tags: [], usernames: [], emails: [], fieldNames: [] };
  templates: TemplateCard[] = [];
  get generalTemplates(): TemplateCard[] { return this.templates.filter(t => !t.service); }
  get serviceTemplates(): TemplateCard[] { return this.templates.filter(t => t.service); }
  selectedTemplate = 'builtin:login';
  queued: QueuedFile[] = [];
  saving = false;
  saveError: string | null = null;
  templateSaved = false;
  readonly maxFile = MAX_ATTACHMENT_BYTES;
  readonly formatBytes = formatBytes;

  constructor(
    private es: ElectronService,
    private passwordCountSvc: PasswordCountService,
    private router: Router,
    private route: ActivatedRoute,
    private i18n: I18nService
  ) {}

  private t(key: string, params?: Record<string, string | number>): string {
    return this.i18n.translate(key, params);
  }

  async ngOnInit(): Promise<void> {
    const q = this.route.snapshot.queryParamMap;
    const kind = q.get('kind') as EntryKind | null;
    const folder = q.get('folder');
    const project = q.get('project');
    try {
      const [entries, folders, userTemplates] = await Promise.all([
        this.es.listPasswords().catch(() => [] as PasswordMeta[]),
        this.es.listFolders().catch(() => [] as string[]),
        this.es.listTemplates().catch(() => [] as EntryTemplate[])
      ]);
      this.suggestions = collectSuggestions(entries, folders);
      this.templates = [
        ...BUILT_IN_TEMPLATES.map(b => this.builtInCard(b)),
        ...userTemplates.map(u => ({ id: u.id, name: u.name, kind: u.kind, builtIn: false, fields: u.fields, service: u.kind === 'service' })),
        ...SERVICE_TEMPLATES.map(b => this.builtInCard(b))
      ];
    } catch {
      this.templates = [...BUILT_IN_TEMPLATES, ...SERVICE_TEMPLATES].map(b => this.builtInCard(b));
    }
    if (kind && KINDS.includes(kind)) {
      const match = this.templates.find(t => t.builtIn && t.kind === kind && t.id !== 'builtin:server' && t.id !== 'builtin:database' && t.id !== 'builtin:client');
      if (match) this.applyTemplate(match);
    }
    if (folder) this.model.folder = folder;
    if (project) this.model.projects = [project];
  }

  private builtInCard(b: BuiltInTemplate): TemplateCard {
    return {
      id: b.id,
      name: b.label ?? this.t(b.nameKey),
      kind: b.kind,
      builtIn: true,
      env: b.env,
      service: b.service,
      label: b.label,
      loginUrl: b.loginUrl,
      fields: b.fields.map(f => ({ name: f.name ?? this.t(f.nameKey || ''), type: f.type, role: f.role, env: f.env }))
    };
  }

  applyTemplate(tpl: TemplateCard): void {
    this.selectedTemplate = tpl.id;
    const keep = this.model;
    // Conserva lo ya escrito (nombre, carpeta, secreto) y sustituye tipo y campos de la plantilla.
    const userFields = keep.customFields.filter(f => f.value);
    const tplFields = tpl.fields
      .filter(f => !userFields.some(u => u.name.toLowerCase() === f.name.toLowerCase()))
      .map(f => ({ name: f.name, type: f.type, value: '', role: (f.role || '') as CredentialRole | '', env: f.env || '' }));
    this.model = {
      ...keep,
      kind: tpl.kind,
      customFields: [...userFields, ...tplFields],
      // Las fichas de servicio del catálogo recuerdan su plantilla: así el importador de .env las encuentra.
      templateId: tpl.id.startsWith('builtin:svc-') || !tpl.id.startsWith('builtin:') ? tpl.id : ''
    };
    if (tpl.label && !keep.label.trim()) this.model.label = tpl.label;
    if (tpl.loginUrl && !keep.loginUrl.trim()) this.model.loginUrl = tpl.loginUrl;
  }

  async deleteTemplate(tpl: TemplateCard, ev: Event): Promise<void> {
    ev.stopPropagation();
    if (tpl.builtIn) return;
    if (!confirm(this.t('tpl.deleteConfirm', { name: tpl.name }))) return;
    await this.es.deleteTemplate(tpl.id);
    this.templates = this.templates.filter(t => t.id !== tpl.id);
    if (this.selectedTemplate === tpl.id) this.selectedTemplate = 'builtin:login';
  }

  /** Nombre de plantilla en edición (Electron no admite prompt()). */
  templateName: string | null = null;

  startSaveTemplate(): void {
    this.templateName = this.model.label || '';
  }

  async saveAsTemplate(): Promise<void> {
    const name = (this.templateName || '').trim();
    if (!name) return;
    this.templateName = null;
    const saved = await this.es.saveTemplate({
      name,
      kind: this.model.kind,
      fields: this.model.customFields.filter(f => f.name.trim()).map(f => ({
        name: f.name.trim(), type: f.type, ...(f.role ? { role: f.role } : {}), ...(f.env?.trim() ? { env: f.env.trim() } : {})
      }))
    });
    this.templates = [...this.templates, { id: saved.id, name: saved.name, kind: saved.kind, builtIn: false, fields: saved.fields, service: saved.kind === 'service' }];
    this.selectedTemplate = saved.id;
    this.templateSaved = true;
    setTimeout(() => (this.templateSaved = false), 2500);
  }

  // ---- Adjuntos en cola ----

  onFilesChosen(ev: Event): void {
    const input = ev.target as HTMLInputElement;
    this.queueFiles(Array.from(input.files || []));
    input.value = '';
  }

  onDrop(ev: DragEvent): void {
    ev.preventDefault();
    this.queueFiles(Array.from(ev.dataTransfer?.files || []));
  }

  onDragOver(ev: DragEvent): void {
    if (ev.dataTransfer?.types?.includes('Files')) ev.preventDefault();
  }

  private queueFiles(files: File[]): void {
    for (const file of files.slice(0, 20)) {
      this.queued.push({ file, error: file.size > MAX_ATTACHMENT_BYTES ? this.t('att.error.tooLarge', { max: formatBytes(MAX_ATTACHMENT_BYTES) }) : undefined });
    }
  }

  unqueue(i: number): void {
    this.queued.splice(i, 1);
  }

  get canSave(): boolean {
    return !this.saving && !this.queued.some(q => q.error);
  }

  async onSave(): Promise<void> {
    if (this.saving) return;
    this.saveError = null;
    const err = this.form?.validate() ?? validateEntryForm(this.model, 'create')?.error ?? null;
    if (err) {
      this.saveError = this.t(err);
      return;
    }
    if (this.queued.some(q => q.error)) {
      this.saveError = this.t('att.error.fixQueue');
      return;
    }
    if (this.model.kind === 'document' && !this.model.secret && !this.queued.length) {
      this.saveError = this.t('form.error.docEmpty');
      return;
    }

    const patch = patchFromForm(this.model);
    const icon = resolveEntryIcon({
      label: patch.label,
      loginUrl: patch.loginUrl,
      passwordChangeUrl: patch.passwordChangeUrl,
      username: patch.username,
      email: patch.email
    });
    this.saving = true;
    let created: PasswordMeta;
    try {
      created = await this.es.createEntry(this.model.secret, {
        ...patch,
        iconName: icon.iconName,
        iconSource: 'auto',
        detectedService: icon.serviceId,
        expiresAt: patch.expiresAt ?? undefined,
        envName: patch.envName ?? undefined,
        environment: patch.environment ?? undefined,
        templateId: patch.templateId ?? undefined
      });
    } catch (e) {
      const msg = String((e as any)?.message || '');
      this.saveError = this.t(msg.includes('invalid-url') ? 'passwords.error.invalidUrl'
        : msg.includes('invalid-env-name') ? 'form.error.envName'
        : 'passwords.error.saveFailed');
      this.saving = false;
      return;
    }

    // Adjuntos: la entrada ya existe; si alguno falla, se avisa y se puede añadir desde el detalle.
    const failed: string[] = [];
    for (const q of this.queued) {
      try {
        await this.es.addAttachmentData(created.id, { name: q.file.name, mime: q.file.type || undefined, dataBase64: await fileToBase64(q.file) });
      } catch {
        failed.push(q.file.name);
      }
    }
    this.saving = false;
    await this.passwordCountSvc.refreshFromDisk();
    this.model = emptyForm();
    this.queued = [];
    await this.router.navigate(['/passwords'], {
      queryParams: { select: created.id, ...(failed.length ? { attFailed: failed.length } : {}) }
    });
  }

  onCancel(): void {
    this.router.navigate(['/passwords']);
  }
}
