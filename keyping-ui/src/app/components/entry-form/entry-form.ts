import { Component, Input } from '@angular/core';
import { NgClass, NgFor, NgIf } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ComboboxComponent, ComboOption } from '../combobox/combobox';
import { TagInputComponent } from '../tag-input/tag-input';
import { TranslatePipe } from '../../core/translate.pipe';
import { I18nService } from '../../core/i18n.service';
import { CheckResult, CredentialRole, CustomFieldType, ElectronService, EntryKind } from '../../core/electron.service';
import { generatePassword } from '../../core/password-generator';
import { EntryFormModel, FormField, suggestEnvName, validateEntryForm } from './entry-form.model';

export const KINDS: EntryKind[] = ['service', 'password', 'apiKey', 'note', 'document'];
export const ROLES: CredentialRole[] = ['apiKey', 'token', 'secret', 'password', 'id', 'other'];
/** Entornos que se proponen siempre (se puede escribir cualquier otro). */
export const DEFAULT_ENVIRONMENTS = ['producción', 'pruebas', 'desarrollo'];

export function folderOptions(paths: string[]): ComboOption[] {
  return paths.map(p => ({ value: p, label: p.split('/').join(' › ') }));
}

/**
 * Formulario de un elemento (alta y edición): tipo, secreto, datos de acceso, carpeta, etiquetas,
 * caducidad, variable de entorno y campos personalizados. El padre guarda; aquí solo se edita y valida.
 */
@Component({
  selector: 'kp-entry-form',
  standalone: true,
  imports: [NgIf, NgFor, NgClass, FormsModule, ComboboxComponent, TagInputComponent, TranslatePipe],
  templateUrl: './entry-form.html',
  styleUrls: ['./entry-form.scss']
})
export class EntryFormComponent {
  @Input({ required: true }) model!: EntryFormModel;
  @Input() mode: 'create' | 'edit' = 'create';
  /** En edición, longitud del secreto actual (para el marcador «••••»). */
  @Input() currentSecretLength = 0;
  @Input() set folders(v: string[]) { this.folderOpts = folderOptions(v || []); }
  @Input() tagSuggestions: string[] = [];
  @Input() usernames: string[] = [];
  @Input() emails: string[] = [];
  @Input() fieldNames: string[] = [];
  /** 2.1: proyectos y entornos ya usados en la bóveda (sugerencias). */
  @Input() projectSuggestions: string[] = [];
  @Input() set environments(v: string[]) {
    const all = [...DEFAULT_ENVIRONMENTS, ...(v || [])];
    this.environmentOpts = [...new Set(all.map(e => e.toLocaleLowerCase()))].map(e => ({ value: e, label: e }));
  }
  /** Permite cambiar el tipo (en edición solo si el secreto actual lo admite: lo valida el núcleo). */
  @Input() allowKindChange = true;

  readonly kinds = KINDS;
  readonly roles = ROLES;
  environmentOpts: ComboOption[] = DEFAULT_ENVIRONMENTS.map(e => ({ value: e, label: e }));
  folderOpts: ComboOption[] = [];
  showSecret = false;
  shownFields = new Set<number>();
  check?: { level: CheckResult['level']; title: string; message: string };
  errors: Record<string, boolean> = {};
  private checkTimer?: ReturnType<typeof setTimeout>;

  constructor(private es: ElectronService, private i18n: I18nService) {}

  private t(key: string, params?: Record<string, string | number>): string {
    return this.i18n.translate(key, params);
  }

  get isPwd(): boolean { return this.model.kind === 'password'; }
  get isKey(): boolean { return this.model.kind === 'apiKey'; }
  get isNote(): boolean { return this.model.kind === 'note'; }
  get isDoc(): boolean { return this.model.kind === 'document'; }
  get isSvc(): boolean { return this.model.kind === 'service'; }
  get hasAccessFields(): boolean { return this.isPwd || this.isKey || this.isSvc; }

  get noFolderLabel(): string { return this.t('passwords.defaultFolder'); }

