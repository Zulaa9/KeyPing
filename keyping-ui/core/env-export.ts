// «Copiar .env» (núcleo compartido). Reúne, de las entradas activas de una carpeta (y subcarpetas) o de
// un proyecto, el secreto principal de las que tienen nombre de variable y las credenciales con variable
// (`env`) o cuyo nombre ya es una variable válida (MAYÚSCULAS_CON_GUIONES_BAJOS, criterio de la 2.0).
// Con entorno, solo entra lo de ese entorno o lo que no tiene entorno (sirve para todos).
import type { VaultEntry } from './types';
import { isInFolder, normalizeFolderPath } from './folders';

const UPPER_ENV_RE = /^[A-Z_][A-Z0-9_]{0,127}$/;

export type EnvLine = { name: string; value: string; entryId: string; source: 'secret' | 'field'; fieldId?: string; environment?: string };

/** Ámbito del .env: una carpeta, o un proyecto (y opcionalmente un entorno). */
export type EnvScope = { folder?: string; project?: string; environment?: string };

function sameText(a: string | undefined, b: string | undefined): boolean {
  return (a || '').toLocaleLowerCase() === (b || '').toLocaleLowerCase();
}

export function normalizeEnvScope(scope: EnvScope | string | null | undefined): EnvScope {
  if (typeof scope === 'string') return { folder: normalizeFolderPath(scope) };
  const s = scope && typeof scope === 'object' ? scope : {};
  const out: EnvScope = {};
  if (typeof s.project === 'string' && s.project.trim()) out.project = s.project.trim().slice(0, 48);
  else out.folder = normalizeFolderPath(typeof s.folder === 'string' ? s.folder : '');
  if (typeof s.environment === 'string' && s.environment.trim()) out.environment = s.environment.trim().slice(0, 32).toLocaleLowerCase();
  return out;
}

function inScope(e: VaultEntry, scope: EnvScope): boolean {
  if (e.active === false) return false;
  if (scope.project) return (e.projects || []).some(p => sameText(p, scope.project));
  return isInFolder(normalizeFolderPath(e.folder), scope.folder || '');
}

function envMatches(itemEnv: string | undefined, wanted: string | undefined): boolean {
  return !wanted || !itemEnv || sameText(itemEnv, wanted);
}

export function collectEnvLines(entries: VaultEntry[], scopeInput: EnvScope | string): EnvLine[] {
  const scope = normalizeEnvScope(scopeInput);
  const lines: EnvLine[] = [];
  const sorted = entries
    .filter(e => inScope(e, scope))
    .sort((a, b) => (a.folder || '').localeCompare(b.folder || '') || (a.label || '').localeCompare(b.label || ''));
  for (const e of sorted) {
    if (e.envName && e.secret && envMatches(e.environment, scope.environment)) {
      lines.push({ name: e.envName, value: e.secret, entryId: e.id, source: 'secret', environment: e.environment });
    }
    for (const f of e.customFields || []) {
      if (!f.value || f.type === 'url') continue;
      const name = f.env || (UPPER_ENV_RE.test(f.name) ? f.name : '');
      if (!name) continue;
      const environment = f.environment || e.environment;
      if (!envMatches(environment, scope.environment)) continue;
      lines.push({ name, value: f.value, entryId: e.id, source: 'field', fieldId: f.id, environment });
    }
  }
  // Con un entorno elegido, lo propio de ese entorno gana a lo genérico si comparten variable.
  if (scope.environment) {
    lines.sort((a, b) => Number(!a.environment) - Number(!b.environment));
  }
  return lines;
}

/**
 * Valor para un .env que dotenv y `util.parseEnv` de Node leen sin alterarlo. Ninguno de los dos
 * deshace `\"` ni `\\` dentro de comillas dobles, así que no se escapa nada: se elige un tipo de
 * comillas que deje el valor literal. Devuelve null si ningún tipo sirve (no se puede exportar tal cual).
 *  - sin espacios ni caracteres especiales: tal cual;
 *  - comillas simples: literales, admiten saltos de línea reales;
 *  - comillas dobles: solo sin `"`, `\`, `$` ni comilla invertida (dotenv convierte `\n` en salto de línea).
 * Nunca se usan comillas invertidas, y entre comillas dobles no se admite `$` ni comilla invertida: quien
 * cargue el archivo con una shell (`source .env`) ejecutaría lo que hubiera dentro. Un valor que solo
 * cabría así se omite. Tampoco se admite el carácter nulo, y un retorno de carro se pierde en cualquier
 * caso (dotenv normaliza los finales de línea).
 * Varias líneas: se escriben en una sola, entre comillas dobles y con `\n` (dotenv y Node lo convierten en salto
 * de línea), para que un lector que procese el archivo línea a línea (docker --env-file, systemd) no tome las
 * líneas siguientes por variables nuevas. Si el valor no cabe entre comillas dobles se usan las simples con
 * saltos reales, salvo que alguna línea siguiente parezca una asignación (`NOMBRE=...`): ese valor se omite.
 */
export function envQuote(value: string): string | null {
  if (value.includes('\r') || value.includes('\0')) return null;
  if (/^[A-Za-z0-9_\-.:/@+=,]*$/.test(value)) return value;
  // dotenv toma `\'` como comilla escapada: con una barra final el valor se saldría de las comillas.
  const endsWithBackslash = value.endsWith('\\');
  if (value.includes('\n')) {
    if (!/["\\$`]/.test(value)) return `"${value.replace(/\n/g, '\\n')}"`;
    if (endsWithBackslash || value.includes("'")) return null;
    const looksLikeAssignment = (line: string) => /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_.-]*\s*[=:]/.test(line);
    if (value.split('\n').slice(1).some(looksLikeAssignment)) return null;
    return `'${value}'`;
  }
  if (!endsWithBackslash && !value.includes("'")) return `'${value}'`;
  if (!/["\\$`]/.test(value)) return `"${value}"`;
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
