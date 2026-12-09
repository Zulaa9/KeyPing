// Operaciones de negocio de la bóveda (núcleo compartido): altas, edición versionada,
// historial, compactación, exportación e importación. El almacenamiento cifrado, el hash
// con clave y la exclusión mutua los aporta cada plataforma (escritorio: electron/vault;
// móvil: src/app/platform/mobile).
import type { AttachmentMeta, CustomField, EntryTemplate, VaultData, VaultEntry } from './types';
import { normalizePattern } from './similarity';
import { fromBase64, toBase64, toHex } from './bytes';
import { sha256 } from './sha256';
import {
  allFolders,
  createFolderInVault,
  deleteFolderInVault,
  moveFolderInVault,
  FolderMoveResult
} from './folders';
import {
  HASH_VERSION,
  SCHEMA_VERSION,
  EntryMetaInput,
  ImportEntry,
  buildIndexes,
  chainFromNewest,
  classMask,
  collectChains,
  dataForExport,
  enforceHistoryLimit,
  mapImportedEntries,
  newestForChain,
  sanitizeMeta,
  sanitizeCustomFields,
  patchCredentialMeta,
  type CredentialMetaPatch,
  sanitizeTemplates,
  entryKind,
  isPasswordEntry,
  optText,
  safeFileName,
  pruneAttachments,
  validateSecretForKind
} from './vault-model';
import { limitImport } from './export-format';
import { collectEnvLines, formatEnv, type EnvBlock, type EnvScope } from './env-export';
import {
  applyEnvImport,
  mergeIntoService,
  planEnvImport,
  type EnvImportOptions,
  type EnvImportPlan,
  type EnvImportResult,
  type MergeOptions,
  type MergeResult
} from './service-ops';

/** Límites de adjuntos (decisión 2.0): 5 MB por archivo y 25 MB por bóveda, en bytes sin cifrar. */
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const MAX_VAULT_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** Datos de nivel superior que acompañan a las entradas en una importación 2.0. */
export type ImportExtras = {
  folders?: string[];
  templates?: EntryTemplate[];
  attachments?: Record<string, string>;
};

export type NewAttachment = { name: string; mime?: string; dataBase64: string };

function base64Size(b64: string): number {
  const len = b64.length;
  if (!len) return 0;
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor((len * 3) / 4) - pad;
}

export function attachmentBytesInVault(vault: VaultData): number {
  let total = 0;
  for (const b64 of Object.values(vault.attachments || {})) total += base64Size(b64);
  return total;
}

function hiddenValues(fields: CustomField[] | undefined): string {
  return JSON.stringify((fields || []).filter(f => f.type === 'hidden').map(f => [f.id, f.value]));
}

export type VaultOpsDeps = {
  load(): Promise<VaultData>;
  save(data: VaultData): Promise<void>;
  /** Hash con clave de la bóveda (HMAC-SHA256 en hexadecimal). */
  hasher(): Promise<(secret: string) => string>;
  uuid(): string;
  now?(): number;
  historyLimit(): Promise<number>;
  /** Exclusión mutua de las operaciones de lectura-modificación-escritura. */
  lock<T>(fn: () => Promise<T>): Promise<T>;
};

export class VaultOps {
  constructor(private readonly deps: VaultOpsDeps) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  async add(pwdInput: string, metaInput: EntryMetaInput = {}): Promise<VaultEntry> {
    return (await this.addMany([{ secret: pwdInput, meta: metaInput }]))[0];
  }