  setKind(kind: EntryKind): void {
    if (!this.allowKindChange) return;
    this.model.kind = kind;
    this.check = undefined;
    if (kind === 'apiKey' && !this.model.envName && this.model.label) this.model.envName = suggestEnvName(this.model.label);
  }

  onLabelBlur(): void {
    if (this.isKey && !this.model.envName && this.model.label) this.model.envName = suggestEnvName(this.model.label);
  }

  generate(): void {
    this.model.secret = generatePassword();
    this.showSecret = true;
    this.onSecretInput();
  }

  onSecretInput(): void {
    this.errors['secret'] = false;
    if (!this.isPwd) return;
    clearTimeout(this.checkTimer);
    this.checkTimer = setTimeout(() => void this.runCheck(), 180);
  }

  private async runCheck(): Promise<void> {
    const pwd = this.model.secret;
    if (!pwd || !this.isPwd) {
      this.check = undefined;
      return;
    }
    try {
      const res = await this.es.checkCandidate(pwd);
      const reasons = res.codes?.length ? res.codes.map(c => this.t(`check.reason.${c.code}`, c.params)) : res.reasons;
      const title = res.level === 'danger' ? this.t('add.alert.danger') : res.level === 'warn' ? this.t('add.alert.warn') : this.t('add.alert.ok');
      this.check = { level: res.level, title, message: reasons.length ? reasons.join(' · ') : this.t('common.noIssues') };
    } catch {
      this.check = undefined;
    }
  }

  // ---- Campos personalizados ----

  addField(type: CustomFieldType = 'text', role: CredentialRole | '' = ''): void {
    if (this.model.customFields.length >= 50) return;
    const environment = this.isSvc && this.lastEnvironment() ? this.lastEnvironment() : '';
    this.model.customFields = [...this.model.customFields, { name: '', type, value: '', role, environment, open: this.isSvc && type !== 'url' }];
  }

  /** En una ficha, una credencial nueva hereda el entorno de la anterior (se suelen meter por entornos). */
  private lastEnvironment(): string {
    const list = this.model.customFields;
    for (let i = list.length - 1; i >= 0; i--) if (list[i].environment) return list[i].environment!;
    return '';
  }

  toggleFieldOpen(i: number): void {
    const f = this.model.customFields[i];
    if (!f) return;
    f.open = !f.open;
    if (f.open && (this.isSvc || this.isKey)) this.suggestFieldEnv(i);
  }

  /** Sugiere la variable .env de una credencial a partir del nombre de la ficha y del campo. */
  suggestFieldEnv(i: number): void {
    const f = this.model.customFields[i];
    if (!f || f.env || !f.name.trim() || f.type === 'url') return;
    const base = `${this.model.label} ${f.name}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (base) f.env = /^[0-9]/.test(base) ? `_${base}` : base;
  }

  fieldHasExtras(f: { env?: string; environment?: string; expires?: string; link?: string; note?: string; role?: string }): boolean {
    return !!(f.env || f.environment || f.expires || f.link || f.note || f.role);
  }

  removeField(i: number): void {
    this.model.customFields = this.model.customFields.filter((_, idx) => idx !== i);
    this.shownFields.delete(i);
  }

  moveField(i: number, dir: -1 | 1): void {
    const j = i + dir;
    const list = [...this.model.customFields];
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    this.model.customFields = list;
  }

  toggleFieldShown(i: number): void {
    if (this.shownFields.has(i)) this.shownFields.delete(i);
    else this.shownFields.add(i);
  }

  trackField(i: number, f: FormField): string {
    return f.id || `new-${i}`;
  }

  /** Comprueba el formulario; devuelve la clave del primer error o null y marca el campo. */
  validate(): string | null {
    const res = validateEntryForm(this.model, this.mode);
    this.errors = res?.field ? { [res.field]: true } : {};
    const m = res?.field ? /^field-(\d+)$/.exec(res.field) : null;
    if (m && this.model.customFields[+m[1]]) this.model.customFields[+m[1]].open = true;
    return res?.error ?? null;
  }
}
