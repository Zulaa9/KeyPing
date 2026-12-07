// Modelo de la bóveda (núcleo compartido): validación, historial encadenado, mapeo de
// importaciones y datos de exportación. Sin E/S ni criptografía de plataforma: el hash de cada
// entrada y los identificadores se inyectan.
import type { AttachmentMeta, CredentialRole, CustomField, CustomFieldType, EntryKind, EntryTemplate, TemplateField, VaultData, VaultEntry } from './types';
import { normalizeStoredUrl, tryNormalizeStoredUrl } from './url-utils';
import { normalizePattern } from './similarity';
import { MAX_FOLDER_PATH_LENGTH, normalizeFolderPath, sanitizeFolderList } from './folders';

export const HASH_VERSION = 'hmac-sha256-v1';
export const MAX_SECRET_LENGTH = 4096;
export const MAX_TEXT_LENGTH = 512;
export const MAX_FOLDER_LENGTH = MAX_FOLDER_PATH_LENGTH;
export const DEFAULT_MAX_HISTORY = 20;
/** 3 desde KeyPing 2.1 (fichas de servicio, proyectos y datos de credencial). */
export const SCHEMA_VERSION = 3;
/** Notas seguras: claves de recuperación, códigos de respaldo, frases semilla... */
export const MAX_NOTE_LENGTH = 65_536;
export const MAX_FIELD_VALUE_LENGTH = 16_384; // cabe una clave SSH privada
export const MAX_FIELD_NAME_LENGTH = 64;
export const MAX_CUSTOM_FIELDS = 50;
export const MAX_TAGS = 20;
export const MAX_TAG_LENGTH = 48;
export const MAX_TEMPLATES = 200;
export const ENTRY_KINDS: readonly EntryKind[] = ['password', 'apiKey', 'note', 'document', 'service'];
export const CREDENTIAL_ROLES: readonly CredentialRole[] = ['apiKey', 'token', 'secret', 'password', 'id', 'other'];
export const MAX_PROJECTS = 20;
export const MAX_PROJECT_LENGTH = 48;
export const MAX_ENVIRONMENT_LENGTH = 32;
export const MAX_FIELD_NOTE_LENGTH = 1024;

export type ImportEntry = Partial<VaultEntry> & { password?: string; secret?: string };

export type EntryMetaInput = {
  label?: string;
  loginUrl?: string;
  passwordChangeUrl?: string;
  username?: string;
  email?: string;
  folder?: string;
  twoFactorEnabled?: boolean;
  iconName?: string;
  iconSource?: 'auto' | 'manual';
  detectedService?: string;
  // 2.0
  kind?: EntryKind;
  customFields?: Partial<CustomField>[];
  tags?: string[];
  expiresAt?: number | null;
  pinned?: boolean;
  templateId?: string | null;
  envName?: string | null;
  // 2.1
  projects?: string[];
  environment?: string | null;
};

export type SecretHasher = (secret: string) => string;
export type IdFactory = () => string;

export class VaultUnreadableError extends Error {
  readonly code = 'VAULT_UNREADABLE';
  constructor(readonly reason: 'too-short' | 'decrypt-failed' | 'invalid-json' | 'invalid-structure' | 'read-error') {
    super(`Vault unreadable (${reason})`);
    this.name = 'VaultUnreadableError';
  }
}

export function classMask(s: string): number {
  let m = 0;
  if (/[a-z]/.test(s)) m |= 1;
  if (/[A-Z]/.test(s)) m |= 2;
  if (/\d/.test(s))   m |= 4;
  if (/[^A-Za-z0-9]/.test(s)) m |= 8;
  return m;
}

// ---- Validación ----

export function optText(value: unknown, max = MAX_TEXT_LENGTH): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return undefined;
  return value.length > max ? value.slice(0, max) : value;
}

export function optIconSource(value: unknown): 'auto' | 'manual' | undefined {
  return value === 'auto' || value === 'manual' ? value : undefined;
}

export function optTimestamp(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
}

export function validateSecret(pwd: unknown): string {
  if (typeof pwd !== 'string' || !pwd) throw new Error('invalid-password');
  if (pwd.length > MAX_SECRET_LENGTH) throw new Error('password-too-long');
  return pwd;
}

