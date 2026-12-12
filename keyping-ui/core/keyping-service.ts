// Servicio KeyPing para plataformas sin proceso principal (móvil). Implementa el mismo contrato
// que el preload del escritorio (window.keyping) con el núcleo compartido:
//   - autenticación: kp-auth.json { salt, iterations, check, kdf, argon2 } con Argon2id (core/kdf.ts; las bóvedas
//     anteriores, PBKDF2-HMAC-SHA512 con 600 000 iteraciones, se migran al desbloquear) y AES-256-GCM, igual que
//     electron/vault/crypto.ts;
//   - bóveda: keyping-vault.kp = iv(12) || tag(16) || AES-256-GCM(JSON), guardada en base64;
//   - exportación/importación: core/export-format.ts (idéntica al escritorio).
// La clave de sesión solo existe en memoria mientras la bóveda está desbloqueada.
import type { CryptoProvider } from './crypto-provider';
import type { VaultData, VaultEntry, VaultIntegrityIssue, VaultIntegrityReport, VaultIntegrityStatus } from './types';
import { concatBytes, fromBase64, fromHex, toBase64, toHex, utf8Decode, utf8Encode, wipe } from './bytes';
import { hmacSha256Hex } from './sha256';
import { VaultOps } from './vault-ops';
import {
  DEFAULT_MAX_HISTORY,
  EntryMetaInput,
  ImportEntry,
  VaultUnreadableError,
  isPlausibleTimestamp,
  migrateVault,
  attachmentBlobs,
  missingAttachmentCount,
  parseVaultJson,
  validateSecret
} from './vault-model';
import {
  EXPORT_EXTENSION_NATIVE,
  MasterExportPayload,
  bundleFromJson,
  classifyImport,
  decryptMasterExport,
  encryptMasterExport,
  exportFilename,
  limitImport,
  nativeFormatFor,
  portableFormatFor
} from './export-format';
import { AttemptGuard } from './attempt-policy';
import { checkPassword } from './password-check';
import { findMostSimilar } from './similarity';
import { safeExternalHref } from './url-utils';
import { ATTACHMENT_PREVIEW_MIME, metaFrom, publicFields, toPublic } from './public-entry';
import type { ImportExtras } from './vault-ops';
import { KDF_ARGON2ID, argon2idKeyAsync, isNewerAuthFile, newVaultArgon2, parseArgon2Params, type Argon2Params } from './kdf';

export const AUTH_FILE = 'kp-auth.json';
export const VAULT_FILE = 'keyping-vault.kp';
export const PENDING_VAULT_FILE = 'keyping-vault.kp.pending';
export const HMAC_KEY_FILE = 'kp-hash.key';
export const SETTINGS_FILE = 'keyping-settings.json';
export const ATTEMPTS_FILE = 'kp-attempts.json';

export const AUTH_PBKDF2_ITER = 600_000;
const MIN_AUTH_ITER = 100_000;
const MAX_AUTH_ITER = 2_000_000;
const KEY_LEN = 32;
const VERIFY_TEXT = 'keyping-master-check';
const IV_LEN = 12;
const TAG_LEN = 16;
export const CLIPBOARD_TTL_MS = 20_000;
const MAX_ID_LENGTH = 128;
const MAX_IMPORT_TEXT = 64 * 1024 * 1024; // cabe una bóveda con 25 MB de adjuntos
const PENDING_IMPORT_TTL_MS = 30 * 60 * 1000;

/** Almacenamiento privado de la app (texto). Cada write debe ser atómico. */
export type TextStore = {
  read(name: string): Promise<string | null>;
  write(name: string, data: string): Promise<void>;
  remove(name: string): Promise<void>;
};

export type NativeServices = {
  /** Copia marcando el contenido como sensible y lo borra a los ttlMs si sigue siendo el nuestro. */
  copySensitive(text: string, ttlMs: number): Promise<boolean>;
  clearClipboardIfOwned(): Promise<void>;
  /** Abre un enlace http(s) ya validado en el navegador del sistema. */
  openExternal(href: string): Promise<boolean>;
  /** Reloj monótono del dispositivo (opcional): hace que el retardo por intentos no dependa de la hora del sistema. */
  monotonicClock?: () => { t: number; boot: number } | null;
  /** Desbloqueo con huella o cara (opcional; solo donde el sistema guarda la clave en hardware). */
  biometric?: BiometricServices;
};

/**
 * El sistema guarda `secret` cifrado con una clave de hardware que solo funciona tras una autenticación
 * biométrica, y que deja de valer si se registra una huella nueva. La app nunca ve la huella.
 */
export type BiometricServices = {
  status(): Promise<{ available: boolean; enabled: boolean }>;
  /** Pide la huella y guarda el secreto. false si se cancela o falla. */
  enable(secret: string, prompt: BiometricPrompt): Promise<boolean>;
  /** Pide la huella y devuelve el secreto guardado; null si se cancela, falla o ya no hay nada guardado. */
  unlock(prompt: BiometricPrompt): Promise<string | null>;
  disable(): Promise<void>;
};
export type BiometricPrompt = { title: string; cancel: string };

