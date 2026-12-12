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

// ---- Memoria según el equipo ----
// 64 MiB es el suelo. Un equipo rápido puede permitirse más memoria por el mismo tiempo de espera, y cada MiB
// extra encarece cada intento de quien ataque el archivo. La app mide una vez (unos 8 MiB, décimas de segundo)
// y elige la mayor memoria, en pasos de 32 MiB, que quepa en ARGON2_BUDGET_MS. Nunca baja del valor por
// defecto ni pasa de ARGON2_MAX. Solo afecta a la bóveda de este equipo: las exportaciones usan el valor fijo.
export const ARGON2_BUDGET_MS = 1000;
const PROBE_KIB = 8192;

/** Parámetros para una bóveda nueva dado lo que tarda este equipo por MiB (con 2 pasadas). */
export function argon2ParamsFor(msPerMiB: number, budgetMs = ARGON2_BUDGET_MS): Argon2Params {
  const step = 32 * 1024;
  const fit = Number.isFinite(msPerMiB) && msPerMiB > 0 ? Math.floor((budgetMs / msPerMiB) * 1024 / step) * step : 0;
  return { m: Math.min(ARGON2_MAX.m, Math.max(ARGON2_DEFAULT.m, fit)), t: ARGON2_DEFAULT.t, p: ARGON2_DEFAULT.p };
}

let calibrate = false;
let chosen: Argon2Params | null = null;

/** Lo activan las apps al arrancar; en pruebas y herramientas queda apagado (parámetros por defecto). */
export function enableArgon2Calibration(on = true): void {
  calibrate = on;
  chosen = null;
}

/** Parámetros con los que se crea (o se vuelve a cifrar) la bóveda en este equipo. */
export function newVaultArgon2(now: () => number = () => Date.now()): Argon2Params {
  if (!calibrate) return { ...ARGON2_DEFAULT };
  if (!chosen) {
    try {
      const salt = new Uint8Array(16);
      const pwd = new Uint8Array(8);
      let best = Infinity;
      // Dos medidas y se toma la mejor: la primera incluye el calentamiento del motor de JavaScript.
      for (let i = 0; i < 2; i++) {
        const t0 = now();
        argon2id(pwd, salt, { m: PROBE_KIB, t: ARGON2_DEFAULT.t, p: 1, dkLen: 32 });
        best = Math.min(best, now() - t0);
      }
      chosen = argon2ParamsFor(Math.max(best, 1) / (PROBE_KIB / 1024));
    } catch {
      chosen = { ...ARGON2_DEFAULT };
    }
  }
  return { ...chosen };
}

/**
 * ¿Es un kp-auth.json bien formado cuya derivación esta versión no conoce (lo escribió un KeyPing más nuevo)?
 * Sirve para decir «actualiza KeyPing» en lugar de «contraseña incorrecta». Un Argon2id con parámetros por
 * debajo del mínimo no cuenta: eso es un archivo manipulado, no una versión más nueva.
 */
export function isNewerAuthFile(parsed: unknown): boolean {
  if (!parsed || typeof parsed !== 'object') return false;
  const r = parsed as Record<string, unknown>;
  if (typeof r['salt'] !== 'string' || typeof r['check'] !== 'string') return false;
  if (typeof r['kdf'] !== 'string') return false;
  if (r['kdf'] !== KDF_ARGON2ID) return true;
  const a = r['argon2'] as Record<string, unknown> | undefined;
  if (!a || typeof a !== 'object' || parseArgon2Params(a)) return false;
  const above = (k: 'm' | 't' | 'p'): boolean => typeof a[k] === 'number' && (a[k] as number) > ARGON2_MAX[k];
  return above('m') || above('t') || above('p');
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
  // El cálculo ocupa el hilo (los «ticks» de la librería son microtareas y no dejan pintar). Se cede antes un
  // momento real para que la interfaz llegue a mostrar «Comprobando…» antes de quedarse esperando.
  await new Promise<void>(resolve => setTimeout(resolve, 32));
  const pwd = utf8Encode(password);
  try {
    return await argon2idAsync(pwd, salt, { m: params.m, t: params.t, p: params.p, dkLen: length, asyncTick: 40 });
  } finally {
    pwd.fill(0);
  }
}
