import { randomUUID } from 'crypto';
import { loadVault, saveVault, checkVaultIntegrity, vaultFileExists, backupLegacyVault, backupVaultBeforeMerge } from './file';
import { withVaultLock } from './fsutil';
import type { VaultEntry, VaultData } from './types';
import { encryptVault, decryptVault, decryptVaultOrPrevious, loadOrCreateHmacKey, hmacSha256, sessionMac, sameMac } from './crypto';
import { loadSettings, saveSettings, DEFAULT_MAX_HISTORY } from './settings';
import { VaultOps } from '../../core/vault-ops';
import type { EnvScope } from '../../core/env-export';
import type { EnvImportOptions, MergeOptions, MergeResult } from '../../core/service-ops';
import { HASH_VERSION, SCHEMA_VERSION, mapImportedEntries as coreMapImportedEntries } from '../../core/vault-model';
import type { ImportExtras, NewAttachment } from '../../core/vault-ops';
import type { EntryTemplate } from '../../core/types';
import type { CredentialMetaPatch, EntryMetaInput, ImportEntry } from '../../core/vault-model';
import {
  MasterExportPayload,
  assertMasterPayload,
  classifyImport,
  decryptMasterExport,
  encryptMasterExport,
  bundleFromJson,
  limitImport,
  portableFormatFor,
  nativeFormatFor
} from '../../core/export-format';
import { nodeCrypto } from './node-crypto';

// Lógica de negocio del vault: la comparte el núcleo (core/vault-ops.ts, core/vault-model.ts,
// core/export-format.ts). Aquí se conecta con el almacenamiento, el HMAC y el cierre del proceso principal.

export { MAX_SECRET_LENGTH, validateSecret, sanitizeMeta } from '../../core/vault-model';
export type { EntryMetaInput, ImportEntry } from '../../core/vault-model';
export type { MasterExportPayload } from '../../core/export-format';
export { classifyImport } from '../../core/export-format';

let cachedHmacKey: Buffer | null = null;

async function getHmacKey(): Promise<Buffer> {
  if (!cachedHmacKey) {
    cachedHmacKey = await loadOrCreateHmacKey();
  }
  return cachedHmacKey;
}

function vaultHash(secret: string, key: Buffer): string {
  return hmacSha256(secret, key);
}

async function historyLimit(): Promise<number> {
  const settings = await loadSettings();
  return settings.maxHistoryPerEntry ?? DEFAULT_MAX_HISTORY;
}

const ops = new VaultOps({
  load: loadVault,
  save: saveVault,
  hasher: async () => {
    const key = await getHmacKey();
    return (secret: string) => vaultHash(secret, key);
  },
  uuid: () => randomUUID(),
  historyLimit,
  lock: withVaultLock
});

// Migraciones al desbloquear (idempotentes):
//  - hashes SHA-256 planos → HMAC-SHA256 con clave de vault y fuera el campo `password` duplicado (1.1);
//  - esquema 2 (KeyPing 2.0): antes de la primera escritura se guarda una copia cifrada idéntica de la
//    bóveda 1.x en keyping-vault.kp.bak-1. Las entradas no cambian: las carpetas de un nivel ya son rutas.
//  - esquema 3 (KeyPing 2.1): igual, copia de la bóveda 2.0 en keyping-vault.kp.bak-2.
export async function runStartupMigrations(): Promise<{ backedUp: boolean }> {
  return withVaultLock(async () => {
  if (!(await vaultFileExists())) return { backedUp: false };
  const vault = await loadVault();
  const needsHash = !(vault.hashVersion === HASH_VERSION && !vault.entries.some(e => (e as any).password !== undefined));
  const needsSchema = (vault.schemaVersion ?? 1) < SCHEMA_VERSION;
  if (!needsHash && !needsSchema) return { backedUp: false };

  let backedUp = false;
  if (needsSchema) backedUp = await backupLegacyVault(vault.schemaVersion ?? 1);

  if (needsHash) {
    const hmacKey = await getHmacKey();
    for (const entry of vault.entries) {
      const secret = entry.secret || (entry as any).password || '';
      if (secret) {
        // Nunca borrar el campo heredado `password` sin haber copiado antes su valor a `secret`.
        if (!entry.secret) entry.secret = secret;
        entry.hash = vaultHash(secret, hmacKey);
      }
      if (entry.secret) delete (entry as any).password;
    }
    vault.hashVersion = HASH_VERSION;
  }
  vault.schemaVersion = SCHEMA_VERSION;
  await saveVault(vault);
  return { backedUp };
  });
}

// ---------------------------------------------------------------------------
// Altas, edición e historial (núcleo compartido)
// ---------------------------------------------------------------------------

export const addPasswordToVault = (pwdInput: string, metaInput: EntryMetaInput = {}): Promise<VaultEntry> =>
  ops.add(pwdInput, metaInput);