export type AuthResult =
  | { ok: true; warning?: 'vault-unreadable' | 'legacy-unverified' }
  | { ok: false; reason: 'invalid' | 'cooldown' | 'auth-missing' | 'vault-unreadable' | 'newer-version' | 'cancelled' | 'biometric-stale' | 'error'; remainingMs?: number; dataDir?: string };

// oldKeys: claves anteriores de esta bóveda, cada una cifrada con la actual (mismo formato que el escritorio).
type AuthRecord = { salt: string; iterations: number; check: string; kdf?: typeof KDF_ARGON2ID; argon2?: Argon2Params; oldKeys?: string[] };
const MAX_OLD_KEYS = 6;

function validPassword(password: unknown, minLength = 1): password is string {
  return typeof password === 'string' && password.length >= minLength && password.length <= 1024;
}

function asId(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > MAX_ID_LENGTH) throw new Error('Invalid id');
  return value;
}

// Vista previa de una importación: solo los campos públicos conocidos (lista blanca). Antes se devolvía
// cualquier clave desconocida del archivo, y uno hostil podía llenar la interfaz de datos arbitrarios.
function previewEntry(e: ImportEntry): Record<string, unknown> {
  const src: any = e && typeof e === 'object' ? e : {};
  return toPublic({ ...src, customFields: Array.isArray(src.customFields) ? src.customFields.filter((f: any) => f && typeof f === 'object') : undefined }, true);
}

function computeStatus(issues: VaultIntegrityIssue[]): VaultIntegrityStatus {
  if (!issues.length) return 'ok';
  const hasError = issues.some(i => i.code !== 'missing-file' && i.code !== 'implausible-timestamps');
  return hasError ? 'error' : 'warn';
}

export class KeypingService {
  private sessionKey: Uint8Array | null = null;
  /** Sube en cada bloqueo: una derivación que termina después de un bloqueo no debe abrir la sesión. */
  private lockGeneration = 0;
  private hmacKey: Uint8Array | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private pendingImport: { entries: ImportEntry[]; extras: ImportExtras; source: 'encrypted' | 'plain' | 'master'; at: number } | null = null;
  private lockListeners = new Set<() => void>();
  private readonly attempts: AttemptGuard;
  private readonly ops: VaultOps;
  private ready: Promise<void>;

  constructor(
    readonly platform: string,
    private readonly store: TextStore,
    private readonly crypto: CryptoProvider,
    private readonly native: NativeServices,
    private readonly now: () => number = Date.now
  ) {
    this.attempts = new AttemptGuard({
      read: () => store.read(ATTEMPTS_FILE),
      write: data => store.write(ATTEMPTS_FILE, data)
    }, now, () => native.monotonicClock?.() ?? null);
    this.ready = this.attempts.load();
    this.ops = new VaultOps({
      load: () => this.loadVault(),
      save: data => this.saveVault(data),
      hasher: async () => {
        const key = await this.getHmacKey();
        return (secret: string) => hmacSha256Hex(secret, key);
      },
      uuid: () => crypto.randomUUID(),
      now,
      historyLimit: async () => (await this.loadSettings()).maxHistoryPerEntry,
      lock: fn => this.withLock(fn)
    });
  }

  // ---------------- Infraestructura ----------------

  // Las operaciones con la contraseña maestra van de una en una: dos a la vez podían saltarse la espera por
  // intentos fallidos o dejar en memoria una clave que ya no es la del disco (una migrando y otra desbloqueando).
  private authQueue: Promise<unknown> = Promise.resolve();
  // La generación de bloqueo se toma al pedir la operación, no al empezarla: un bloqueo mientras espera
  // en la cola también la anula.
  private serialAuth<T>(fn: (generation: number) => Promise<T>): Promise<T> {
    const generation = this.lockGeneration;
    const step = (): Promise<T> => fn(generation);
    const run = this.authQueue.then(step, step);
    this.authQueue = run.catch(() => undefined);
    return run;
  }

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private isUnlocked(): boolean {
    return !!this.sessionKey;
  }

  private guard<T>(fn: () => Promise<T> | T, whenLocked?: () => T): Promise<T> {
    if (!this.isUnlocked()) {
      if (whenLocked) return Promise.resolve(whenLocked());
      return Promise.reject(new Error('Session locked'));
    }
    return Promise.resolve().then(fn);
  }

  private async encrypt(plain: string, key: Uint8Array): Promise<string> {
    const iv = this.crypto.randomBytes(IV_LEN);
    const { ciphertext, tag } = await this.crypto.aesGcmEncrypt(key, iv, utf8Encode(plain));
    return toBase64(concatBytes(iv, tag, ciphertext));
  }

  private async decryptBytes(bytes: Uint8Array, key: Uint8Array): Promise<string> {
    if (bytes.length < IV_LEN + TAG_LEN) throw new Error('Ciphertext too short');
    const iv = bytes.subarray(0, IV_LEN);
    const tag = bytes.subarray(IV_LEN, IV_LEN + TAG_LEN);
    return utf8Decode(await this.crypto.aesGcmDecrypt(key, iv, bytes.subarray(IV_LEN + TAG_LEN), tag));
  }