export function entryKind(e: { kind?: unknown } | null | undefined): EntryKind {
  const k = e?.kind;
  return typeof k === 'string' && (ENTRY_KINDS as readonly string[]).includes(k) ? (k as EntryKind) : 'password';
}

/**
 * Los análisis de salud, reutilización y similitud solo tienen sentido con contraseñas: las de tipo
 * contraseña y la contraseña de acceso de una ficha de servicio (si la tiene).
 */
export function isPasswordEntry(e: { kind?: unknown; secret?: unknown; length?: unknown }): boolean {
  const k = entryKind(e);
  if (k === 'password') return true;
  if (k !== 'service') return false;
  return typeof e.secret === 'string' ? e.secret.length > 0 : typeof e.length === 'number' && e.length > 0;
}

/**
 * Valida el secreto principal según el tipo: contraseña y API key obligatorios (máx. 4096),
 * nota segura obligatoria (máx. 64 KiB) y documento opcional (una nota que acompaña a los adjuntos).
 */
export function validateSecretForKind(value: unknown, kind: EntryKind): string {
  if (kind === 'password' || kind === 'apiKey') return validateSecret(value);
  if (value === undefined || value === null) value = '';
  if (kind === 'service') {
    // La contraseña de acceso de una ficha es opcional (hay servicios que solo tienen claves).
    if (typeof value !== 'string') throw new Error('invalid-password');
    if (value.length > MAX_SECRET_LENGTH) throw new Error('password-too-long');
    return value;
  }
  if (typeof value !== 'string') throw new Error('invalid-password');
  if (kind === 'note' && !value) throw new Error('invalid-password');
  if (value.length > MAX_NOTE_LENGTH) throw new Error('password-too-long');
  return value;
}

export function sanitizeKind(value: unknown): EntryKind | undefined {
  return typeof value === 'string' && (ENTRY_KINDS as readonly string[]).includes(value) ? (value as EntryKind) : undefined;
}

function sanitizeFieldType(value: unknown): CustomFieldType {
  return value === 'url' || value === 'hidden' ? value : 'text';
}

/**
 * Campos personalizados: nombre obligatorio, enlaces solo http(s) seguros (si no, `invalid-url:*`),
 * ids estables (se generan con `uuid` si faltan o se repiten).
 */
/**
 * Id aceptable para una entrada o un campo que llega de fuera (importación, interfaz): corto, de un alfabeto
 * cerrado y que no coincida con una propiedad heredada de los objetos (`constructor`, `toString`, `__proto__`…),
 * porque la interfaz indexa objetos planos por id.
 */
export function isSafeId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value) && !(value in Object.prototype);
}

/**
 * Nombre de archivo de un adjunto: sin separadores de ruta, caracteres de control ni caracteres reservados de
 * Windows, y sin puntos ni espacios al principio o al final. Un nombre importado como `..\..\Inicio\x.bat` no
 * debe proponer esa ruta al guardar. Devuelve '' si no queda nada.
 */
export function safeFileName(value: unknown, max = 255): string {
  if (typeof value !== 'string') return '';
  const cleaned = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .slice(0, max)
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '');
  // Nombres de dispositivo de Windows (CON, NUL, COM1...): con o sin extensión no se pueden crear como archivo.
  return /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(cleaned) ? `_${cleaned}` : cleaned;
}

export function sanitizeCustomFields(value: unknown, uuid: IdFactory, strictUrls = true): CustomField[] {
  if (!Array.isArray(value)) return [];
  const out: CustomField[] = [];
  const ids = new Set<string>();
  for (const raw of value) {
    if (out.length >= MAX_CUSTOM_FIELDS) break;
    if (!raw || typeof raw !== 'object') continue;
    const name = optText((raw as any).name, MAX_FIELD_NAME_LENGTH)?.trim();
    if (!name) continue;
    const type = sanitizeFieldType((raw as any).type);
    let v = typeof (raw as any).value === 'string' ? (raw as any).value as string : '';
    if (v.length > MAX_FIELD_VALUE_LENGTH) v = v.slice(0, MAX_FIELD_VALUE_LENGTH);
    if (type === 'url' && v) {
      v = strictUrls ? normalizeStoredUrl(v) || '' : (tryNormalizeStoredUrl(v) || '');
    }
    let id = isSafeId((raw as any).id) ? (raw as any).id as string : uuid();
    if (ids.has(id)) id = uuid();
    ids.add(id);
    const field: CustomField = { id, name, type, value: v };
    Object.assign(field, credentialExtras(raw, strictUrls));
    out.push(field);
  }
  return out;
}