export const getVaultEntries = (): Promise<VaultEntry[]> => ops.entries();
/** Varios elementos en un solo guardado (todos o ninguno). */
export const addEntriesToVault = (items: { secret: string; meta?: EntryMetaInput }[]): Promise<VaultEntry[]> => ops.addMany(items);
export const softDeleteEntry = (id: string): Promise<void> => ops.softDelete(id);
export const replacePasswordForEntry = (id: string, newPwdInput: string): Promise<VaultEntry | null> =>
  ops.replacePassword(id, newPwdInput);
export const getPasswordPlain = (id: string): Promise<string | null> => ops.passwordPlain(id);
export const getPasswordHashes = (): Promise<{ id: string; hash: string }[]> => ops.passwordHashes();
export const updateEntryMeta = (id: string, metaInput: EntryMetaInput): Promise<VaultEntry> => ops.updateMeta(id, metaInput);
export const getPasswordHistory = (id: string): Promise<VaultEntry[]> => ops.history(id);
export const restorePasswordVersion = (versionId: string): Promise<VaultEntry | null> => ops.restoreVersion(versionId);
export const deleteHistoryVersion = (id: string): Promise<boolean> => ops.deleteVersion(id);
export const deleteHistoryForEntry = (id: string): Promise<number> => ops.clearHistory(id);
export const getCustomFieldValue = (entryId: string, fieldId: string) => ops.fieldValue(entryId, fieldId);
export const listFolders = () => ops.folders();
export const createFolder = (path: string) => ops.createFolder(path);
export const moveFolder = (from: string, to: string) => ops.moveFolder(from, to);
export const deleteFolder = (path: string) => ops.deleteFolder(path);
export const listTemplates = () => ops.templates();
export const saveTemplate = (tpl: Partial<EntryTemplate>) => ops.saveTemplate(tpl);
export const deleteTemplate = (id: string) => ops.deleteTemplate(id);
export const addAttachment = (entryId: string, input: NewAttachment) => ops.addAttachment(entryId, input);
export const getAttachmentData = (entryId: string, attachmentId: string) => ops.attachmentData(entryId, attachmentId);
export const renameAttachment = (entryId: string, attachmentId: string, name: string) => ops.renameAttachment(entryId, attachmentId, name);
export const removeAttachment = (entryId: string, attachmentId: string) => ops.removeAttachment(entryId, attachmentId);
export const getAttachmentUsage = () => ops.attachmentUsage();
export const getEnvBlock = (scope: EnvScope | string, header?: string) => ops.envBlock(scope, header);
// 2.1: fichas de servicio
export async function mergeEntriesIntoService(ids: string[], opts: MergeOptions): Promise<MergeResult> {
  await backupVaultBeforeMerge();
  return ops.mergeEntries(ids, opts);
}
export const updateCredentialMeta = (entryId: string, fieldId: string, patch: CredentialMetaPatch) =>
  ops.updateCredentialMeta(entryId, fieldId, patch);
export const getEnvImportPlan = (text: string, opts: EnvImportOptions) => ops.envImportPlan(text, opts);
export const importEnvText = (text: string, opts: EnvImportOptions) => ops.envImport(text, opts);
export const compactVault = (opts?: { keepOnlyCurrent?: boolean; maxHistoryPerEntry?: number }) => ops.compact(opts);

export async function getHistorySettings(): Promise<{ maxHistoryPerEntry: number }> {
  return { maxHistoryPerEntry: (await loadSettings()).maxHistoryPerEntry };
}

/** Conexión con Claude (MCP de estructura): apagada por defecto. */
const MCP_SETTING_LABEL = 'mcp-enabled';

/**
 * Solo cuenta como encendida si el ajuste lleva el sello de la sesión actual: con la bóveda bloqueada, o si
 * alguien editó keyping-settings.json a mano, es «apagada». El sello incluye un valor guardado dentro de la
 * bóveda que cambia en cada encendido o apagado: un keyping-settings.json antiguo (de cuando estaba
 * encendida) no sirve para volver a encenderla.
 */
export async function getMcpEnabled(): Promise<boolean> {
  const s = await loadSettings();
  if (!s.mcpEnabled || !s.mcpMac) return false;
  let nonce: string | null = null;
  try {
    nonce = await ops.settingsNonce();
  } catch {
    return false;
  }
  return !!nonce && sameMac(s.mcpMac, sessionMac(`${MCP_SETTING_LABEL}|${nonce}`));
}

export async function setMcpEnabled(enabled: boolean): Promise<boolean> {
  const on = enabled === true;
  if (on && !sessionMac(MCP_SETTING_LABEL)) throw new Error('Session locked');
  // Al apagar con la bóveda bloqueada no se puede cambiar el valor, pero tampoco hace falta: sin sello no cuenta.
  const nonce = await ops.settingsNonce(true).catch(() => null);
  const mac = on && nonce ? sessionMac(`${MCP_SETTING_LABEL}|${nonce}`) : '';
  if (on && !mac) throw new Error('Session locked');
  await saveSettings({ mcpEnabled: on, mcpMac: mac || '' });
  return getMcpEnabled();
}