  /**
   * Crea varios elementos con un solo guardado: o se guardan todos o ninguno (todo se valida antes de tocar
   * la bóveda). Lo usa la conexión con Claude para crear fichas vacías de una vez.
   */
  async addMany(items: { secret: string; meta?: EntryMetaInput }[]): Promise<VaultEntry[]> {
    const prepared = items.map(item => {
      const meta = sanitizeMeta(item.meta);
      const kind = meta.kind ?? 'password';
      const pwd = validateSecretForKind(item.secret, kind);
      const customFields = sanitizeCustomFields(meta.customFields, () => this.deps.uuid());
      return { meta, kind, pwd, customFields };
    });
    return this.deps.lock(async () => {
      const hash = await this.deps.hasher();
      const now = this.now();
      const created = prepared.map(({ meta, kind, pwd, customFields }) => {
        const entry: VaultEntry = {
          id: this.deps.uuid(),
          createdAt: now,
          updatedAt: now,
          twoFactorEnabled: !!meta.twoFactorEnabled,
          length: pwd.length,
          classMask: classMask(pwd),
          hash: hash(pwd),
          secret: pwd,
          normalized: normalizePattern(pwd),
          label: meta.label,
          active: true,
          loginUrl: meta.loginUrl || undefined,
          passwordChangeUrl: meta.passwordChangeUrl || undefined,
          username: meta.username,
          email: meta.email,
          folder: meta.folder,
          iconName: meta.iconName,
          iconSource: meta.iconSource,
          detectedService: meta.detectedService
        };
        if (kind !== 'password') entry.kind = kind;
        if (customFields.length) entry.customFields = customFields;
        if (meta.tags?.length) entry.tags = meta.tags;
        if (meta.expiresAt) entry.expiresAt = meta.expiresAt;
        if (meta.pinned) entry.pinned = true;
        if (meta.templateId) entry.templateId = meta.templateId;
        if (meta.envName) entry.envName = meta.envName;
        if (meta.projects?.length) entry.projects = meta.projects;
        if (meta.environment) entry.environment = meta.environment;
        if (!entry.folder) delete entry.folder;
        return entry;
      });

      const vault = await this.deps.load();
      if (!vault.hashVersion) vault.hashVersion = HASH_VERSION;
      vault.schemaVersion = SCHEMA_VERSION;
      vault.entries.push(...created);
      await this.deps.save(vault);
      return created;
    });
  }

  async entries(): Promise<VaultEntry[]> {
    return (await this.deps.load()).entries;
  }

  async softDelete(id: string): Promise<void> {
    return this.deps.lock(async () => {
      const vault = await this.deps.load();
      const entry = vault.entries.find(e => e.id === id);
      if (!entry) return;
      entry.active = false;
      await this.deps.save(vault);
    });
  }

  /**
   * Sustituye la contraseña de una entrada creando una versión nueva y dejando la anterior en el
   * historial. Si la contraseña es idéntica a la actual no crea versión (devuelve la entrada tal cual).
   */
  async replacePassword(id: string, newPwdInput: string): Promise<VaultEntry | null> {
    return this.deps.lock(async () => {
      const vault = await this.deps.load();
      const idx = buildIndexes(vault.entries);
      const target = idx.byId.get(id);
      if (!target) return null;
      const newPwd = validateSecretForKind(newPwdInput, entryKind(target));
      // Opera siempre sobre la versión más reciente de la cadena para no crear ramas en el historial.
      const old = newestForChain(target, idx);
      if (old.secret === newPwd && old.active !== false) return old;

      old.active = false;

      const hash = await this.deps.hasher();
      const newEntry: VaultEntry = {
        ...old,
        id: this.deps.uuid(),
        createdAt: old.createdAt,
        updatedAt: this.now(),
        twoFactorEnabled: old.twoFactorEnabled,
        length: newPwd.length,
        classMask: classMask(newPwd),
        hash: hash(newPwd),
        normalized: normalizePattern(newPwd),
        secret: newPwd,
        active: true,
        previousId: old.id
      };

      vault.entries.push(newEntry);
      enforceHistoryLimit(vault, newEntry.id, await this.deps.historyLimit());
      await this.deps.save(vault);
      return newEntry;
    });
  }

  async passwordPlain(id: string): Promise<string | null> {
    const vault = await this.deps.load();
    const entry = vault.entries.find(e => e.id === id);
    return entry?.secret ?? null;
  }

  async passwordHashes(): Promise<{ id: string; hash: string }[]> {
    const hash = await this.deps.hasher();
    const vault = await this.deps.load();
    return vault.entries
      .filter(e => e.active !== false && isPasswordEntry(e))
      .map(e => ({
        id: e.id,
        hash: e.secret ? hash(e.secret) : e.hash
      }));
  }