  private async loadAuth(): Promise<AuthRecord | null> {
    try {
      const parsed = JSON.parse((await this.store.read(AUTH_FILE)) ?? '');
      if (typeof parsed?.salt !== 'string' || typeof parsed?.check !== 'string' || typeof parsed?.iterations !== 'number') return null;
      const it = Math.max(MIN_AUTH_ITER, Math.min(MAX_AUTH_ITER, Math.round(parsed.iterations)));
      const base: AuthRecord = { salt: parsed.salt, check: parsed.check, iterations: it };
      if (Array.isArray(parsed.oldKeys)) {
        const oldKeys = parsed.oldKeys.filter((k: unknown): k is string => typeof k === 'string' && /^[0-9a-f]{120,400}$/.test(k));
        if (oldKeys.length) base.oldKeys = oldKeys.slice(0, MAX_OLD_KEYS);
      }
      if (parsed.kdf === undefined) return base;
      // Un KDF desconocido o con parámetros fuera de rango no se interpreta como PBKDF2: el archivo no es válido.
      const argon2 = parsed.kdf === KDF_ARGON2ID ? parseArgon2Params(parsed.argon2) : null;
      return argon2 ? { ...base, kdf: KDF_ARGON2ID, argon2 } : null;
    } catch {
      return null;
    }
  }

  /**
   * El archivo de acceso existe y está bien formado, pero usa una derivación que esta versión no conoce: lo
   * escribió un KeyPing más nuevo. No es una contraseña incorrecta, y no debe contar como intento fallido.
   */
  private async authFromNewerVersion(): Promise<boolean> {
    try {
      return isNewerAuthFile(JSON.parse((await this.store.read(AUTH_FILE)) ?? ''));
    } catch {
      return false;
    }
  }

  /** Claves anteriores de la bóveda, descifradas con la clave de la sesión. Vacío si está bloqueada. */
  private async previousKeys(): Promise<Uint8Array[]> {
    const session = this.sessionKey;
    if (!session) return [];
    const out: Uint8Array[] = [];
    for (const wrapped of (await this.loadAuth())?.oldKeys ?? []) {
      try {
        const key = fromHex(await this.decryptBytes(fromHex(wrapped), session));
        if (key.length === KEY_LEN) out.push(key);
      } catch {
        /* envuelta con otra clave: no sirve */
      }
    }
    return out;
  }

  /** Descifra con la clave de la sesión y, si no es de esa clave, con las anteriores de esta misma bóveda. */
  private async decryptWithSessionOrPrevious(bytes: Uint8Array): Promise<string> {
    try {
      return await this.decryptBytes(bytes, this.sessionKey!);
    } catch (err) {
      for (const key of await this.previousKeys()) {
        try {
          return await this.decryptBytes(bytes, key);
        } catch {
          /* siguiente */
        } finally {
          wipe(key);
        }
      }
      throw err;
    }
  }

  private async deriveNewAuth(password: string, previousKeys: Uint8Array[] = []): Promise<{ auth: AuthRecord; key: Uint8Array }> {
    const salt = this.crypto.randomBytes(32);
    const argon2 = newVaultArgon2();
    const key = await this.argon2(password, salt, argon2);
    const iv = this.crypto.randomBytes(IV_LEN);
    const { ciphertext, tag } = await this.crypto.aesGcmEncrypt(key, iv, utf8Encode(VERIFY_TEXT));
    const check = toHex(concatBytes(iv, tag, ciphertext));
    const auth: AuthRecord = { salt: toHex(salt), iterations: AUTH_PBKDF2_ITER, check, kdf: KDF_ARGON2ID, argon2 };
    // Las claves anteriores viajan en el mismo archivo (una sola escritura), cifradas con la nueva: las
    // exportaciones nativas hechas con ellas se siguen pudiendo abrir.
    const wrapped: string[] = [];
    for (const k of previousKeys.slice(0, MAX_OLD_KEYS)) wrapped.push(toHex(fromBase64(await this.encrypt(toHex(k), key))));
    if (wrapped.length) auth.oldKeys = wrapped;
    return { auth, key };
  }

  private argon2(password: string, salt: Uint8Array, params: Argon2Params): Promise<Uint8Array> {
    return this.crypto.argon2id
      ? this.crypto.argon2id(password, salt, params, KEY_LEN)
      : argon2idKeyAsync(password, salt, params, KEY_LEN);
  }

  private async verifyAndDerive(password: string): Promise<Uint8Array | null> {
    const auth = await this.loadAuth();
    if (!auth) return null;
    const key = auth.kdf === KDF_ARGON2ID && auth.argon2
      ? await this.argon2(password, fromHex(auth.salt), auth.argon2)
      : await this.crypto.pbkdf2(password, fromHex(auth.salt), auth.iterations, KEY_LEN, 'sha512');
    try {
      const check = fromHex(auth.check);
      if (check.length < IV_LEN + TAG_LEN + 1) throw new Error('short');
      const plain = await this.decryptBytes(check, key);
      if (plain === VERIFY_TEXT) return key;
    } catch {
      /* contraseña incorrecta */
    }
    wipe(key);
    return null;
  }

  private setSessionKey(key: Uint8Array): void {
    wipe(this.sessionKey);
    this.sessionKey = Uint8Array.from(key);
  }