export function sanitizeRole(value: unknown): CredentialRole | undefined {
  return typeof value === 'string' && (CREDENTIAL_ROLES as readonly string[]).includes(value) ? (value as CredentialRole) : undefined;
}

/** Entorno: texto corto en minúsculas («producción», «pruebas»…); '' si no hay. */
export function sanitizeEnvironment(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, MAX_ENVIRONMENT_LENGTH).toLocaleLowerCase();
}

/**
 * Datos opcionales de credencial de un campo (2.1). Solo se incluyen las claves con valor, para que los
 * campos 2.0 queden idénticos. Una variable .env no válida se descarta (no se lanza: llega de importaciones).
 */
function credentialExtras(raw: any, strictUrls: boolean): Partial<CustomField> {
  const out: Partial<CustomField> = {};
  const role = sanitizeRole(raw.role);
  if (role) out.role = role;
  if (typeof raw.env === 'string') {
    const env = raw.env.trim();
    if (env && ENV_NAME_RE.test(env)) out.env = env;
    else if (env && strictUrls) throw new Error('invalid-env-name');
  }
  const environment = sanitizeEnvironment(raw.environment);
  if (environment) out.environment = environment;
  const exp = sanitizeExpiry(raw.expiresAt);
  if (exp) out.expiresAt = exp;
  if (typeof raw.link === 'string' && raw.link.trim()) {
    const link = strictUrls ? normalizeStoredUrl(raw.link) : tryNormalizeStoredUrl(raw.link);
    if (link) out.link = link;
  }
  const note = optText(raw.note, MAX_FIELD_NOTE_LENGTH)?.trim();
  if (note) out.note = note;
  return out;
}

/** Proyectos: como las etiquetas (sin repetir sin distinguir mayúsculas), máx. 20 de 48 caracteres. */
/** Cambios de datos de una credencial que no tocan su valor (2.1, conexión con Claude). null quita. */
export type CredentialMetaPatch = { name?: string; role?: string | null; env?: string | null; environment?: string | null };

/** Aplica el cambio a una copia de la credencial. Lanza invalid-field-name o invalid-env-name. */
export function patchCredentialMeta(field: CustomField, patch: CredentialMetaPatch): CustomField {
  const next: CustomField = { ...field };
  if (patch.name !== undefined) {
    const name = optText(patch.name, MAX_FIELD_NAME_LENGTH)?.trim();
    if (!name) throw new Error('invalid-field-name');
    next.name = name;
  }
  for (const key of ['role', 'env', 'environment'] as const) {
    const v = patch[key];
    if (v === undefined) continue;
    if (v === null || v === '') { delete next[key]; continue; }
    const extras = credentialExtras({ [key]: v }, true);
    if (extras[key] === undefined) throw new Error(key === 'env' ? 'invalid-env-name' : `invalid-${key}`);
    (next as any)[key] = extras[key];
  }
  return next;
}

export function sanitizeProjects(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Map<string, string>();
  for (const raw of value) {
    if (typeof raw !== 'string') continue;
    const t = raw.replace(/\s+/g, ' ').replace(/\//g, '-').trim().slice(0, MAX_PROJECT_LENGTH);
    if (!t) continue;
    const key = t.toLocaleLowerCase();
    if (!seen.has(key)) seen.set(key, t);
    if (seen.size >= MAX_PROJECTS) break;
  }
  return [...seen.values()];
}

export function sanitizeTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Map<string, string>();
  for (const raw of value) {
    if (typeof raw !== 'string') continue;
    const t = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_TAG_LENGTH);
    if (!t) continue;
    const key = t.toLocaleLowerCase();
    if (!seen.has(key)) seen.set(key, t);
    if (seen.size >= MAX_TAGS) break;
  }
  return [...seen.values()];
}

export const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** Nombre de variable de entorno válido; '' para quitarlo; undefined si no viene. Lanza si no es válido. */
export function sanitizeEnvName(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return undefined;
  const v = value.trim();
  if (!v) return '';
  if (!ENV_NAME_RE.test(v)) throw new Error('invalid-env-name');
  return v;
}

