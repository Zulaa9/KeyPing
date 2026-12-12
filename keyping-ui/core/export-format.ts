// Formato del archivo de exportación de KeyPing (núcleo compartido escritorio/móvil).
//
// Portable (el que se pasa entre ordenador y móvil), «keyping-export-v2», extensión .kpenc:
//   { "format": "keyping-export-v2", "enc": "master", "iterations": 600000,
//     "salt": base64(16 bytes aleatorios), "data": base64(iv[12] || tag[16] || cifrado) }
//   clave = PBKDF2-HMAC-SHA256(contraseña de exportación en UTF-8, salt, iterations, 32 bytes)
//   cifrado = AES-256-GCM(clave, iv) de JSON.stringify({ entries: VaultEntry[], hashVersion })
//   Al importar, las iteraciones se acotan a [100000, 2000000] (0 o ausente = 600000).
//
// 2.1, «keyping-export-v4»: la clave sale de Argon2id en lugar de PBKDF2 (un archivo exportado se puede atacar
// sin límite de intentos, así que es donde más importa que cada intento cueste memoria):
//   { "format": "keyping-export-v4", "enc": "master", "kdf": "argon2id", "argon2": { m, t, p },
//     "salt": base64(16), "data": base64(iv[12] || tag[16] || cifrado) }
//   Las versiones anteriores lo rechazan por el nombre del formato; v2 y v3 se siguen importando.
//
// No portable, «keyping-export-v1» (enc «native», .keyping): { format, enc, vault: base64 } cifrado
// con la clave de sesión de la bóveda que lo creó; solo se abre en esa misma bóveda.
//
// Texto plano: un array de entradas o { entries: [...] } (importación de otras herramientas).
//
// 2.0: si la bóveda usa algo nuevo (tipos, campos, adjuntos, etiquetas, caducidad, plantillas o
// carpetas vacías), el portable se marca «keyping-export-v3» y el nativo «keyping-export-native-v2».
// El cifrado es idéntico; el cambio de nombre hace que una versión 1.x rechace el archivo con un error
// en vez de importarlo perdiendo datos. Sin nada nuevo se sigue escribiendo v2 (compatible con 1.x).
import { CryptoProvider } from './crypto-provider';
import { concatBytes, fromBase64, toBase64, utf8Decode, utf8Encode, wipe } from './bytes';
import type { ImportEntry } from './vault-model';
import type { VaultData, VaultEntry } from './types';
import type { ImportExtras } from './vault-ops';
import { ARGON2_DEFAULT, KDF_ARGON2ID, argon2idKeyAsync, parseArgon2Params, type Argon2Params } from './kdf';

export const EXPORT_FORMAT_PORTABLE = 'keyping-export-v2';
export const EXPORT_FORMAT_PORTABLE_V3 = 'keyping-export-v3';
export const EXPORT_FORMAT_PORTABLE_V4 = 'keyping-export-v4';
export const EXPORT_FORMAT_NATIVE = 'keyping-export-v1';
export const EXPORT_FORMAT_NATIVE_V2 = 'keyping-export-native-v2';
export const PORTABLE_FORMATS = [EXPORT_FORMAT_PORTABLE, EXPORT_FORMAT_PORTABLE_V3, EXPORT_FORMAT_PORTABLE_V4];
const NATIVE_FORMATS = [EXPORT_FORMAT_NATIVE, EXPORT_FORMAT_NATIVE_V2];
export const EXPORT_EXTENSION_PORTABLE = '.kpenc';
export const EXPORT_EXTENSION_NATIVE = '.keyping';
export const EXPORT_MIME = 'application/json';
export const EXPORT_PBKDF2_ITER = 600_000; // OWASP 2023: mínimo 600k para PBKDF2-SHA256
export const EXPORT_MIN_ITER = 100_000;
export const EXPORT_MAX_ITER = 2_000_000;
export const EXPORT_SALT_LEN = 16;
export const GCM_IV_LEN = 12;
export const GCM_TAG_LEN = 16;
export const MAX_IMPORT_ENTRIES = 50_000;

export type MasterExportPayload = {
  format: string;
  enc: 'master';
  /** Solo v2/v3 (PBKDF2). */
  iterations?: number;
  /** v4. */
  kdf?: typeof KDF_ARGON2ID;
  argon2?: Argon2Params;
  salt: string;
  data: string;
};

export type ImportClassification =
  | { kind: 'master'; payload: MasterExportPayload }
  | { kind: 'native'; vault: string }
  | { kind: 'plain'; raw: string };