  private async getHmacKey(): Promise<Uint8Array> {
    if (this.hmacKey) return this.hmacKey;
    try {
      const parsed = JSON.parse((await this.store.read(HMAC_KEY_FILE)) ?? '');
      const key = fromHex(parsed.key);
      if (key.length >= 16) return (this.hmacKey = key);
    } catch {
      /* se regenera abajo */
    }
    const key = this.crypto.randomBytes(32);
    await this.store.write(HMAC_KEY_FILE, JSON.stringify({ key: toHex(key) }));
    return (this.hmacKey = key);
  }

  private async loadSettings(): Promise<{ maxHistoryPerEntry: number }> {
    try {
      const parsed = JSON.parse((await this.store.read(SETTINGS_FILE)) ?? '');
      const v = Number.isFinite(parsed.maxHistoryPerEntry) ? parsed.maxHistoryPerEntry : DEFAULT_MAX_HISTORY;
      return { maxHistoryPerEntry: Math.min(200, Math.max(1, v)) };
    } catch {
      return { maxHistoryPerEntry: DEFAULT_MAX_HISTORY };
    }
  }

  private async readVaultBytes(name = VAULT_FILE): Promise<Uint8Array | null> {
    const text = await this.store.read(name);
    return text === null ? null : fromBase64(text);
  }

  private async loadVault(key: Uint8Array | null = this.sessionKey): Promise<VaultData> {
    if (!key) throw new Error('No active session');
    const bytes = await this.readVaultBytes();
    if (!bytes) return { entries: [] };
    if (bytes.byteLength < 28) throw new VaultUnreadableError('too-short');
    let json: string;
    try {
      json = await this.decryptBytes(bytes, key);
    } catch {
      throw new VaultUnreadableError('decrypt-failed');
    }
    return parseVaultJson(json, () => this.crypto.randomUUID());
  }

  private async saveVault(data: VaultData): Promise<void> {
    if (!this.sessionKey) throw new Error('No active session');
    await this.store.write(VAULT_FILE, await this.encrypt(JSON.stringify(data), this.sessionKey));
  }

  private async recoverPending(key: Uint8Array): Promise<void> {
    const pending = await this.store.read(PENDING_VAULT_FILE);
    if (pending === null) return;
    try {
      parseVaultJson(await this.decryptBytes(fromBase64(pending), key), () => this.crypto.randomUUID());
    } catch {
      // El auth nuevo nunca se guardó: el pendiente no sirve.
      await this.store.remove(PENDING_VAULT_FILE);
      return;
    }
    // Es la única copia cifrada con la clave actual: solo se borra si la promoción se ha escrito.
    await this.store.write(VAULT_FILE, pending);
    await this.store.remove(PENDING_VAULT_FILE);
  }

  /**
   * Deriva una clave nueva para `password` (sal nueva, Argon2id) y recifra la bóveda en dos fases: bóveda
   * pendiente con la clave nueva -> kp-auth.json -> promoción. Si falla antes de guardar kp-auth.json no cambia
   * nada; si falla después, el siguiente desbloqueo completa el cambio (recoverPending). Lo usan el cambio de
   * contraseña maestra y el paso de PBKDF2 a Argon2id.
   */
  private rekey(password: string, generation: number): Promise<void> {
    return this.withLock(async () => {
      const exists = (await this.store.read(VAULT_FILE)) !== null;
      const vault = exists ? await this.loadVault() : null; // ilegible -> aborta sin tocar nada
      const previous = this.sessionKey ? [Uint8Array.from(this.sessionKey), ...(await this.previousKeys())] : [];
      const { auth, key } = await this.deriveNewAuth(password, previous);
      for (const k of previous) wipe(k);
      if (vault) await this.store.write(PENDING_VAULT_FILE, await this.encrypt(JSON.stringify(vault), key));
      await this.store.write(AUTH_FILE, JSON.stringify(auth));
      // Si se bloqueó durante el cambio, el cambio se completa pero la sesión sigue cerrada.
      if (generation === this.lockGeneration) this.setSessionKey(key);
      wipe(key);
      if (vault) {
        await this.store.write(VAULT_FILE, (await this.store.read(PENDING_VAULT_FILE))!);
        await this.store.remove(PENDING_VAULT_FILE);
      }
      // La clave ha cambiado: la que guardaba el desbloqueo con huella ya no abre nada. Se apaga y se vuelve
      // a activar desde Ajustes (activarlo exige la huella, no se puede hacer aquí por detrás).
      await this.native.biometric?.disable().catch(() => undefined);
    });
  }

  private failAttempt(): AuthResult {
    this.attempts.recordFailure();
    const remainingMs = this.attempts.remainingMs();
    return remainingMs > 0 ? { ok: false, reason: 'cooldown', remainingMs } : { ok: false, reason: 'invalid' };
  }

  private async finishUnlock(): Promise<AuthResult> {
    await this.attempts.reset();
    try {
      await this.loadVault();
      return { ok: true };
    } catch {
      return { ok: true, warning: 'vault-unreadable' };
    }
  }

  /** Bloquea: borra la clave, la importación pendiente y el portapapeles si sigue siendo nuestro. */
  lockNow(notify = true): void {
    const was = this.isUnlocked();
    this.lockGeneration++;
    wipe(this.sessionKey);
    this.sessionKey = null;
    this.pendingImport = null;
    void this.native.clearClipboardIfOwned();
    if (notify && was) for (const l of this.lockListeners) l();
  }

