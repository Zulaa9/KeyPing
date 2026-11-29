// Lógica pura de la vista de la bóveda (árbol de carpetas, filtros, orden, búsqueda y caducidad).
// Sin Angular, para probarla aparte y mantener el componente centrado en la interfaz.
import type { EntryKind, PasswordMeta } from '../../core/electron.service';
import { folderLineage, isInFolder, normalizeFolderPath } from '../../../../core/folders';

export type VaultView =
  | { type: 'all' }
  | { type: 'pinned' }
  | { type: 'recent' }
  | { type: 'expiring' }
  | { type: 'unfiled' }
  | { type: 'folder'; path: string }
  | { type: 'tag'; tag: string };

export type SortMode = 'name' | 'updated' | 'created' | 'expires';
export type KindFilter = 'all' | EntryKind;

export type TreeNode = { path: string; name: string; depth: number; count: number; hasChildren: boolean };

export const EXPIRING_DAYS = 30;
const DAY = 86_400_000;

export function kindOf(e: PasswordMeta): EntryKind {
  return e.kind || 'password';
}

/** Días hasta la caducidad (negativo si ya caducó) o null si no tiene. Cuenta días de calendario. */
export function daysLeft(e: PasswordMeta, now = Date.now()): number | null {
  if (!e.expiresAt) return null;
  const today = new Date(now);
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  return Math.round((e.expiresAt - start) / DAY);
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
  }
}

export function compareEntries(a: PasswordMeta, b: PasswordMeta, sort: SortMode, view: VaultView, recentIds: string[]): number {
  // Fijados siempre arriba (salvo en la vista de recientes, que respeta el orden de uso).
  if (view.type === 'recent') return recentIds.indexOf(a.id) - recentIds.indexOf(b.id);
  if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
  if (view.type === 'expiring' || sort === 'expires') {
    const ea = a.expiresAt ?? Number.MAX_SAFE_INTEGER;
    const eb = b.expiresAt ?? Number.MAX_SAFE_INTEGER;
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