export async function getAllowScreenCapture(): Promise<boolean> {
  return (await loadSettings()).allowScreenCapture;
}

export async function setAllowScreenCapture(allow: boolean): Promise<boolean> {
  return (await saveSettings({ allowScreenCapture: allow === true })).allowScreenCapture;
}

export async function updateHistorySettings(maxHistoryPerEntry: number): Promise<{ maxHistoryPerEntry: number }> {
  if (typeof maxHistoryPerEntry !== 'number' || !Number.isFinite(maxHistoryPerEntry)) {
    throw new Error('invalid-history-limit');
  }
  return { maxHistoryPerEntry: (await saveSettings({ maxHistoryPerEntry })).maxHistoryPerEntry };
}

// ---------------------------------------------------------------------------
// Exportación e importación (formato en core/export-format.ts)
// ---------------------------------------------------------------------------

export async function exportEncryptedVault(includeHistory = true): Promise<{ buf: Buffer; format: string }> {
  const json = await ops.exportJson(includeHistory);
  return { buf: await encryptVault(json), format: nativeFormatFor(JSON.parse(json)) };
}

export async function exportVaultWithPassword(password: string, includeHistory = true): Promise<MasterExportPayload> {
  const json = await ops.exportJson(includeHistory);
  return encryptMasterExport(json, password, nodeCrypto);
}

export type ParsedImport = {
  entries: ImportEntry[];
  extras?: ImportExtras;
  source: 'encrypted' | 'plain' | 'master';
  requiresPassword?: boolean;
  masterPayload?: MasterExportPayload;
};

export async function parseImportPayload(raw: string, password?: string): Promise<ParsedImport> {
  const kind = classifyImport(raw);

  if (kind.kind === 'master') {
    const payload = kind.payload;
    if (!password) {
      return { entries: [], source: 'master', requiresPassword: true, masterPayload: payload };
    }
    let decrypted: string;
    try {
      decrypted = await decryptMasterExport(payload, password, nodeCrypto);
    } catch {
      throw new Error('import-wrong-password');
    }
    const b = bundleFromJson(decrypted);
    return { entries: limitImport(b.entries), extras: b.extras, source: 'master' };
  }

  if (kind.kind === 'native') {
    const buf = Buffer.from(kind.vault, 'base64');
    let json: string;
    try {
      json = await decryptVaultOrPrevious(buf);
    } catch {
      // Exportación nativa: solo se abre con la clave de esta bóveda (la actual o una anterior suya).
      throw new Error('import-native-key-mismatch');
    }
    const b = bundleFromJson(json);
    return { entries: limitImport(b.entries), extras: b.extras, source: 'encrypted' };
  }

  const b = bundleFromJson(kind.raw);
  return { entries: limitImport(b.entries), extras: b.extras, source: 'plain' };
}

/** Firma heredada (tests y llamadas existentes): hash con la clave HMAC en Buffer. */
export function mapImportedEntries(rawEntries: ImportEntry[], hmacKey: Buffer, opts: { keepIds: boolean }): VaultEntry[] {
  return coreMapImportedEntries(rawEntries, secret => vaultHash(secret, hmacKey), () => randomUUID(), opts);
}

export const overwriteVaultWithEntries = (entries: ImportEntry[], extras?: ImportExtras): Promise<number> => ops.overwrite(entries, extras);

export async function importVaultFromEncrypted(base64: string): Promise<number> {
  if (typeof base64 !== 'string') throw new Error('invalid-import-file');
  let json: string;
  try {
    json = await decryptVaultOrPrevious(Buffer.from(base64, 'base64'));
  } catch {
    throw new Error('import-native-key-mismatch');
  }
  const b = bundleFromJson(json);
  return ops.overwrite(limitImport(b.entries), b.extras);
}

export async function importVaultFromMasterEncrypted(payloadInput: unknown, password: string): Promise<number> {
  const payload = assertMasterPayload(payloadInput);
  if (typeof password !== 'string' || !password) throw new Error('import-wrong-password');
  let json: string;
  try {
    json = await decryptMasterExport(payload, password, nodeCrypto);
  } catch {
    throw new Error('import-wrong-password');
  }
  const b = bundleFromJson(json);
  return ops.overwrite(limitImport(b.entries), b.extras);
}

export const mergeVaultEntries = (entries: ImportEntry[], extras?: ImportExtras): Promise<number> => ops.merge(entries, extras);

export { checkVaultIntegrity };
export type {
  VaultIntegrityReport,
  VaultIntegrityIssue,
  VaultIntegrityIssueCode,
  VaultIntegrityStatus
} from './types';