  // ---------------- Contrato window.keyping ----------------

  minimizeWindow = async (): Promise<void> => {};
  maximizeWindow = async (): Promise<void> => {};
  closeWindow = async (): Promise<void> => {};
  ping = async () => 'pong';

  hasVault = async (): Promise<boolean> =>
    (await this.store.read(AUTH_FILE)) !== null || (await this.store.read(VAULT_FILE)) !== null;

  authSetup = (password: unknown): Promise<AuthResult> => this.serialAuth(async (): Promise<AuthResult> => {
    await this.ready;
    if (!validPassword(password, 8)) throw new Error('Invalid password length');
    if (this.isUnlocked() || (await this.store.read(AUTH_FILE)) !== null) throw new Error('Unauthorized');
    if ((await this.store.read(VAULT_FILE)) !== null) return { ok: false, reason: 'auth-missing' };
    const { auth, key } = await this.deriveNewAuth(password);
    await this.store.write(AUTH_FILE, JSON.stringify(auth));
    this.setSessionKey(key);
    wipe(key);
    return this.finishUnlock();
  });

  authUnlock = (password: unknown): Promise<AuthResult> => this.serialAuth(async (generation): Promise<AuthResult> => {
    await this.ready;
    if (!validPassword(password)) return { ok: false, reason: 'invalid' };
    if (this.attempts.isCoolingDown()) return { ok: false, reason: 'cooldown', remainingMs: this.attempts.remainingMs() };
    try {
      if ((await this.store.read(AUTH_FILE)) === null) {
        return (await this.store.read(VAULT_FILE)) !== null ? { ok: false, reason: 'auth-missing' } : { ok: false, reason: 'invalid' };
      }
      if (await this.authFromNewerVersion()) return { ok: false, reason: 'newer-version' };
      const key = await this.verifyAndDerive(password);
      if (!key) return this.failAttempt();
      await this.withLock(() => this.recoverPending(key)).catch(() => undefined);
      if (generation !== this.lockGeneration) {
        // Se bloqueó (segundo plano, inactividad) mientras se derivaba la clave: no se abre la sesión.
        wipe(key);
        return { ok: false, reason: 'error' };
      }
      this.setSessionKey(key);
      wipe(key);
      // Bóveda con la derivación anterior (PBKDF2): pasa a Argon2id con la misma contraseña. Si falla, la
      // sesión sigue abierta con la clave de siempre y se reintenta en el próximo desbloqueo.
      if ((await this.loadAuth())?.kdf !== KDF_ARGON2ID) await this.rekey(password, generation).catch(() => undefined);
      // Se bloqueó durante la migración: en disco queda completa, pero la sesión no se abre.
      if (generation !== this.lockGeneration) return { ok: false, reason: 'error' };
    } catch {
      return { ok: false, reason: 'error' };
    }
    return this.finishUnlock();
  });

  // ---------------- Desbloqueo con huella ----------------

  biometricStatus = async (): Promise<{ available: boolean; enabled: boolean }> => {
    try {
      const s = await this.native.biometric?.status();
      return { available: s?.available === true, enabled: s?.available === true && s?.enabled === true };
    } catch {
      return { available: false, enabled: false };
    }
  };

  /** Solo con la bóveda abierta: guarda la clave de la sesión bajo la huella. */
  biometricEnable = (prompt: BiometricPrompt): Promise<boolean> => this.serialAuth(async (generation): Promise<boolean> => {
    const bio = this.native.biometric;
    if (!bio || !this.sessionKey || generation !== this.lockGeneration) return false;
    const secret = toBase64(this.sessionKey);
    try {
      return (await bio.enable(secret, prompt)) === true;
    } catch {
      return false;
    }
  });

  biometricDisable = async (): Promise<void> => {
    await this.native.biometric?.disable().catch(() => undefined);
  };

  /**
   * Abre la sesión con la clave que el sistema entrega tras la huella. La clave se comprueba contra
   * kp-auth.json igual que la derivada de la contraseña; si ya no vale (cambió la contraseña), se apaga.
   * Los fallos de huella los limita el propio sistema (bloqueo tras varios intentos).
   */
  authUnlockBiometric = (prompt: BiometricPrompt): Promise<AuthResult> => this.serialAuth(async (generation): Promise<AuthResult> => {
    await this.ready;
    const bio = this.native.biometric;
    if (!bio) return { ok: false, reason: 'error' };
    if (this.attempts.isCoolingDown()) return { ok: false, reason: 'cooldown', remainingMs: this.attempts.remainingMs() };
    let key: Uint8Array | null = null;
    try {
      const auth = await this.loadAuth();
      if (!auth) return { ok: false, reason: (await this.authFromNewerVersion()) ? 'newer-version' : 'error' };
      const secret = await bio.unlock(prompt);
      if (typeof secret !== 'string' || !secret) return { ok: false, reason: 'cancelled' };
      key = fromBase64(secret);
      let valid = false;
      try {
        valid = key.length === KEY_LEN && (await this.decryptBytes(fromHex(auth.check), key)) === VERIFY_TEXT;
      } catch {
        valid = false;
      }
      if (!valid) {
        await bio.disable().catch(() => undefined);
        return { ok: false, reason: 'biometric-stale' };
      }
      const k = key;
      await this.withLock(() => this.recoverPending(k)).catch(() => undefined);
      if (generation !== this.lockGeneration) return { ok: false, reason: 'error' };
      this.setSessionKey(key);
    } catch {
      return { ok: false, reason: 'error' };
    } finally {
      wipe(key);
    }
    return this.finishUnlock();
  });