export function sanitizeExpiry(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const n = typeof value === 'number' ? value : NaN;
  if (!Number.isFinite(n) || n <= 0) return undefined;
  // Entre 2000 y 2200: evita fechas absurdas por errores de entrada.
  if (n < 946_684_800_000 || n > 7_258_118_400_000) return undefined;
  return Math.round(n);
}

export function sanitizeAttachmentMeta(value: unknown): AttachmentMeta[] {
  if (!Array.isArray(value)) return [];
  const out: AttachmentMeta[] = [];
  const ids = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const id = typeof raw.id === 'string' && /^[A-Za-z0-9-]{8,128}$/.test(raw.id) ? raw.id : null;
    if (!id || ids.has(id)) continue;
    ids.add(id);
    out.push({
      id,
      name: safeFileName(raw.name) || 'archivo',
      mime: optText(raw.mime, 128) || 'application/octet-stream',
      size: typeof raw.size === 'number' && raw.size >= 0 ? Math.round(raw.size) : 0,
      addedAt: optTimestamp(raw.addedAt) ?? 0,
      sha256: typeof raw.sha256 === 'string' && /^[0-9a-f]{64}$/.test(raw.sha256) ? raw.sha256 : ''
    });
  }
  return out;
}

export function sanitizeTemplates(value: unknown, uuid: IdFactory): EntryTemplate[] {
  if (!Array.isArray(value)) return [];
  const out: EntryTemplate[] = [];
  const ids = new Set<string>();
  for (const raw of value) {
    if (out.length >= MAX_TEMPLATES) break;
    if (!raw || typeof raw !== 'object') continue;
    const name = optText(raw.name, 64)?.trim();
    if (!name) continue;
    let id = typeof raw.id === 'string' && raw.id && raw.id.length <= 128 && !raw.id.startsWith('builtin:') ? raw.id : uuid();
    if (ids.has(id)) id = uuid();
    ids.add(id);
    const fields: TemplateField[] = (Array.isArray(raw.fields) ? raw.fields : [])
      .filter((f: any) => f && typeof f === 'object' && typeof f.name === 'string' && f.name.trim())
      .slice(0, MAX_CUSTOM_FIELDS)
      .map((f: any) => {
        const tf: TemplateField = { name: f.name.trim().slice(0, MAX_FIELD_NAME_LENGTH), type: sanitizeFieldType(f.type) };
        const role = sanitizeRole(f.role);
        if (role) tf.role = role;
        if (typeof f.env === 'string' && ENV_NAME_RE.test(f.env.trim())) tf.env = f.env.trim();
        return tf;
      });
    out.push({ id, name, kind: sanitizeKind(raw.kind) ?? 'password', icon: optText(raw.icon, 64), fields });
  }
  return out;
}

/** Normaliza los metadatos de una entrada. Lanza `invalid-url:*` si un enlace no es seguro. */
export function sanitizeMeta(input: EntryMetaInput | undefined | null): EntryMetaInput {
  const src = (input && typeof input === 'object') ? input : {};
  return {
    label: optText(src.label),
    loginUrl: normalizeStoredUrl(src.loginUrl),
    passwordChangeUrl: normalizeStoredUrl(src.passwordChangeUrl),
    username: optText(src.username),
    email: optText(src.email),
    folder: src.folder === undefined || src.folder === null ? undefined : normalizeFolderPath(src.folder),
    twoFactorEnabled: typeof src.twoFactorEnabled === 'boolean' ? src.twoFactorEnabled : undefined,
    iconName: optText(src.iconName, 128),
    iconSource: optIconSource(src.iconSource),
    detectedService: optText(src.detectedService, 128),
    kind: sanitizeKind(src.kind),
    // Los campos personalizados necesitan ids: los genera quien aplica el cambio (VaultOps).
    customFields: Array.isArray(src.customFields) ? src.customFields : undefined,
    tags: Array.isArray(src.tags) ? sanitizeTags(src.tags) : undefined,
    expiresAt: src.expiresAt === null ? null : (src.expiresAt === undefined ? undefined : (sanitizeExpiry(src.expiresAt) ?? null)),
    pinned: typeof src.pinned === 'boolean' ? src.pinned : undefined,
    templateId: src.templateId === null ? null : optText(src.templateId, 128),
    envName: src.envName === null ? null : sanitizeEnvName(src.envName),
    projects: Array.isArray(src.projects) ? sanitizeProjects(src.projects) : undefined,
    environment: src.environment === null ? null : (src.environment === undefined ? undefined : sanitizeEnvironment(src.environment))
  };
}

