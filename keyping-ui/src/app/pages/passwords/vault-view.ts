// Lógica pura de la vista de la bóveda (árbol de carpetas, filtros, orden, búsqueda y caducidad).
// Sin Angular, para probarla aparte y mantener el componente centrado en la interfaz.
import type { EntryKind, PasswordMeta } from '../../core/electron.service';
import { effectiveExpiry } from '../../../../core/expiry';
import { folderLineage, isInFolder, normalizeFolderPath } from '../../../../core/folders';

export type VaultView =
  | { type: 'all' }
  | { type: 'pinned' }
  | { type: 'recent' }
  | { type: 'expiring' }
  | { type: 'unfiled' }
  | { type: 'folder'; path: string }
  | { type: 'tag'; tag: string }
  | { type: 'project'; project: string; environment?: string };

export type SortMode = 'name' | 'updated' | 'created' | 'expires';
export type KindFilter = 'all' | EntryKind;

export type TreeNode = { path: string; name: string; depth: number; count: number; hasChildren: boolean };
/** 2.1: proyecto con sus entornos (de las credenciales de sus fichas) y cuántas fichas tiene. */
export type ProjectNode = { name: string; count: number; environments: { name: string; count: number }[] };

export const EXPIRING_DAYS = 30;
const DAY = 86_400_000;

export function kindOf(e: PasswordMeta): EntryKind {
  return e.kind || 'password';
}

/** Días hasta la caducidad (negativo si ya caducó) o null si no tiene. Cuenta días de calendario. */
export function daysLeft(e: PasswordMeta, now = Date.now()): number | null {
  return daysUntil(effectiveExpiry(e), now);
}

/** Días hasta una fecha de caducidad (negativo si ya pasó) o null si no hay. */
export function daysUntil(expiresAt: number | undefined, now = Date.now()): number | null {
  if (!expiresAt) return null;
  const today = new Date(now);
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  return Math.round((expiresAt - start) / DAY);
}

export function stateFor(days: number | null): 'expired' | 'expiring' | null {
  if (days === null) return null;
  if (days < 0) return 'expired';
  if (days <= EXPIRING_DAYS) return 'expiring';
  return null;
}

export function expiryState(e: PasswordMeta, now = Date.now()): 'expired' | 'expiring' | null {
  const d = daysLeft(e, now);
  if (d === null) return null;
  if (d < 0) return 'expired';
  if (d <= EXPIRING_DAYS) return 'expiring';
  return null;
}

/** Árbol de carpetas visible (aplanado) con el número de entradas de cada rama. */
export function buildTree(folders: string[], entries: PasswordMeta[], expanded: Set<string>): TreeNode[] {
  const all = new Set<string>();
  for (const f of folders) for (const a of folderLineage(normalizeFolderPath(f))) all.add(a);
  const counts = new Map<string, number>();
  for (const e of entries) {
    for (const a of folderLineage(normalizeFolderPath(e.folder))) {
      all.add(a);
      counts.set(a, (counts.get(a) || 0) + 1);
    }
  }
  const sorted = [...all].sort((a, b) => compareFolderPaths(a, b));
  const hasChildren = new Set<string>();
  for (const p of sorted) {
    const i = p.lastIndexOf('/');
    if (i > 0) hasChildren.add(p.slice(0, i));
  }
  const out: TreeNode[] = [];
  for (const p of sorted) {
    const segs = p.split('/');
    // Visible si todos sus antecesores están desplegados.
    let visible = true;
    for (let i = 1; i < segs.length; i++) {
      if (!expanded.has(segs.slice(0, i).join('/'))) { visible = false; break; }
    }
    if (!visible) continue;
    out.push({ path: p, name: segs[segs.length - 1], depth: segs.length - 1, count: counts.get(p) || 0, hasChildren: hasChildren.has(p) });
  }
  return out;
}

/** Orden por niveles: «A», «A/B», «A/C», «B» (no alfabético plano, que pondría «A b» antes de «A/B»). */
export function compareFolderPaths(a: string, b: string): number {
  const sa = a.split('/');
  const sb = b.split('/');
  for (let i = 0; i < Math.min(sa.length, sb.length); i++) {
    const c = sa[i].localeCompare(sb[i], undefined, { sensitivity: 'base', numeric: true });
    if (c !== 0) return c;
  }
  return sa.length - sb.length;
}

export function inView(e: PasswordMeta, view: VaultView, opts: { includeSubfolders: boolean; recentIds: string[]; now?: number }): boolean {
  switch (view.type) {
    case 'all': return true;
    case 'pinned': return !!e.pinned;
    case 'recent': return opts.recentIds.includes(e.id);
    case 'expiring': return expiryState(e, opts.now) !== null;
    case 'unfiled': return !normalizeFolderPath(e.folder);
    case 'tag': return (e.tags || []).some(t => t.toLocaleLowerCase() === view.tag.toLocaleLowerCase());
    case 'folder': {
      const f = normalizeFolderPath(e.folder);
      return opts.includeSubfolders ? isInFolder(f, view.path) && !!f : f === view.path;
    }
    case 'project': {
      if (!hasProject(e, view.project)) return false;
      return !view.environment || entryEnvironments(e).some(x => sameCI(x, view.environment!));
    }
  }
}