  authChange = (current: unknown, next: unknown): Promise<AuthResult> => this.serialAuth(async (generation): Promise<AuthResult> => {
    await this.ready;
    if (!validPassword(current) || !validPassword(next, 8)) return { ok: false, reason: 'invalid' };
    if (this.attempts.isCoolingDown()) return { ok: false, reason: 'cooldown', remainingMs: this.attempts.remainingMs() };
    const currentKey = await this.verifyAndDerive(current);
    if (!currentKey) return this.failAttempt();
    wipe(currentKey);
    await this.attempts.reset();
    try {
      await this.rekey(next, generation);
    } catch (err) {
      return { ok: false, reason: err instanceof VaultUnreadableError ? 'vault-unreadable' : 'error' };
    }
    return { ok: true };
  });

  authVerify = (password: unknown): Promise<boolean> => this.serialAuth(async (): Promise<boolean> => {
    if (!this.isUnlocked() || !validPassword(password) || this.attempts.isCoolingDown()) return false;
    const key = await this.verifyAndDerive(password);
    if (!key) {
      this.attempts.recordFailure();
      return false;
    }
    wipe(key);
    return true;
  });

  sessionLock = async (): Promise<void> => this.lockNow(false);

  onSessionLocked = (listener: () => void): (() => void) => {
    this.lockListeners.add(listener);
    return () => this.lockListeners.delete(listener);
  };

  getMainCooldown = async () => {
    await this.ready;
    return this.attempts.snapshot();
  };

  setAttemptPolicy = (policy: unknown) => this.guard(() => this.attempts.setPolicy(policy));

  checkCandidate = (pwd: unknown) =>
    this.guard(
      () => checkPassword(typeof pwd === 'string' ? pwd : '', async p => findMostSimilar(p, (await this.loadVault()).entries)),
      () => ({ level: 'ok', reasons: [], codes: [] }) as any
    );

  savePassword = (pwd: unknown, label?: string, loginUrl?: string, passwordChangeUrl?: string, username?: string,
    email?: string, folder?: string, twoFactorEnabled?: boolean, iconName?: string, iconSource?: 'auto' | 'manual',
    detectedService?: string) =>
    this.guard(async () => toPublic(await this.ops.add(validateSecret(pwd), metaFrom({
      label, loginUrl, passwordChangeUrl, username, email, folder, twoFactorEnabled, iconName, iconSource, detectedService
    }))));

  listPasswords = () =>
    this.guard(async () => (await this.ops.entries()).filter(e => e.active !== false).map(e => toPublic(e)), () => []);

  copyPassword = (id: unknown) =>
    this.guard(async () => {
      const secret = await this.ops.passwordPlain(asId(id));
      if (!secret) return false;
      return this.native.copySensitive(secret, CLIPBOARD_TTL_MS);
    }, () => false);

  copyText = (text: unknown) =>
    this.guard(async () => {
      if (typeof text !== 'string' || !text || text.length > 10_000) return false;
      return this.native.copySensitive(text, CLIPBOARD_TTL_MS);
    }, () => false);

  copySecure = (text: unknown) => this.copyText(text);

  getPasswordHashes = () => this.guard(() => this.ops.passwordHashes(), () => []);

  deletePassword = (id: unknown) => this.guard(async () => { await this.ops.softDelete(asId(id)); return true; });

  updatePassword = (id: unknown, pwd: unknown) =>
    this.guard(async () => {
      // El núcleo valida el valor según el tipo (una nota admite más texto que una contraseña).
      const updated = await this.ops.replacePassword(asId(id), pwd as string);
      if (!updated) throw new Error('Entry not found');
      return toPublic(updated);
    });

  updateMeta = (id: unknown, label?: string, loginUrl?: string, passwordChangeUrl?: string, username?: string,
    email?: string, folder?: string, twoFactorEnabled?: boolean, iconName?: string, iconSource?: 'auto' | 'manual',
    detectedService?: string) =>
    this.guard(async () => toPublic(await this.ops.updateMeta(asId(id), metaFrom({
      label, loginUrl, passwordChangeUrl, username, email, folder, twoFactorEnabled, iconName, iconSource, detectedService
    }))));

  getPasswordHistory = (id: unknown) =>
    this.guard(async () => (await this.ops.history(asId(id))).map(e => toPublic(e, true)));

  restorePasswordVersion = (id: unknown) =>
    this.guard(async () => {
      const restored = await this.ops.restoreVersion(asId(id));
      if (!restored) throw new Error('Version not found');
      return toPublic(restored, true);
    });

  deletePasswordVersion = (id: unknown) => this.guard(() => this.ops.deleteVersion(asId(id)));
  clearPasswordHistory = (id: unknown) => this.guard(() => this.ops.clearHistory(asId(id)));
  getPassword = (id: unknown) => this.guard(() => this.ops.passwordPlain(asId(id)), () => null);

