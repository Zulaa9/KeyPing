// Derivación de la clave de la bóveda a partir de la contraseña maestra (núcleo compartido).
// Desde la 2.1 se usa Argon2id (RFC 9106): además de tiempo exige memoria, así que probar contraseñas con
// tarjetas gráficas o hardware dedicado cuesta muchísimo más que con PBKDF2. Las bóvedas anteriores
// (PBKDF2-HMAC-SHA512) se siguen abriendo y pasan a Argon2id en el primer desbloqueo correcto.
// La implementación es @noble/hashes (JavaScript puro): funciona igual en Node/Electron y en el WebView del
// móvil sin relajar la política de contenido (no necesita WebAssembly).
import { argon2id, argon2idAsync } from '@noble/hashes/argon2';
import { utf8Encode } from './bytes';

export type Argon2Params = {
  /** Memoria en KiB. */
  m: number;
  /** Pasadas. */
  t: number;
  /** Carriles. */
  p: number;
};

/** Parámetros de las bóvedas nuevas: 64 MiB y 2 pasadas (por encima del mínimo de OWASP, 19 MiB y 2 pasadas). */
export const ARGON2_DEFAULT: Argon2Params = { m: 65_536, t: 2, p: 1 };

// Lo que se acepta de un kp-auth.json: nunca por debajo del mínimo recomendado, y con tope para que un
// archivo manipulado no pueda agotar la memoria o bloquear el desbloqueo durante minutos.
export const ARGON2_MIN: Argon2Params = { m: 19_456, t: 1, p: 1 };
export const ARGON2_MAX: Argon2Params = { m: 262_144, t: 10, p: 4 };

export const KDF_ARGON2ID = 'argon2id';

function intIn(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const n = Math.round(value);
  return n >= min && n <= max ? n : null;
}

/** Parámetros leídos de un archivo: null si falta alguno o está fuera de rango (el archivo no es válido). */
export function parseArgon2Params(raw: unknown): Argon2Params | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const m = intIn(r['m'], ARGON2_MIN.m, ARGON2_MAX.m);
  const t = intIn(r['t'], ARGON2_MIN.t, ARGON2_MAX.t);
  const p = intIn(r['p'], ARGON2_MIN.p, ARGON2_MAX.p);
  if (m === null || t === null || p === null) return null;
  // Con poca memoria se exigen al menos dos pasadas (equivalencias de OWASP).
  if (m < 47_104 && t < 2) return null;
  return { m, t, p };
}

/** Clave de `length` bytes. La contraseña va en UTF-8, igual que con PBKDF2. Bloquea el hilo mientras calcula. */
export function argon2idKey(password: string, salt: Uint8Array, params: Argon2Params, length = 32): Uint8Array {
  const pwd = utf8Encode(password);
  try {
    return argon2id(pwd, salt, { m: params.m, t: params.t, p: params.p, dkLen: length });
  } finally {
    pwd.fill(0);
  }
}

/** Igual que argon2idKey, pero cede el hilo cada pocos milisegundos para que la interfaz no se congele. */
export async function argon2idKeyAsync(password: string, salt: Uint8Array, params: Argon2Params, length = 32): Promise<Uint8Array> {
  const pwd = utf8Encode(password);
  try {
    return await argon2idAsync(pwd, salt, { m: params.m, t: params.t, p: params.p, dkLen: length, asyncTick: 40 });
  } finally {
    pwd.fill(0);
  }
}