function sameCI(a: string, b: string): boolean {
  return a.toLocaleLowerCase() === b.toLocaleLowerCase();
}

export function hasProject(e: PasswordMeta, project: string): boolean {
  return (e.projects || []).some(p => sameCI(p, project));
}

/** Entornos con algo en la entrada (secreto principal o credenciales). */
export function entryEnvironments(e: PasswordMeta): string[] {
  const out = new Set<string>();
  if (e.environment) out.add(e.environment.toLocaleLowerCase());
  for (const f of e.customFields || []) if (f.environment) out.add(f.environment.toLocaleLowerCase());
  return [...out];
}

/** Proyectos de la bóveda con sus entornos, en orden alfabético. */
export function buildProjects(entries: PasswordMeta[]): ProjectNode[] {
  const map = new Map<string, { name: string; count: number; envs: Map<string, number> }>();
  for (const e of entries) {
    for (const p of e.projects || []) {
      const key = p.toLocaleLowerCase();
      let node = map.get(key);
      if (!node) map.set(key, (node = { name: p, count: 0, envs: new Map() }));
      node.count++;
      for (const env of entryEnvironments(e)) node.envs.set(env, (node.envs.get(env) || 0) + 1);
    }
  }
  return [...map.values()]
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    .map(n => ({
      name: n.name,
      count: n.count,
      environments: [...n.envs.entries()].sort((a, b) => envOrder(a[0]) - envOrder(b[0]) || a[0].localeCompare(b[0])).map(([name, count]) => ({ name, count }))
    }));
}

function envOrder(env: string): number {
  const i = ['producción', 'produccion', 'production', 'prod', 'pruebas', 'staging', 'test', 'desarrollo', 'development', 'dev'].indexOf(env);
  return i < 0 ? 99 : i;
}

/** Credenciales (campos con valor u ocultos) de una entrada, para la ficha y la búsqueda. */
export type CredentialHit = { entry: PasswordMeta; fieldId: string; name: string; env?: string; environment?: string; role?: string; hidden: boolean };

/**
 * Búsqueda por credencial (2.1): «meta token» encuentra el campo «Token permanente» de la ficha «Meta».
 * Cada palabra debe aparecer en el nombre de la ficha, de la credencial, su variable, entorno, rol o nota.
 */
export function searchCredentials(entries: PasswordMeta[], term: string, max = 30): CredentialHit[] {
  const words = normalizeSearch(term).split(' ').filter(Boolean);
  if (!words.length) return [];
  const out: CredentialHit[] = [];
  for (const e of entries) {
    for (const f of e.customFields || []) {
      if (f.type === 'url') continue;
      const own = normalizeSearch([f.name, f.env, f.environment, f.role, f.note].filter(Boolean).join(' '));
      const hay = `${normalizeSearch(e.label || '')} ${own} ${normalizeSearch((e.projects || []).join(' '))}`;
      // Al menos una palabra tiene que estar en la propia credencial (si no, saldrían todas las de la ficha).
      if (!words.every(w => hay.includes(w)) || !words.some(w => own.includes(w))) continue;
      out.push({ entry: e, fieldId: f.id, name: f.name, env: f.env, environment: f.environment, role: f.role, hidden: f.type === 'hidden' });
      if (out.length >= max) return out;
    }
  }
  return out;
}

export function compareEntries(a: PasswordMeta, b: PasswordMeta, sort: SortMode, view: VaultView, recentIds: string[]): number {
  // Fijados siempre arriba (salvo en la vista de recientes, que respeta el orden de uso).
  if (view.type === 'recent') return recentIds.indexOf(a.id) - recentIds.indexOf(b.id);
  if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
  if (view.type === 'expiring' || sort === 'expires') {
    const ea = effectiveExpiry(a) ?? Number.MAX_SAFE_INTEGER;
    const eb = effectiveExpiry(b) ?? Number.MAX_SAFE_INTEGER;
    if (ea !== eb) return ea - eb;
  }
  if (sort === 'updated') return (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt);
  if (sort === 'created') return b.createdAt - a.createdAt;
  return (a.label || '').localeCompare(b.label || '', undefined, { sensitivity: 'base', numeric: true });
}

/** Minúsculas, sin tildes y sin espacios repetidos: «Contraseña» encuentra «contrasena». */
export function normalizeSearch(value: string): string {
  return (value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Recientes: ids usados (copiar, mostrar, abrir), el último primero. Solo en este equipo. */
export const RECENT_KEY = 'keyping.recent.v1';
export const RECENT_MAX = 25;

export function loadRecent(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((x: unknown) => typeof x === 'string').slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function pushRecent(list: string[], id: string): string[] {
  const next = [id, ...list.filter(x => x !== id)].slice(0, RECENT_MAX);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // sin almacenamiento local: los recientes duran la sesión
  }
  return next;
}