  /**
   * Cambia los metadatos de una entrada. Si cambia el valor de algún campo oculto, crea una versión
   * nueva (como al cambiar la contraseña) para poder recuperar el valor anterior desde el historial.
   */
  async updateMeta(id: string, metaInput: EntryMetaInput): Promise<VaultEntry> {
    const meta = sanitizeMeta(metaInput);
    const fieldsInput = meta.customFields;
    return this.deps.lock(async () => {
      const vault = await this.deps.load();
      const idx = buildIndexes(vault.entries);
      const found = idx.byId.get(id);
      if (!found) throw new Error('Entry not found');
      let entry = found.active === false ? newestForChain(found, idx) : found;

      if (fieldsInput !== undefined) {
        const fields = sanitizeCustomFields(fieldsInput, () => this.deps.uuid());
        if (hiddenValues(fields) !== hiddenValues(entry.customFields) && hiddenValues(entry.customFields) !== '[]') {
          entry = this.pushVersion(vault, entry);
          enforceHistoryLimit(vault, entry.id, await this.deps.historyLimit());
        }
        if (fields.length) entry.customFields = fields;
        else delete entry.customFields;
      }

      if (typeof meta.label !== 'undefined') entry.label = meta.label;
      if (typeof meta.loginUrl !== 'undefined') entry.loginUrl = meta.loginUrl || undefined;
      if (typeof meta.passwordChangeUrl !== 'undefined') entry.passwordChangeUrl = meta.passwordChangeUrl || undefined;
      if (typeof meta.username !== 'undefined') entry.username = meta.username;
      if (typeof meta.email !== 'undefined') entry.email = meta.email;
      if (typeof meta.folder !== 'undefined') {
        if (meta.folder) entry.folder = meta.folder;
        else delete entry.folder;
      }
      if (typeof meta.twoFactorEnabled !== 'undefined') entry.twoFactorEnabled = meta.twoFactorEnabled;
      if (typeof meta.iconName !== 'undefined') entry.iconName = meta.iconName;
      if (typeof meta.iconSource !== 'undefined') entry.iconSource = meta.iconSource;
      if (typeof meta.detectedService !== 'undefined') entry.detectedService = meta.detectedService;
      if (typeof meta.tags !== 'undefined') {
        if (meta.tags.length) entry.tags = meta.tags;
        else delete entry.tags;
      }
      if (meta.expiresAt === null) delete entry.expiresAt;
      else if (typeof meta.expiresAt === 'number') entry.expiresAt = meta.expiresAt;
      if (typeof meta.pinned !== 'undefined') {
        if (meta.pinned) entry.pinned = true;
        else delete entry.pinned;
      }
      if (meta.envName === null || meta.envName === '') delete entry.envName;
      else if (typeof meta.envName === 'string') entry.envName = meta.envName;
      if (meta.templateId === null) delete entry.templateId;
      else if (typeof meta.templateId === 'string') entry.templateId = meta.templateId;
      if (typeof meta.projects !== 'undefined') {
        if (meta.projects.length) entry.projects = meta.projects;
        else delete entry.projects;
      }
      if (meta.environment === null || meta.environment === '') delete entry.environment;
      else if (typeof meta.environment === 'string') entry.environment = meta.environment;
      // El tipo se puede cambiar (p. ej. una contraseña que en realidad era una API key), siempre que
      // el secreto actual sea válido para el tipo nuevo.
      if (meta.kind && meta.kind !== entryKind(entry)) {
        validateSecretForKind(entry.secret ?? '', meta.kind);
        if (meta.kind === 'password') delete entry.kind;
        else entry.kind = meta.kind;
      }
      entry.updatedAt = this.now();
      vault.schemaVersion = SCHEMA_VERSION;

      await this.deps.save(vault);
      return entry;
    });
  }

  /** Crea una versión nueva de `old` (copia) y deja `old` en el historial. Devuelve la nueva. */
  private pushVersion(vault: VaultData, old: VaultEntry): VaultEntry {
    old.active = false;
    const next: VaultEntry = {
      ...old,
      customFields: old.customFields?.map(f => ({ ...f })),
      attachments: old.attachments?.map(a => ({ ...a })),
      tags: old.tags ? [...old.tags] : undefined,
      projects: old.projects ? [...old.projects] : undefined,
      id: this.deps.uuid(),
      updatedAt: this.now(),
      active: true,
      previousId: old.id
    };
    for (const k of ['customFields', 'attachments', 'tags', 'projects'] as const) if (next[k] === undefined) delete next[k];
    vault.entries.push(next);
    return next;
  }