  // ---- 2.0: tipos, campos personalizados, carpetas anidadas y adjuntos ----

  /** Alta con objeto (tipo, campos, etiquetas, caducidad...). El núcleo valida el secreto según el tipo. */
  createEntry = (secret: unknown, meta?: unknown) =>
    this.guard(async () => toPublic(await this.ops.add(secret as string, metaFrom(meta))));

  /** Cambia solo los metadatos que lleguen; lo que no llega se conserva. */
  updateEntry = (id: unknown, meta?: unknown) =>
    this.guard(async () => toPublic(await this.ops.updateMeta(asId(id), metaFrom(meta))));

  /** Valor de un campo personalizado (los ocultos no salen nunca en las listas). */
  getFieldValue = (entryId: unknown, fieldId: unknown) =>
    this.guard(() => this.ops.fieldValue(asId(entryId), asId(fieldId)), () => null);

  copyField = (entryId: unknown, fieldId: unknown) =>
    this.guard(async () => {
      const value = await this.ops.fieldValue(asId(entryId), asId(fieldId));
      if (!value) return false;
      return this.native.copySensitive(value, CLIPBOARD_TTL_MS);
    }, () => false);

  listFolders = () => this.guard(() => this.ops.folders(), () => []);

  createFolder = (path: unknown) =>
    this.guard(() => {
      if (typeof path !== 'string') throw new Error('invalid-folder');
      return this.ops.createFolder(path);
    });

  /** Vista previa de un adjunto: solo imágenes y texto, en memoria. El resto se abre en el ordenador. */
  previewAttachment = (entryId: unknown, attachmentId: unknown) =>
    this.guard(async () => {
      const found = await this.ops.attachmentData(asId(entryId), asId(attachmentId));
      if (!found || !ATTACHMENT_PREVIEW_MIME.test(found.meta.mime)) return null;
      if (found.meta.mime === 'text/plain') return { kind: 'text', text: utf8Decode(fromBase64(found.dataBase64)) };
      return { kind: 'image', dataUrl: `data:${found.meta.mime};base64,${found.dataBase64}` };
    }, () => null);

  openExternal = async (rawUrl: unknown): Promise<boolean> => {
    const href = safeExternalHref(rawUrl);
    if (!href) return false;
    try {
      return await this.native.openExternal(href);
    } catch {
      return false;
    }
  };

  getHistorySettings = () => this.guard(() => this.loadSettings());

  updateHistorySettings = (maxHistoryPerEntry: unknown) =>
    this.guard(async () => {
      const v = Number(maxHistoryPerEntry);
      if (!Number.isFinite(v)) throw new Error('invalid-history-limit');
      const next = { maxHistoryPerEntry: Math.min(200, Math.max(1, v)) };
      await this.store.write(SETTINGS_FILE, JSON.stringify(next));
      return next;
    });

  compactVault = (keepOnlyCurrent?: boolean, maxHistoryPerEntry?: number) =>
    this.guard(() => this.ops.compact({
      keepOnlyCurrent: keepOnlyCurrent === true,
      maxHistoryPerEntry: typeof maxHistoryPerEntry === 'number' ? maxHistoryPerEntry : undefined
    }));

  checkVaultIntegrity = () => this.guard(() => this.integrity());