const V2_ENTRY_KEYS: (keyof VaultEntry)[] = ['kind', 'customFields', 'attachments', 'tags', 'expiresAt', 'pinned', 'templateId', 'envName', 'projects', 'environment'];

/** ¿Usa la bóveda algo que una versión 1.x perdería al importarla? */
export function usesV2Features(data: Pick<VaultData, 'entries' | 'templates' | 'attachments' | 'folders'>): boolean {
  if (data.templates?.length || (data.attachments && Object.keys(data.attachments).length) || data.folders?.length) return true;
  return data.entries.some(e => V2_ENTRY_KEYS.some(k => e[k] !== undefined && e[k] !== false));
}

/** Formato PBKDF2 que correspondería a estos datos (los archivos nuevos son siempre v4). */
export function portableFormatFor(data: Pick<VaultData, 'entries' | 'templates' | 'attachments' | 'folders'>): string {
  return usesV2Features(data) ? EXPORT_FORMAT_PORTABLE_V3 : EXPORT_FORMAT_PORTABLE;
}

export function nativeFormatFor(data: Pick<VaultData, 'entries' | 'templates' | 'attachments' | 'folders'>): string {
  return usesV2Features(data) ? EXPORT_FORMAT_NATIVE_V2 : EXPORT_FORMAT_NATIVE;
}

/** Valida la cabecera v2/v3 (mismo criterio que el escritorio 1.3.1). */
export function assertMasterPayload(parsed: any): MasterExportPayload {
  if (
    typeof parsed?.salt !== 'string' ||
    typeof parsed?.data !== 'string' ||
    (parsed.iterations !== undefined && typeof parsed.iterations !== 'number')
  ) {
    throw new Error('invalid-import-file');
  }
  if (parsed.format === EXPORT_FORMAT_PORTABLE_V4 || parsed.kdf !== undefined) {
    // Un KDF desconocido o con parámetros fuera de rango no se interpreta como PBKDF2.
    const argon2 = parsed.kdf === KDF_ARGON2ID ? parseArgon2Params(parsed.argon2) : null;
    if (!argon2 || parsed.format !== EXPORT_FORMAT_PORTABLE_V4) throw new Error('invalid-import-file');
    return { format: EXPORT_FORMAT_PORTABLE_V4, enc: 'master', kdf: KDF_ARGON2ID, argon2, salt: parsed.salt, data: parsed.data };
  }
  return {
    format: parsed.format === EXPORT_FORMAT_PORTABLE_V3 ? EXPORT_FORMAT_PORTABLE_V3 : EXPORT_FORMAT_PORTABLE,
    enc: 'master',
    iterations: typeof parsed.iterations === 'number' ? parsed.iterations : EXPORT_PBKDF2_ITER,
    salt: parsed.salt,
    data: parsed.data
  };
}

/** Clasifica el texto de un archivo de importación sin descifrarlo. */
export function classifyImport(raw: string): ImportClassification {
  if (typeof raw !== 'string') throw new Error('invalid-import-file');
  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('invalid-import-file');
  }
  if (PORTABLE_FORMATS.includes(parsed?.format) && parsed?.enc === 'master') {
    return { kind: 'master', payload: assertMasterPayload(parsed) };
  }
  if (NATIVE_FORMATS.includes(parsed?.format) && typeof parsed?.vault === 'string') {
    return { kind: 'native', vault: parsed.vault };
  }
  if (Array.isArray(parsed?.entries) || Array.isArray(parsed)) {
    return { kind: 'plain', raw };
  }
  throw new Error('invalid-import-file');
}

export function clampExportIterations(value: number | undefined): number {
  return Math.min(EXPORT_MAX_ITER, Math.max(EXPORT_MIN_ITER, Math.round(value || EXPORT_PBKDF2_ITER)));
}

type ExportKdf = { iterations?: number; kdf?: typeof KDF_ARGON2ID; argon2?: Argon2Params };

function exportKey(password: string, salt: Uint8Array, kdf: ExportKdf, crypto: CryptoProvider): Promise<Uint8Array> {
  if (kdf.kdf === KDF_ARGON2ID && kdf.argon2) {
    return crypto.argon2id ? crypto.argon2id(password, salt, kdf.argon2, 32) : argon2idKeyAsync(password, salt, kdf.argon2, 32);
  }
  return crypto.pbkdf2(password, salt, clampExportIterations(kdf.iterations), 32, 'sha256');
}