  /** Valor de un campo personalizado (para copiar o mostrar un campo oculto). */
  async fieldValue(entryId: string, fieldId: string): Promise<string | null> {
    const vault = await this.deps.load();
    const entry = vault.entries.find(e => e.id === entryId);
    const field = entry?.customFields?.find(f => f.id === fieldId);
    return field ? field.value : null;
  }

  /**
   * Bloque .env de una carpeta (y subcarpetas) o de un proyecto y entorno. Contiene secretos: quien lo
   * pide debe protegerlo.
   */
  async envBlock(scope: EnvScope | string, header?: string): Promise<EnvBlock> {
    const vault = await this.deps.load();
    return formatEnv(collectEnvLines(vault.entries, scope), header);
  }

  // ---- Fichas de servicio (2.1) ----

  /** Junta varias entradas en una ficha de servicio (ver `mergeIntoService`). */
  async mergeEntries(ids: string[], opts: MergeOptions = {}): Promise<MergeResult> {
    return this.deps.lock(async () => {
      const vault = await this.deps.load();
      const hash = await this.deps.hasher();
      const res = mergeIntoService(vault, ids, opts, { uuid: () => this.deps.uuid(), now: () => this.now(), hash });
      enforceHistoryLimit(vault, res.entry.id, await this.deps.historyLimit());
      vault.schemaVersion = SCHEMA_VERSION;
      await this.deps.save(vault);
      return res;
    });
  }

  /** Cambia nombre, papel, variable o entorno de una credencial sin tocar su valor (no crea versión). */
  async updateCredentialMeta(entryId: string, fieldId: string, patch: CredentialMetaPatch): Promise<VaultEntry> {
    return this.deps.lock(async () => {
      const vault = await this.deps.load();
      const idx = buildIndexes(vault.entries);
      const found = idx.byId.get(entryId);
      if (!found) throw new Error('Entry not found');
      const entry = found.active === false ? newestForChain(found, idx) : found;
      const i = (entry.customFields || []).findIndex(f => f.id === fieldId);
      if (i < 0) throw new Error('Field not found');
      entry.customFields![i] = patchCredentialMeta(entry.customFields![i], patch);
      entry.updatedAt = this.now();
      vault.schemaVersion = SCHEMA_VERSION;
      await this.deps.save(vault);
      return entry;
    });
  }

  /** Qué haría importar este .env (sin valores). */
  async envImportPlan(text: string, opts: EnvImportOptions = {}): Promise<EnvImportPlan> {
    return planEnvImport(await this.deps.load(), text, opts);
  }

  async envImport(text: string, opts: EnvImportOptions = {}): Promise<EnvImportResult> {
    return this.deps.lock(async () => {
      const vault = await this.deps.load();
      const hash = await this.deps.hasher();
      const res = applyEnvImport(vault, text, opts, { uuid: () => this.deps.uuid(), now: () => this.now(), hash });
      if (res.added || res.updated || res.linked) {
        const limit = await this.deps.historyLimit();
        for (const id of res.fichas) enforceHistoryLimit(vault, id, limit);
        vault.schemaVersion = SCHEMA_VERSION;
        await this.deps.save(vault);
      }
      return res;
    });
  }

  // ---- Carpetas ----

  async folders(): Promise<string[]> {
    return allFolders(await this.deps.load());
  }

  async createFolder(path: string): Promise<string> {
    return this.deps.lock(async () => {
      const vault = await this.deps.load();
      const created = createFolderInVault(vault, path);
      vault.schemaVersion = SCHEMA_VERSION;
      await this.deps.save(vault);
      return created;
    });
  }

  async moveFolder(from: string, to: string): Promise<FolderMoveResult> {
    return this.deps.lock(async () => {
      const vault = await this.deps.load();
      const res = moveFolderInVault(vault, from, to);
      vault.schemaVersion = SCHEMA_VERSION;
      await this.deps.save(vault);
      return res;
    });
  }

