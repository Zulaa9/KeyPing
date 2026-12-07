// Utilidades de bytes sin dependencias de Node ni del DOM (núcleo compartido).
// Base64 estándar con relleno, como Buffer#toString('base64') en el escritorio.

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function utf8Encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function utf8Decode(bytes: Uint8Array): string {
  // Igual que Buffer#toString('utf8'): secuencias inválidas -> U+FFFD (no lanza).
  return new TextDecoder('utf-8').decode(bytes);
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? B64[n & 63] : '=';
  }
  return out;
}

/**
 * Decodifica base64 con la misma tolerancia que Buffer.from(s, 'base64') del escritorio:
 * ignora caracteres fuera del alfabeto (espacios, saltos de línea), acepta base64url y
 * se detiene en el primer '='.
 */
export function fromBase64(text: string): Uint8Array {
  // Arrays tipados de tamaño conocido: un archivo de 25 MB no debe convertirse en decenas de millones de
  // números sueltos (agotaba la memoria del WebView en el móvil).
  const clean = new Uint8Array(text.length);
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 61) break; // '='
    const v = code < 128 ? B64_CODES[code] : 255;
    if (v !== 255) clean[n++] = v;
  }
  const full = Math.floor(n / 4);
  const rem = n % 4;
  const out = new Uint8Array(full * 3 + (rem === 2 ? 1 : rem === 3 ? 2 : 0));
  let o = 0;
  let i = 0;
  for (; i + 3 < n; i += 4) {
    const w = (clean[i] << 18) | (clean[i + 1] << 12) | (clean[i + 2] << 6) | clean[i + 3];
    out[o++] = (w >> 16) & 255;
    out[o++] = (w >> 8) & 255;
    out[o++] = w & 255;
  }
  if (rem >= 2) {
    const w = (clean[i] << 18) | (clean[i + 1] << 12) | ((rem === 3 ? clean[i + 2] : 0) << 6);
    out[o++] = (w >> 16) & 255;
    if (rem === 3) out[o++] = (w >> 8) & 255;
  }
  return out;
}

// Código de carácter -> valor de 6 bits (255 = fuera del alfabeto). Admite también base64url.
const B64_CODES: Uint8Array = (() => {
  const t = new Uint8Array(128).fill(255);
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i;
  t['-'.charCodeAt(0)] = 62;
  t['_'.charCodeAt(0)] = 63;
  return t;
})();

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

export function fromHex(hex: string): Uint8Array {
  // Como Buffer.from(hex, 'hex'): se detiene en el primer par no hexadecimal.
  const out: number[] = [];
  for (let i = 0; i + 1 < hex.length; i += 2) {
    const v = Number.parseInt(hex.slice(i, i + 2), 16);
    if (!/^[0-9a-fA-F]{2}$/.test(hex.slice(i, i + 2)) || Number.isNaN(v)) break;
    out.push(v);
  }
  return Uint8Array.from(out);
}

export function wipe(bytes: Uint8Array | null | undefined): void {
  bytes?.fill(0);
}