/** Cifra el JSON de la bóveda con la contraseña de exportación (formato v4, Argon2id). */
export async function encryptMasterExport(
  plain: string,
  password: string,
  crypto: CryptoProvider
): Promise<MasterExportPayload> {
  // Parámetros fijos (no los calibrados de este equipo): el archivo se abre también en el móvil.
  const argon2 = { ...ARGON2_DEFAULT };
  const salt = crypto.randomBytes(EXPORT_SALT_LEN);
  const key = await exportKey(password, salt, { kdf: KDF_ARGON2ID, argon2 }, crypto);
  try {
    const iv = crypto.randomBytes(GCM_IV_LEN);
    const { ciphertext, tag } = await crypto.aesGcmEncrypt(key, iv, utf8Encode(plain));
    return {
      format: EXPORT_FORMAT_PORTABLE_V4,
      enc: 'master',
      kdf: KDF_ARGON2ID,
      argon2,
      salt: toBase64(salt),
      data: toBase64(concatBytes(iv, tag, ciphertext))
    };
  } finally {
    wipe(key);
  }
}

/** Descifra la parte `data`. Lanza con contraseña incorrecta, archivo truncado o manipulado. */
export async function decryptMasterExport(
  payload: ExportKdf & { salt: string; data: string },
  password: string,
  crypto: CryptoProvider
): Promise<string> {
  const salt = fromBase64(payload.salt);
  const key = await exportKey(password, salt, payload, crypto);
  try {
    const combined = fromBase64(payload.data);
    if (combined.length < 28) throw new Error('invalid-import-file');
    const iv = combined.subarray(0, GCM_IV_LEN);
    const tag = combined.subarray(GCM_IV_LEN, GCM_IV_LEN + GCM_TAG_LEN);
    const body = combined.subarray(GCM_IV_LEN + GCM_TAG_LEN);
    return utf8Decode(await crypto.aesGcmDecrypt(key, iv, body, tag));
  } finally {
    wipe(key);
  }
}

/** Texto exacto del archivo .kpenc (el escritorio escribe JSON.stringify(payload)). */
export function serializeMasterExport(payload: ExportKdf & { salt: string; data: string; format?: string }): string {
  if (payload.kdf === KDF_ARGON2ID && payload.argon2) {
    return JSON.stringify({
      format: EXPORT_FORMAT_PORTABLE_V4,
      enc: 'master',
      kdf: KDF_ARGON2ID,
      argon2: payload.argon2,
      salt: payload.salt,
      data: payload.data
    });
  }
  return JSON.stringify({
    format: payload.format === EXPORT_FORMAT_PORTABLE_V3 ? EXPORT_FORMAT_PORTABLE_V3 : EXPORT_FORMAT_PORTABLE,
    enc: 'master',
    iterations: payload.iterations,
    salt: payload.salt,
    data: payload.data
  });
}

export function exportFilename(date: Date, extension = EXPORT_EXTENSION_PORTABLE): string {
  return `keyping-vault-${date.toISOString().replace(/[:.]/g, '-')}${extension}`;
}

export function entriesFromJson(json: string): ImportEntry[] {
  let data: any;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error('invalid-import-file');
  }
  const list = Array.isArray(data) ? data : data?.entries;
  if (!Array.isArray(list)) throw new Error('invalid-import-file');
  return list.filter((e: any) => e && typeof e === 'object' && !Array.isArray(e));
}

/** Entradas y, si las hay, carpetas, plantillas y adjuntos de una exportación 2.0. */
export function bundleFromJson(json: string): { entries: ImportEntry[]; extras: ImportExtras } {
  const entries = entriesFromJson(json);
  const extras: ImportExtras = {};
  try {
    const data = JSON.parse(json);
    if (data && !Array.isArray(data)) {
      if (Array.isArray(data.folders)) extras.folders = data.folders.filter((f: unknown) => typeof f === 'string');
      if (Array.isArray(data.templates)) extras.templates = data.templates;
      if (data.attachments && typeof data.attachments === 'object' && !Array.isArray(data.attachments)) extras.attachments = data.attachments;
    }
  } catch {
    // entriesFromJson ya ha validado el JSON
  }
  return { entries, extras };
}

export function limitImport(entries: ImportEntry[]): ImportEntry[] {
  if (entries.length > MAX_IMPORT_ENTRIES) throw new Error('import-too-large');
  return entries;
}