  async deleteFolder(path: string): Promise<FolderMoveResult> {
    return this.deps.lock(async () => {
      const vault = await this.deps.load();
      const res = deleteFolderInVault(vault, path);
      vault.schemaVersion = SCHEMA_VERSION;
      await this.deps.save(vault);
      return res;
    });
  }

  // ---- Plantillas ----

  async templates(): Promise<EntryTemplate[]> {
    return (await this.deps.load()).templates || [];
  }

  async saveTemplate(input: Partial<EntryTemplate>): Promise<EntryTemplate> {
    const [tpl] = sanitizeTemplates([input], () => this.deps.uuid());
    if (!tpl) throw new Error('template-invalid');
    return this.deps.lock(async () => {
      const vault = await this.deps.load();
      const list = vault.templates || [];
      const i = list.findIndex(t => t.id === tpl.id);
      if (i >= 0) list[i] = tpl;
      else list.push(tpl);
      vault.templates = sanitizeTemplates(list, () => this.deps.uuid());
      vault.schemaVersion = SCHEMA_VERSION;
      await this.deps.save(vault);
      return tpl;
    });
  }

  async deleteTemplate(id: string): Promise<boolean> {
    return this.deps.lock(async () => {
      const vault = await this.deps.load();
      const before = vault.templates?.length || 0;
      vault.templates = (vault.templates || []).filter(t => t.id !== id);
      if (vault.templates.length === before) return false;
      await this.deps.save(vault);
      return true;
    });
  }

  // ---- Adjuntos (cifrados con el resto de la bóveda) ----

  async addAttachment(entryId: string, input: NewAttachment): Promise<AttachmentMeta> {
    const name = safeFileName(input?.name);
    if (!name) throw new Error('attachment-invalid');
    if (typeof input.dataBase64 !== 'string') throw new Error('attachment-invalid');
    let bytes: Uint8Array;
    try {
      bytes = fromBase64(input.dataBase64);
    } catch {
      throw new Error('attachment-invalid');
    }
    if (bytes.length > MAX_ATTACHMENT_BYTES) throw new Error('attachment-too-large');
    const mime = optText(input.mime, 128) || 'application/octet-stream';
    return this.deps.lock(async () => {
      const vault = await this.deps.load();
      const idx = buildIndexes(vault.entries);
      const found = idx.byId.get(entryId);
      if (!found) throw new Error('Entry not found');
      const entry = newestForChain(found, idx);
      if (attachmentBytesInVault(vault) + bytes.length > MAX_VAULT_ATTACHMENT_BYTES) {
        throw new Error('attachment-vault-full');
      }
      const meta: AttachmentMeta = {
        id: this.deps.uuid(),
        name,
        mime,
        size: bytes.length,
        addedAt: this.now(),
        sha256: toHex(sha256(bytes))
      };
      vault.attachments = vault.attachments || {};
      vault.attachments[meta.id] = toBase64(bytes);
      entry.attachments = [...(entry.attachments || []), meta];
      entry.updatedAt = this.now();
      vault.schemaVersion = SCHEMA_VERSION;
      await this.deps.save(vault);
      return meta;
    });
  }

  /** Contenido de un adjunto en base64, comprobando su huella SHA-256. */
  async attachmentData(entryId: string, attachmentId: string): Promise<{ meta: AttachmentMeta; dataBase64: string } | null> {
    const vault = await this.deps.load();
    const entry = vault.entries.find(e => e.id === entryId);
    const meta = entry?.attachments?.find(a => a.id === attachmentId);
    const data = meta ? vault.attachments?.[meta.id] : undefined;
    if (!meta || !data) return null;
    if (meta.sha256) {
      const got = toHex(sha256(fromBase64(data)));
      if (got !== meta.sha256) throw new Error('attachment-corrupt');
    }
    return { meta, dataBase64: data };
  }

