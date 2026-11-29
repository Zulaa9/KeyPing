import type { CustomFieldType, EntryKind, EntryMetaPatch, PasswordMeta } from '../../core/electron.service';

import { checkEntryUrl } from '../../core/url-utils';

export type FormField = { id?: string; name: string; type: CustomFieldType; value: string };

/** Estado editable de un elemento (alta o edición). Las fechas van como «AAAA-MM-DD». */
export type EntryFormModel = {
  kind: EntryKind;
  label: string;
  secret: string;
  username: string;
  email: string;
  loginUrl: string;
  passwordChangeUrl: string;
  folder: string;
  twoFactorEnabled: boolean;
  tags: string[];
  expires: string;
  envName: string;
  customFields: FormField[];
  templateId: string;
  pinned: boolean;
};

export function emptyForm(kind: EntryKind = 'password'): EntryFormModel {
  return {
    kind, label: '', secret: '', username: '', email: '', loginUrl: '', passwordChangeUrl: '', folder: '',
    twoFactorEnabled: false, tags: [], expires: '', envName: '', customFields: [], templateId: '', pinned: false
  };
}

/** Modelo de edición a partir de una entrada (los valores ocultos se cargan aparte). */
export function formFromEntry(e: PasswordMeta, hiddenValues: Record<string, string> = {}): EntryFormModel {
  return {
    kind: e.kind || 'password',
    label: e.label || '',
    secret: '',
    username: e.username || '',
    email: e.email || '',
    loginUrl: e.loginUrl || '',
    passwordChangeUrl: e.passwordChangeUrl || '',
    folder: e.folder || '',
    twoFactorEnabled: !!e.twoFactorEnabled,
    tags: [...(e.tags || [])],
    expires: e.expiresAt ? dateInputFromMs(e.expiresAt) : '',
    envName: e.envName || '',
    customFields: (e.customFields || []).map(f => ({
      id: f.id,
      name: f.name,
      type: f.type,
      value: f.type === 'hidden' ? hiddenValues[f.id] ?? '' : f.value ?? ''
    })),
    templateId: e.templateId || '',
    pinned: !!e.pinned
  };
}

export function dateInputFromMs(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** «AAAA-MM-DD» → inicio de ese día en hora local (ms), o null. */
export function msFromDateInput(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

/** Metadatos a enviar al guardar. */
export function patchFromForm(m: EntryFormModel): EntryMetaPatch {
  const isPwd = m.kind === 'password';
  const isKey = m.kind === 'apiKey';
  return {
    kind: m.kind,
    label: m.label.trim(),
    username: isPwd || isKey ? m.username.trim() : '',
    email: isPwd || isKey ? m.email.trim() : '',
    loginUrl: isPwd || isKey ? m.loginUrl.trim() : '',
    passwordChangeUrl: isPwd || isKey ? m.passwordChangeUrl.trim() : '',
    folder: m.folder,
    twoFactorEnabled: isPwd ? m.twoFactorEnabled : false,
    tags: m.tags,
    expiresAt: msFromDateInput(m.expires),
    envName: isKey ? m.envName.trim() || null : null,
    customFields: m.customFields
      .filter(f => f.name.trim())
      .map(f => ({ id: f.id, name: f.name.trim(), type: f.type, value: f.value })),
    templateId: m.templateId || null,
    pinned: m.pinned
  };
}

export const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** Sugerencia de variable a partir del nombre: «OpenAI producción» → OPENAI_PRODUCCION_API_KEY. */
export function suggestEnvName(label: string): string {
  const base = (label || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!base) return '';
  const name = /^[0-9]/.test(base) ? `_${base}` : base;
  return /(_KEY|_TOKEN|_SECRET)$/.test(name) ? name : `${name}_API_KEY`;
}

/**
 * Valida el formulario sin depender del componente (las páginas lo usan aunque el formulario no se
 * haya pintado). Devuelve la clave de traducción del primer error y el campo afectado, o null.
 */
export function validateEntryForm(m: EntryFormModel, mode: 'create' | 'edit'): { error: string; field?: string } | null {
  const isText = m.kind === 'note' || m.kind === 'document';
  const needsSecret = mode === 'create' && m.kind !== 'document';
  if (needsSecret && !m.secret) return { error: m.kind === 'note' ? 'form.error.noteRequired' : 'add.error.required', field: 'secret' };
  if (m.secret.length > (isText ? 65536 : 4096)) return { error: 'form.error.tooLong', field: 'secret' };
  if (m.kind === 'password' || m.kind === 'apiKey') {
    for (const key of ['loginUrl', 'passwordChangeUrl'] as const) {
      const v = m[key].trim();
      if (v && !checkEntryUrl(v).ok) return { error: 'passwords.error.invalidUrl', field: key };
    }
  }
  if (m.kind === 'apiKey' && m.envName.trim() && !ENV_NAME_PATTERN.test(m.envName.trim())) return { error: 'form.error.envName', field: 'envName' };
  for (let i = 0; i < m.customFields.length; i++) {
    const f = m.customFields[i];
    if (f.value && !f.name.trim()) return { error: 'form.error.fieldName', field: `field-${i}` };
    if (f.type === 'url' && f.value.trim() && !checkEntryUrl(f.value.trim()).ok) return { error: 'passwords.error.invalidUrl', field: `field-${i}` };
  }
  return null;
}