// ---- Lectura del JSON de la bóveda ----

const MIN_TIMESTAMP_MS = new Date('2010-01-01').getTime();
const MAX_FUTURE_DRIFT_MS = 365 * 24 * 60 * 60 * 1000; // tolerancia de 1 ano

/** Migraciones de esquema al cargar para mantener compatibilidad hacia atrás. */
export function migrateVault(data: any, uuid: IdFactory): VaultData {
  const entries: VaultEntry[] = Array.isArray(data?.entries)
    ? data.entries.filter((e: any) => e && typeof e === 'object' && !Array.isArray(e))
    : [];

  for (const e of entries) {
    // Migracion antigua: note -> label
    if (!e.label && (e as any).note) {
      e.label = (e as any).note;
      delete (e as any).note;
    }
    if (typeof e.id !== 'string' || !e.id) {
      // Nunca descartar una entrada por no tener id: se le asigna uno estable a partir de ahora.
      e.id = uuid();
    }
    if (typeof e.active === 'undefined') {
      e.active = true;
    }
  }

  return { entries };
}

export function parseVaultJson(json: string, uuid: IdFactory): VaultData {
  let raw: any;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new VaultUnreadableError('invalid-json');
  }
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.entries)) {
    throw new VaultUnreadableError('invalid-structure');
  }
  const data = migrateVault(raw, uuid);
  if (typeof raw.hashVersion === 'string') data.hashVersion = raw.hashVersion;
  copyVaultExtras(raw, data, uuid);
  return data;
}

/** Conserva los datos de nivel superior de la 2.0 (carpetas, plantillas, adjuntos, versión de esquema). */
export function copyVaultExtras(raw: any, data: VaultData, uuid: IdFactory): void {
  if (typeof raw?.schemaVersion === 'number' && Number.isFinite(raw.schemaVersion)) data.schemaVersion = raw.schemaVersion;
  if (Array.isArray(raw?.folders)) data.folders = sanitizeFolderList(raw.folders);
  if (typeof raw?.settingsNonce === 'string' && /^[A-Za-z0-9-]{16,64}$/.test(raw.settingsNonce)) data.settingsNonce = raw.settingsNonce;
  if (Array.isArray(raw?.templates)) data.templates = sanitizeTemplates(raw.templates, uuid);
  if (raw?.attachments && typeof raw.attachments === 'object' && !Array.isArray(raw.attachments)) {
    const blobs: Record<string, string> = {};
    for (const [id, b64] of Object.entries(raw.attachments)) {
      if (typeof b64 === 'string' && /^[A-Za-z0-9-]{8,128}$/.test(id)) blobs[id] = b64;
    }
    data.attachments = blobs;
  }
}

/** Contenido de adjuntos del JSON de una bóveda, sin validar (solo para comprobar referencias). */
export function attachmentBlobs(raw: any): Record<string, string> | undefined {
  const a = raw?.attachments;
  return a && typeof a === 'object' && !Array.isArray(a) ? a : undefined;
}

/** Ids de adjunto referenciados por alguna entrada (también versiones antiguas del historial). */
export function referencedAttachmentIds(entries: VaultEntry[]): Set<string> {
  const ids = new Set<string>();
  for (const e of entries) for (const a of e.attachments || []) ids.add(a.id);
  return ids;
}

/**
 * Adjuntos cuyo contenido no está en la bóveda. Pasa si se vuelve a KeyPing 1.x y se guarda algo: 1.x
 * reescribe el archivo sin el bloque de adjuntos. La comprobación de integridad lo avisa.
 */
export function missingAttachmentCount(vault: Pick<VaultData, 'entries' | 'attachments'>): number {
  let n = 0;
  for (const id of referencedAttachmentIds(vault.entries)) if (!vault.attachments?.[id]) n++;
  return n;
}

/** Quita el contenido de adjuntos que ya no usa ninguna entrada. Devuelve cuántos se han quitado. */
export function pruneAttachments(vault: VaultData): number {
  if (!vault.attachments) return 0;
  const used = referencedAttachmentIds(vault.entries);
  let removed = 0;
  for (const id of Object.keys(vault.attachments)) {
    if (!used.has(id)) { delete vault.attachments[id]; removed++; }
  }
  return removed;
}