  async renameAttachment(entryId: string, attachmentId: string, nameInput: string): Promise<boolean> {
    const name = safeFileName(nameInput);
    if (!name) throw new Error('attachment-invalid');
    return this.deps.lock(async () => {
      const vault = await this.deps.load();
      const idx = buildIndexes(vault.entries);
      const found = idx.byId.get(entryId);
      if (!found) return false;
      let changed = false;
      for (const e of chainFromNewest(newestForChain(found, idx), idx)) {
        for (const a of e.attachments || []) if (a.id === attachmentId) { a.name = name; changed = true; }
      }
      if (changed) await this.deps.save(vault);
      return changed;
    });
  }

  /** Quita un adjunto de la entrada y de todas sus versiones, y borra su contenido. */
  async removeAttachment(entryId: string, attachmentId: string): Promise<boolean> {
    return this.deps.lock(async () => {
      const vault = await this.deps.load();
      const idx = buildIndexes(vault.entries);
      const found = idx.byId.get(entryId);
      if (!found) return false;
      let changed = false;
      for (const e of chainFromNewest(newestForChain(found, idx), idx)) {
        const before = e.attachments?.length || 0;
        e.attachments = (e.attachments || []).filter(a => a.id !== attachmentId);
        if (e.attachments.length !== before) changed = true;
        if (!e.attachments.length) delete e.attachments;
      }
      if (!changed) return false;
      pruneAttachments(vault);
      await this.deps.save(vault);
      return true;
    });
  }

  async attachmentUsage(): Promise<{ used: number; limit: number; perFile: number }> {
    const vault = await this.deps.load();
    return { used: attachmentBytesInVault(vault), limit: MAX_VAULT_ATTACHMENT_BYTES, perFile: MAX_ATTACHMENT_BYTES };
  }

  async history(id: string): Promise<VaultEntry[]> {
    const vault = await this.deps.load();
    const idx = buildIndexes(vault.entries);
    const entry = idx.byId.get(id);
    if (!entry) return [];
    const latest = newestForChain(entry, idx);
    return chainFromNewest(latest, idx);
  }

  async restoreVersion(versionId: string): Promise<VaultEntry | null> {
    return this.deps.lock(async () => {
      const vault = await this.deps.load();
      const idx = buildIndexes(vault.entries);
      const version = idx.byId.get(versionId);
      if (!version) return null;

      const secret = typeof version.secret === 'string' ? version.secret : '';
      if (!secret && entryKind(version) !== 'document' && entryKind(version) !== 'service') return null;

      const latest = newestForChain(version, idx);
      const chain = chainFromNewest(latest, idx);
      for (const e of chain) {
        if (e.active !== false) e.active = false;
      }

      const hash = await this.deps.hasher();
      const restored: VaultEntry = {
        // Conserva los metadatos actuales (enlaces, carpeta, icono...) y recupera la contraseña y los
        // campos ocultos de esa versión.
        ...latest,
        ...restoredHiddenFields(latest, version),
        id: this.deps.uuid(),
        previousId: latest.id,
        updatedAt: this.now(),
        createdAt: latest.createdAt,
        active: true,
        length: secret.length,
        classMask: classMask(secret),
        hash: hash(secret),
        normalized: normalizePattern(secret),
        secret
      };

      vault.entries.push(restored);
      enforceHistoryLimit(vault, restored.id, await this.deps.historyLimit());
      await this.deps.save(vault);
      return restored;
    });
  }

  async deleteVersion(id: string): Promise<boolean> {
    return this.deps.lock(async () => {
      const vault = await this.deps.load();
      const entry = vault.entries.find(e => e.id === id);
      if (!entry) return false;
      if (entry.active !== false) {
        throw new Error('Cannot delete active version');
      }
      // Re-enlaza la cadena para no partir el historial en dos al borrar una versión intermedia.
      for (const e of vault.entries) {
        if (e.previousId === id) e.previousId = entry.previousId;
      }
      vault.entries = vault.entries.filter(e => e.id !== id);
      pruneAttachments(vault);
      await this.deps.save(vault);
      return true;
    });
  }

  async clearHistory(id: string): Promise<number> {
    return this.deps.lock(async () => {
      const vault = await this.deps.load();
      const idx = buildIndexes(vault.entries);
      const entry = idx.byId.get(id);
      if (!entry) return 0;
      const latest = newestForChain(entry, idx);
      const chain = chainFromNewest(latest, idx);
      const keeper = chain.find(e => e.active !== false) || chain[0];
      keeper.active = true;
      delete keeper.previousId;
      const removedIds = new Set(chain.map(e => e.id).filter(x => x !== keeper.id));
      vault.entries = vault.entries.filter(e => !removedIds.has(e.id));
      pruneAttachments(vault);
      await this.deps.save(vault);
      return removedIds.size;
    });
  }

