// «Copiar carpeta como .env» (núcleo compartido). Reúne, de las entradas activas de una carpeta y sus
// subcarpetas, el secreto principal de las que tienen nombre de variable y los campos personalizados
// cuyo nombre ya es una variable válida (MAYÚSCULAS_CON_GUIONES_BAJOS).
import type { VaultEntry } from './types';
import { isInFolder, normalizeFolderPath } from './folders';

const UPPER_ENV_RE = /^[A-Z_][A-Z0-9_]{0,127}$/;

export type EnvLine = { name: string; value: string; entryId: string; source: 'secret' | 'field' };

export function collectEnvLines(entries: VaultEntry[], folderInput: string): EnvLine[] {
  const folder = normalizeFolderPath(folderInput);
  const lines: EnvLine[] = [];
  const sorted = entries
    .filter(e => e.active !== false && isInFolder(normalizeFolderPath(e.folder), folder))
    .sort((a, b) => (a.folder || '').localeCompare(b.folder || '') || (a.label || '').localeCompare(b.label || ''));
  for (const e of sorted) {
    if (e.envName && e.secret) lines.push({ name: e.envName, value: e.secret, entryId: e.id, source: 'secret' });
    for (const f of e.customFields || []) {
      if (f.value && UPPER_ENV_RE.test(f.name) && f.type !== 'url') {
        lines.push({ name: f.name, value: f.value, entryId: e.id, source: 'field' });
      }
    }
  }
  return lines;
}

/**
 * Valor para un .env que dotenv y `util.parseEnv` de Node leen sin alterarlo. Ninguno de los dos
 * deshace `\"` ni `\\` dentro de comillas dobles, así que no se escapa nada: se elige un tipo de
 * comillas que deje el valor literal. Devuelve null si ningún tipo sirve (no se puede exportar tal cual).
 *  - sin espacios ni caracteres especiales: tal cual;
 *  - comillas simples o invertidas: literales, admiten saltos de línea reales;
 *  - comillas dobles: solo sin `"` ni `\` (dotenv convierte `\n` en salto de línea).
 * Un retorno de carro se pierde en cualquier caso (dotenv normaliza los finales de línea).
 */
export function envQuote(value: string): string | null {
  if (value.includes('\r')) return null;
  if (/^[A-Za-z0-9_\-.:/@+=,]*$/.test(value)) return value;
  // dotenv toma `\'` o `\`` como comilla escapada: con una barra final el valor se saldría de las comillas.
  const endsWithBackslash = value.endsWith('\\');
  if (!endsWithBackslash && !value.includes("'")) return `'${value}'`;
  if (!endsWithBackslash && !value.includes('`')) return '`' + value + '`';
  if (!value.includes('"') && !value.includes('\\')) return `"${value}"`;
  return null;
}

export type EnvBlock = { text: string; count: number; names: string[]; duplicates: string[]; skipped: string[] };

/**
 * Texto del .env. Si un nombre se repite, gana el primero y los demás van comentados como aviso. Los
 * valores que no se pueden escribir sin alterarlos se omiten con un comentario (nunca su contenido).
 */
export function formatEnv(lines: EnvLine[], header?: string): EnvBlock {
  const seen = new Set<string>();
  const names: string[] = [];
  const duplicates: string[] = [];
  const skipped: string[] = [];
  const out: string[] = [];
  if (header) out.push(`# ${header.replace(/[\r\n]+/g, ' ')}`);
  for (const l of lines) {
    if (seen.has(l.name)) {
      duplicates.push(l.name);
      out.push(`# ${l.name} repetida: se ha omitido otra entrada con el mismo nombre`);
      continue;
    }
    seen.add(l.name);
    const quoted = envQuote(l.value);
    if (quoted === null) {
      skipped.push(l.name);
      out.push(`# ${l.name} omitida: su valor no se puede escribir en un .env sin alterarlo`);
      continue;
    }
    names.push(l.name);
    out.push(`${l.name}=${quoted}`);
  }
  return { text: out.join('\n') + '\n', count: names.length, names, duplicates, skipped };
}