export function isPlausibleTimestamp(ts: any, now: number): boolean {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return false;
  if (ts < MIN_TIMESTAMP_MS) return false;
  if (ts > now + MAX_FUTURE_DRIFT_MS) return false;
  return true;
}

// ---- Historial encadenado (previousId) ----

export type Indexes = {
  byId: Map<string, VaultEntry>;
  childByPrev: Map<string, VaultEntry>;
};

export function buildIndexes(entries: VaultEntry[]): Indexes {
  const byId = new Map<string, VaultEntry>();
  const childByPrev = new Map<string, VaultEntry>();
  for (const e of entries) {
    byId.set(e.id, e);
    if (e.previousId && typeof e.previousId === 'string' && !childByPrev.has(e.previousId)) {
      childByPrev.set(e.previousId, e);
    }
  }
  return { byId, childByPrev };
}

export function newestForChain(start: VaultEntry, idx: Indexes): VaultEntry {
  let cur = start;
  const seen = new Set<string>();
  while (idx.childByPrev.has(cur.id) && !seen.has(cur.id)) {
    seen.add(cur.id);
    cur = idx.childByPrev.get(cur.id)!;
  }
  return cur;
}

export function chainFromNewest(latest: VaultEntry, idx: Indexes): VaultEntry[] {
  const chain: VaultEntry[] = [];
  let cur: VaultEntry | undefined = latest;
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    chain.push(cur);
    seen.add(cur.id);
    cur = cur.previousId ? idx.byId.get(cur.previousId) : undefined;
  }
  return chain;
}

export function collectChains(entries: VaultEntry[]): VaultEntry[][] {
  const idx = buildIndexes(entries);
  const visited = new Set<string>();
  const chains: VaultEntry[][] = [];

  for (const entry of entries) {
    if (visited.has(entry.id)) continue;
    const latest = newestForChain(entry, idx);
    const chain = chainFromNewest(latest, idx);
    for (const e of chain) visited.add(e.id);
    chains.push(chain);
  }

  return chains;
}

export function enforceHistoryLimit(
  vault: VaultData,
  latestId: string,
  maxHistoryPerEntry: number
): { removed: string[] } {
  const idx = buildIndexes(vault.entries);
  const start = idx.byId.get(latestId);
  if (!start) return { removed: [] };
  const latest = newestForChain(start, idx);
  const chain = chainFromNewest(latest, idx);
  if (chain.length <= maxHistoryPerEntry) return { removed: [] };
  const toRemove = chain.slice(maxHistoryPerEntry);
  const ids = new Set(toRemove.map(e => e.id));
  vault.entries = vault.entries.filter(e => !ids.has(e.id));
  return { removed: Array.from(ids) };
}

// ---- Exportación e importación ----

/** Datos que se exportan: toda la bóveda o solo la versión vigente de cada cadena. */
export function dataForExport(vault: VaultData, includeHistory: boolean): VaultData {
  let entries: VaultEntry[];
  if (includeHistory) {
    entries = vault.entries;
  } else {
    const chains = collectChains(vault.entries);
    entries = [];
    for (const chain of chains) {
      const current = chain.find(e => e.active !== false) || chain[0];
      const copy = { ...current };
      delete copy.previousId;
      entries.push(copy);
    }
  }
  const out: VaultData = { entries, hashVersion: vault.hashVersion, schemaVersion: SCHEMA_VERSION };
  if (vault.folders?.length) out.folders = vault.folders;
  if (vault.templates?.length) out.templates = vault.templates;
  const used = referencedAttachmentIds(entries);
  if (used.size && vault.attachments) {
    out.attachments = {};
    for (const id of used) if (vault.attachments[id]) out.attachments[id] = vault.attachments[id];
  }
  return out;
}

/**
 * Convierte entradas importadas en entradas de vault válidas.
 * - Recalcula hash, longitud, máscara y patrón desde el secreto (no se confía en el archivo).
 * - Descarta entradas sin contraseña y enlaces no seguros.
 * - `keepIds`: conserva ids (restaurar una exportación propia). Si no, genera ids nuevos y
 *   re-enlaza `previousId` dentro del lote para que el historial siga encadenado y no apunte
 *   a entradas ajenas ya presentes en la bóveda.
 */