  async compact(opts?: { keepOnlyCurrent?: boolean; maxHistoryPerEntry?: number }): Promise<{ removed: number; kept: number; chains: number }> {
    return this.deps.lock(async () => {
      const vault = await this.deps.load();
      const chains = collectChains(vault.entries);
      const removedIds = new Set<string>();
      const requested = typeof opts?.maxHistoryPerEntry === 'number' && Number.isFinite(opts.maxHistoryPerEntry)
        ? opts.maxHistoryPerEntry
        : await this.deps.historyLimit();
      const limit = Math.max(1, Math.min(200, Math.round(requested)));

      for (const chain of chains) {
        const current = chain.find(e => e.active !== false) || chain[0];
        if (opts?.keepOnlyCurrent) {
          for (const e of chain) {
            if (e.id !== current.id) removedIds.add(e.id);
          }
          current.active = true;
          delete current.previousId;
          continue;
        }

        if (chain.length > limit) {
          for (const e of chain.slice(limit)) {
            removedIds.add(e.id);
          }
        }
      }

      if (removedIds.size > 0) {
        vault.entries = vault.entries.filter(e => !removedIds.has(e.id));
        pruneAttachments(vault);
        await this.deps.save(vault);
      }

      return { removed: removedIds.size, kept: vault.entries.length, chains: chains.length };
    });
  }

  /** Valor que acompaña a los ajustes sellados; con `rotate` se cambia (los sellos anteriores dejan de valer). */
  async settingsNonce(rotate = false): Promise<string | null> {
    if (!rotate) return (await this.deps.load()).settingsNonce ?? null;
    return this.deps.lock(async () => {
      const vault = await this.deps.load();
      vault.settingsNonce = `${this.deps.uuid()}${this.deps.uuid()}`.replace(/[^A-Za-z0-9]/g, '').slice(0, 48);
      await this.deps.save(vault);
      return vault.settingsNonce;
    });
  }

  /** JSON que va cifrado dentro del archivo de exportación. */
  async exportJson(includeHistory = true): Promise<string> {
    return JSON.stringify(dataForExport(await this.deps.load(), includeHistory));
  }

  async overwrite(entries: ImportEntry[], extras: ImportExtras = {}): Promise<number> {
    if (!Array.isArray(entries)) throw new Error('invalid-import-file');
    return this.deps.lock(async () => {
      const hash = await this.deps.hasher();
      const { map, blobs, facts } = this.importAttachmentMap(extras.attachments, true);
      const mapped = mapImportedEntries(limitImport(entries), hash, () => this.deps.uuid(), { keepIds: true, attachmentIdMap: map }, () => this.now());
      applyAttachmentFacts(mapped, facts);
      const vault: VaultData = { entries: mapped, hashVersion: HASH_VERSION, schemaVersion: SCHEMA_VERSION };
      // Los ajustes sellados son de esta instalación, no del archivo importado: se conservan.
      const nonce = await this.deps.load().then(v => v.settingsNonce, () => undefined);
      if (nonce) vault.settingsNonce = nonce;
      if (extras.folders?.length) createFoldersFrom(vault, extras.folders);
      const templates = sanitizeTemplates(extras.templates, () => this.deps.uuid());
      if (templates.length) vault.templates = templates;
      vault.attachments = blobs;
      pruneAttachments(vault);
      if (attachmentBytesInVault(vault) > MAX_VAULT_ATTACHMENT_BYTES) throw new Error('attachment-vault-full');
      if (!Object.keys(vault.attachments).length) delete vault.attachments;
      await this.deps.save(vault);
      return mapped.filter(e => e.active !== false).length;
    });
  }