  private async integrity(): Promise<VaultIntegrityReport> {
    const issues: VaultIntegrityIssue[] = [];
    const checkedAt = this.now();
    const report = (fileExists: boolean, entries?: number): VaultIntegrityReport =>
      ({ status: computeStatus(issues), fileExists, issues, ...(entries === undefined ? {} : { entries }), checkedAt });
    let bytes: Uint8Array | null;
    try {
      bytes = await this.readVaultBytes();
    } catch {
      issues.push({ code: 'read-error' });
      return report(false);
    }
    if (!bytes) {
      issues.push({ code: 'missing-file' });
      return report(false);
    }
    if (bytes.byteLength < 28) {
      issues.push({ code: 'invalid-header', detail: 'too-short' });
      return report(true);
    }
    let json: string;
    try {
      json = await this.decryptBytes(bytes, this.sessionKey!);
    } catch {
      issues.push({ code: 'decrypt-failed' });
      return report(true);
    }
    let parsed: any;
    try {
      parsed = JSON.parse(json);
    } catch {
      issues.push({ code: 'invalid-json' });
      return report(true);
    }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.entries)) {
      issues.push({ code: 'invalid-structure' });
      return report(true);
    }
    const migrated = migrateVault(parsed, () => this.crypto.randomUUID());
    const now = this.now();
    const implausible = migrated.entries.filter((entry: VaultEntry) => {
      const createdOk = isPlausibleTimestamp(entry.createdAt, now);
      const updatedOk = typeof entry.updatedAt === 'undefined'
        ? true
        : isPlausibleTimestamp(entry.updatedAt, now) && entry.updatedAt >= entry.createdAt;
      return !(createdOk && updatedOk);
    }).length;
    if (implausible > 0) issues.push({ code: 'implausible-timestamps', count: implausible });
    // migrateVault solo devuelve las entradas: el contenido de los adjuntos se lee del JSON original.
    const missingAttachments = missingAttachmentCount({ entries: migrated.entries, attachments: attachmentBlobs(parsed) });
    if (missingAttachments > 0) issues.push({ code: 'attachment-missing', count: missingAttachments });
    return report(true, migrated.entries.length);
  }

  // ---------------- Exportación e importación ----------------

  exportVault = (mode?: 'native' | 'master', password?: string, includeHistory?: boolean) =>
    this.guard(async () => {
      const history = includeHistory !== false;
      const json = await this.ops.exportJson(history);
      const at = new Date(this.now());
      // El nativo conserva el formato 1.x si la bóveda no usa nada de 2.0; el portable es siempre v4 (Argon2id).
      const parsed = JSON.parse(json);
      if (mode === 'native') {
        const enc = await this.encrypt(json, this.sessionKey!);
        return { base64: enc, filename: exportFilename(at, EXPORT_EXTENSION_NATIVE), format: nativeFormatFor(parsed), enc: 'native' };
      }
      // La misma longitud mínima que la contraseña maestra: un archivo exportado se puede atacar sin límite de intentos.
      if (!validPassword(password, 8)) throw new Error('Password required for export');
      const payload: MasterExportPayload = await encryptMasterExport(json, password, this.crypto);
      return { payload, filename: exportFilename(at), format: payload.format, enc: payload.enc };
    });

  parseImport = (raw: unknown, password?: unknown) =>
    this.guard(async () => {
      if (typeof raw !== 'string' || raw.length > MAX_IMPORT_TEXT) throw new Error('invalid-import-file');
      const kind = classifyImport(raw);
      let entries: ImportEntry[];
      let extras: ImportExtras = {};
      let source: 'encrypted' | 'plain' | 'master';
      if (kind.kind === 'master') {
        if (!validPassword(password)) {
          this.pendingImport = null;
          return { source: 'master', requiresPassword: true, entries: [] };
        }
        let json: string;
        try {
          json = await decryptMasterExport(kind.payload, password, this.crypto);
        } catch {
          throw new Error('import-wrong-password');
        }
        const b = bundleFromJson(json);
        entries = limitImport(b.entries);
        extras = b.extras;
        source = 'master';
      } else if (kind.kind === 'native') {
        let json: string;
        try {
          json = await this.decryptWithSessionOrPrevious(fromBase64(kind.vault));
        } catch {
          // Exportación nativa: solo se abre con la clave de esta bóveda (la actual o una anterior suya).
          throw new Error('import-native-key-mismatch');
        }
        const b = bundleFromJson(json);
        entries = limitImport(b.entries);
        extras = b.extras;
        source = 'encrypted';
      } else {
        const b = bundleFromJson(kind.raw);
        entries = limitImport(b.entries);
        extras = b.extras;
        source = 'plain';
      }
      this.pendingImport = { entries, extras, source, at: this.now() };
      return { source, entries: entries.map(previewEntry) };
    });

  importVault = (modeInput: unknown, selection?: unknown) =>
    this.guard(async () => {
      const mode = modeInput === 'overwrite' ? 'overwrite' : modeInput === 'merge' ? 'merge' : null;
      if (!mode) throw new Error('invalid-import-mode');
      const pending = this.pendingImport;
      if (!pending || this.now() - pending.at > PENDING_IMPORT_TTL_MS) {
        this.pendingImport = null;
        throw new Error('import-expired');
      }
      if (mode === 'overwrite') {
        const imported = await this.ops.overwrite(pending.entries, pending.extras);
        this.pendingImport = null;
        return { imported, overwritten: true };
      }
      const sel: unknown[] = Array.isArray(selection) ? selection : [];
      const byId = new Map<string, ImportEntry>();
      for (const e of pending.entries) if (typeof e.id === 'string') byId.set(e.id, e);
      const now = this.now();
      const toMerge: ImportEntry[] = [];
      const used = new Set<number>();
      for (const s of sel) {
        const idx = Number((s as any)?.idx);
        if (!Number.isInteger(idx) || idx < 0 || idx >= pending.entries.length || used.has(idx)) continue;
        used.add(idx);
        const head = { ...pending.entries[idx] };
        const label = (s as any)?.label;
        if (typeof label === 'string') head.label = label.slice(0, 512);
        head.updatedAt = now;
        toMerge.push(head);
        // Versiones anteriores de esa entrada (historial) dentro del mismo archivo.
        const seen = new Set<string>(head.id ? [head.id] : []);
        let prev = typeof head.previousId === 'string' ? byId.get(head.previousId) : undefined;
        while (prev && !(prev.id && seen.has(prev.id))) {
          if (prev.id) seen.add(prev.id);
          toMerge.push(prev);
          prev = typeof prev.previousId === 'string' ? byId.get(prev.previousId) : undefined;
        }
      }
      const imported = await this.ops.merge(toMerge, pending.extras);
      this.pendingImport = null;
      return { imported, overwritten: false };
    });

  /** Objeto con la forma exacta de window.keyping (métodos enlazados). */
  asBridge(): Record<string, unknown> {
    const out: Record<string, unknown> = { platform: this.platform };
    for (const key of Object.keys(this)) {
      const v = (this as any)[key];
      if (typeof v === 'function') out[key] = v;
    }
    return out;
  }
}
