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

/** Valor seguro para un .env: sin comillas si es simple; si no, entre comillas dobles escapadas. */
export function envQuote(value: string): string {
  if (/^[A-Za-z0-9_\-.:/@+=,]*$/.test(value)) return value;
  return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r') + '"';
}

/** Texto del .env. Si un nombre se repite, gana el primero y los demás van comentados como aviso. */
export function formatEnv(lines: EnvLine[], header?: string): { text: string; count: number; duplicates: string[] } {
  const seen = new Set<string>();
  const duplicates: string[] = [];
  const out: string[] = [];
  if (header) out.push(`# ${header.replace(/[\r\n]+/g, ' ')}`);
  for (const l of lines) {
    if (seen.has(l.name)) {
      duplicates.push(l.name);
      out.push(`# ${l.name} repetida: se ha omitido otra entrada con el mismo nombre`);
      continue;
    }
    seen.add(l.name);
    out.push(`${l.name}=${envQuote(l.value)}`);
  }
  return { text: out.join('\n') + '\n', count: seen.size, duplicates };
}