  async merge(entries: ImportEntry[], extras: ImportExtras = {}): Promise<number> {
    if (!Array.isArray(entries)) throw new Error('invalid-import-file');
    return this.deps.lock(async () => {
      const hash = await this.deps.hasher();
      const vault = await this.deps.load();
      const { map, blobs, facts } = this.importAttachmentMap(extras.attachments, false);
      const mapped = mapImportedEntries(limitImport(entries), hash, () => this.deps.uuid(), { keepIds: false, attachmentIdMap: map }, () => this.now());
      applyAttachmentFacts(mapped, facts);
      vault.entries.push(...mapped);
      if (!vault.hashVersion) vault.hashVersion = HASH_VERSION;
      vault.schemaVersion = SCHEMA_VERSION;
      if (extras.folders?.length) createFoldersFrom(vault, extras.folders);
      const templates = sanitizeTemplates(extras.templates, () => this.deps.uuid());
      if (templates.length) {
        // Plantillas importadas con ids nuevos para no pisar las propias.
        vault.templates = sanitizeTemplates([...(vault.templates || []), ...templates.map(t => ({ ...t, id: this.deps.uuid() }))], () => this.deps.uuid());
      }
      vault.attachments = { ...(vault.attachments || {}), ...blobs };
      pruneAttachments(vault);
      if (attachmentBytesInVault(vault) > MAX_VAULT_ATTACHMENT_BYTES) throw new Error('attachment-vault-full');
      if (!Object.keys(vault.attachments).length) delete vault.attachments;
      await this.deps.save(vault);
      return mapped.filter(e => e.active !== false).length;
    });
  }

  /**
   * Prepara los adjuntos de una importación: valida cada contenido y, al fusionar, les da ids nuevos
   * para no chocar con los de la bóveda. Los que superan el límite por archivo se descartan.
   */
  private importAttachmentMap(input: Record<string, string> | undefined, keepIds: boolean): { map: Map<string, string>; blobs: Record<string, string>; facts: Map<string, AttachmentFacts> } {
    const map = new Map<string, string>();
    const blobs: Record<string, string> = {};
    const facts = new Map<string, AttachmentFacts>();
    for (const [id, b64] of Object.entries(input || {})) {
      if (typeof b64 !== 'string' || !/^[A-Za-z0-9-]{8,128}$/.test(id) || id in Object.prototype) continue;
      let bytes: Uint8Array;
      try {
        bytes = fromBase64(b64);
      } catch {
        continue;
      }
      if (bytes.length > MAX_ATTACHMENT_BYTES) continue;
      const newId = keepIds ? id : this.deps.uuid();
      map.set(id, newId);
      // Se guarda recodificado (no la cadena del archivo, que podía llevar relleno ajeno al alfabeto y saltarse
      // así el límite por adjunto) y con el tamaño y la huella calculados aquí, no los que diga el archivo.
      blobs[newId] = toBase64(bytes);
      facts.set(newId, { size: bytes.length, sha256: toHex(sha256(bytes)) });
    }
    return { map, blobs, facts };
  }
}

type AttachmentFacts = { size: number; sha256: string };

/** Tamaño y huella reales de cada adjunto importado: los del archivo no son de fiar (ni obligatorios). */
function applyAttachmentFacts(entries: VaultEntry[], facts: Map<string, AttachmentFacts>): void {
  for (const e of entries) {
    for (const a of e.attachments || []) {
      const f = facts.get(a.id);
      if (f) { a.size = f.size; a.sha256 = f.sha256; }
    }
  }
}

function createFoldersFrom(vault: VaultData, folders: string[]): void {
  for (const f of folders) {
    try {
      createFolderInVault(vault, f);
    } catch {
      // ruta vacía o límite alcanzado: se ignora
    }
  }
}

/** Al restaurar una versión, recupera también los valores de sus campos ocultos que sigan existiendo. */
function restoredHiddenFields(latest: VaultEntry, version: VaultEntry): Partial<VaultEntry> {
  if (!latest.customFields?.length || !version.customFields?.length) return {};
  const old = new Map(version.customFields.filter(f => f.type === 'hidden').map(f => [f.id, f.value]));
  if (!old.size) return {};
  return {
    customFields: latest.customFields.map(f => (f.type === 'hidden' && old.has(f.id) ? { ...f, value: old.get(f.id)! } : { ...f }))
  };
}