export function mapImportedEntries(
  rawEntries: ImportEntry[],
  hash: SecretHasher,
  uuid: IdFactory,
  opts: { keepIds: boolean; attachmentIdMap?: Map<string, string> },
  now: () => number = Date.now
): VaultEntry[] {
  const idMap = new Map<string, string>();
  const usedIds = new Set<string>();
  for (const raw of rawEntries) {
    // Un id que no pasa isSafeId (demasiado largo, «__proto__», «constructor»…) se trata como ausente.
    const oldId = isSafeId(raw.id) ? raw.id : null;
    if (!oldId || idMap.has(oldId)) continue;
    const newId = opts.keepIds && !usedIds.has(oldId) ? oldId : uuid();
    usedIds.add(newId);
    idMap.set(oldId, newId);
  }

  const out: VaultEntry[] = [];
  const seen = new Set<string>();
  for (const raw of rawEntries) {
    const kind = entryKind(raw);
    const pwdRaw = (raw as any).password ?? raw.secret ?? (raw as any).pwd;
    let pwd: string;
    try {
      pwd = validateSecretForKind(pwdRaw, kind);
    } catch {
      continue;
    }

    const oldId = isSafeId(raw.id) ? raw.id : null;
    let id = oldId ? idMap.get(oldId)! : uuid();
    if (seen.has(id)) id = uuid();
    seen.add(id);

    const prevRaw = typeof raw.previousId === 'string' ? raw.previousId : undefined;
    const previousId = prevRaw ? idMap.get(prevRaw) : undefined;

    const createdAt = optTimestamp(raw.createdAt) ?? now();
    const updatedAt = optTimestamp(raw.updatedAt) ?? createdAt;

    out.push({
      id,
      createdAt,
      updatedAt,
      twoFactorEnabled: !!raw.twoFactorEnabled,
      length: pwd.length,
      classMask: classMask(pwd),
      hash: hash(pwd),
      secret: pwd,
      normalized: normalizePattern(pwd),
      label: optText(raw.label ?? (raw as any).name ?? (raw as any).title),
      active: raw.active !== false,
      previousId: previousId && previousId !== id ? previousId : undefined,
      loginUrl: tryNormalizeStoredUrl(raw.loginUrl) || undefined,
      passwordChangeUrl: tryNormalizeStoredUrl(raw.passwordChangeUrl) || undefined,
      username: optText(raw.username ?? (raw as any).user),
      email: optText(raw.email),
      folder: normalizeFolderPath(raw.folder) || undefined,
      iconName: optText(raw.iconName, 128),
      iconSource: optIconSource(raw.iconSource),
      detectedService: optText(raw.detectedService, 128),
      ...extrasFromRaw(raw, kind, uuid, opts.attachmentIdMap)
    });
  }
  return out;
}

/** Campos 2.0 de una entrada importada, sin claves vacías (las entradas 1.x quedan idénticas). */
function extrasFromRaw(raw: any, kind: EntryKind, uuid: IdFactory, attachmentIdMap?: Map<string, string>): Partial<VaultEntry> {
  const out: Partial<VaultEntry> = {};
  if (kind !== 'password') out.kind = kind;
  const fields = sanitizeCustomFields(raw.customFields, uuid, false);
  if (fields.length) out.customFields = fields;
  let atts = sanitizeAttachmentMeta(raw.attachments);
  if (attachmentIdMap) {
    atts = atts.filter(a => attachmentIdMap.has(a.id)).map(a => ({ ...a, id: attachmentIdMap.get(a.id)! }));
  }
  if (atts.length) out.attachments = atts;
  const tags = sanitizeTags(raw.tags);
  if (tags.length) out.tags = tags;
  const exp = sanitizeExpiry(raw.expiresAt);
  if (exp) out.expiresAt = exp;
  if (raw.pinned === true) out.pinned = true;
  const tpl = optText(raw.templateId, 128);
  if (tpl) out.templateId = tpl;
  if (typeof raw.envName === 'string' && ENV_NAME_RE.test(raw.envName.trim())) out.envName = raw.envName.trim();
  const projects = sanitizeProjects(raw.projects);
  if (projects.length) out.projects = projects;
  const environment = sanitizeEnvironment(raw.environment);
  if (environment) out.environment = environment;
  return out;
}


export { effectiveExpiry } from './expiry';
