// Carpetas anidadas (núcleo compartido escritorio/móvil).
//
// Una carpeta es una ruta de nombres separados por «/» («Empresa/Tienda/Facturación»). Cada entrada guarda
// la ruta completa en `folder`, como hasta la 1.3 (que solo tenía un nivel), así que las bóvedas
// antiguas no necesitan conversión: «Juegos» sigue siendo «Juegos». Las carpetas vacías se guardan
// aparte en `VaultData.folders`, porque una carpeta sin entradas no aparece en ninguna entrada.
//
// No hay límite de profundidad; solo de longitud total de la ruta.
import type { VaultData, VaultEntry } from './types';

export const FOLDER_SEPARATOR = '/';
export const MAX_FOLDER_PATH_LENGTH = 1024;
export const MAX_FOLDER_SEGMENT_LENGTH = 128;
export const MAX_EXPLICIT_FOLDERS = 5000;

/**
 * Normaliza una ruta: separa por «/», quita espacios de cada nivel y niveles vacíos.
 * Devuelve '' para «sin carpeta». Los nombres heredados que llevaban «/» pasan a ser subcarpetas.
 */
export function normalizeFolderPath(value: unknown): string {
  if (typeof value !== 'string') return '';
  const parts = value
    .split(FOLDER_SEPARATOR)
    .map(p => p.replace(/\s+/g, ' ').trim().slice(0, MAX_FOLDER_SEGMENT_LENGTH))
    .filter(Boolean);
  let out = parts.join(FOLDER_SEPARATOR);
  if (out.length > MAX_FOLDER_PATH_LENGTH) {
    // Recorta por niveles completos para no dejar un nombre a medias.
    const kept: string[] = [];
    for (const p of parts) {
      const next = kept.length ? `${kept.join(FOLDER_SEPARATOR)}${FOLDER_SEPARATOR}${p}` : p;
      if (next.length > MAX_FOLDER_PATH_LENGTH) break;
      kept.push(p);
    }
    out = kept.join(FOLDER_SEPARATOR);
  }
  return out;
}

export function folderSegments(path: string): string[] {
  return path ? path.split(FOLDER_SEPARATOR) : [];
}

export function folderName(path: string): string {
  const s = folderSegments(path);
  return s.length ? s[s.length - 1] : '';
}

export function parentFolder(path: string): string {
  const s = folderSegments(path);
  return s.slice(0, -1).join(FOLDER_SEPARATOR);
}

export function joinFolder(parent: string, name: string): string {
  return normalizeFolderPath(parent ? `${parent}${FOLDER_SEPARATOR}${name}` : name);
}

/** `path` es `ancestor` o está dentro de él. Con `ancestor` vacío, todo está dentro. */
export function isInFolder(path: string, ancestor: string): boolean {
  if (!ancestor) return true;
  return path === ancestor || path.startsWith(ancestor + FOLDER_SEPARATOR);
}

/** Todas las rutas antecesoras de `path`, incluida ella misma: «a/b/c» → [«a», «a/b», «a/b/c»]. */
export function folderLineage(path: string): string[] {
  const s = folderSegments(path);
  const out: string[] = [];
  for (let i = 1; i <= s.length; i++) out.push(s.slice(0, i).join(FOLDER_SEPARATOR));
  return out;
}

/** Cambia el prefijo `from` por `to` en `path` (que debe estar dentro de `from`). */
export function rebaseFolder(path: string, from: string, to: string): string {
  if (!isInFolder(path, from) || !from) return path;
  const rest = path.slice(from.length);
  return normalizeFolderPath(to + rest);
}

/** Normaliza la lista de carpetas explícitas: sin duplicados, sin vacías, ordenada. */
export function sanitizeFolderList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const set = new Set<string>();
  for (const v of value) {
    const p = normalizeFolderPath(v);
    if (p) set.add(p);
    if (set.size >= MAX_EXPLICIT_FOLDERS) break;
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

/**
 * Todas las carpetas de la bóveda: las explícitas, las de las entradas activas y todos sus antecesores
 * (si solo existe «Empresa/Tienda», también aparece «Empresa»).
 */
export function allFolders(vault: { entries: { folder?: string; active?: boolean }[]; folders?: string[] }): string[] {
  const set = new Set<string>();
  const add = (p: string) => { for (const a of folderLineage(p)) set.add(a); };
  for (const f of vault.folders || []) add(normalizeFolderPath(f));
  for (const e of vault.entries) {
    if (e.active === false) continue;
    add(normalizeFolderPath(e.folder));
  }
  return [...set].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

export type FolderMoveResult = { entries: number; folders: number };

/**
 * Mueve o renombra una carpeta con todo su contenido (subcarpetas y entradas, también las versiones
 * antiguas del historial, para que una restauración vuelva a la carpeta correcta).
 * Si el destino ya existe, los contenidos se fusionan.
 */
export function moveFolderInVault(vault: VaultData, fromInput: string, toInput: string): FolderMoveResult {
  const from = normalizeFolderPath(fromInput);
  const to = normalizeFolderPath(toInput);
  if (!from) throw new Error('folder-invalid');
  if (from === to) return { entries: 0, folders: 0 };
  if (to && isInFolder(to, from)) throw new Error('folder-into-itself');

  let entries = 0;
  for (const e of vault.entries) {
    const cur = normalizeFolderPath(e.folder);
    if (cur && isInFolder(cur, from)) {
      const next = rebaseFolder(cur, from, to);
      setEntryFolder(e, next);
      entries++;
    }
  }

  let folders = 0;
  const explicit = new Set(sanitizeFolderList(vault.folders));
  const next = new Set<string>();
  for (const f of explicit) {
    if (isInFolder(f, from)) {
      const moved = rebaseFolder(f, from, to);
      if (moved) next.add(moved);
      folders++;
    } else {
      next.add(f);
    }
  }
  // La carpeta movida sigue existiendo aunque esté vacía.
  if (to) next.add(to);
  vault.folders = sanitizeFolderList([...next]);
  return { entries, folders };
}

/**
 * Elimina una carpeta sin borrar nada de dentro: sus entradas y subcarpetas suben un nivel
 * (a la carpeta padre, o a «sin carpeta» si estaba en la raíz).
 */
export function deleteFolderInVault(vault: VaultData, pathInput: string): FolderMoveResult {
  const path = normalizeFolderPath(pathInput);
  if (!path) throw new Error('folder-invalid');
  const parent = parentFolder(path);

  let entries = 0;
  for (const e of vault.entries) {
    const cur = normalizeFolderPath(e.folder);
    if (cur && isInFolder(cur, path)) {
      setEntryFolder(e, rebaseFolder(cur, path, parent));
      entries++;
    }
  }
  let folders = 0;
  const next = new Set<string>();
  for (const f of sanitizeFolderList(vault.folders)) {
    if (f === path) { folders++; continue; }
    if (isInFolder(f, path)) {
      const moved = rebaseFolder(f, path, parent);
      if (moved) next.add(moved);
      folders++;
    } else {
      next.add(f);
    }
  }
  vault.folders = sanitizeFolderList([...next]);
  return { entries, folders };
}

export function createFolderInVault(vault: VaultData, pathInput: string): string {
  const path = normalizeFolderPath(pathInput);
  if (!path) throw new Error('folder-invalid');
  const list = sanitizeFolderList(vault.folders);
  if (!list.includes(path)) {
    if (list.length >= MAX_EXPLICIT_FOLDERS) throw new Error('folder-limit');
    list.push(path);
  }
  vault.folders = sanitizeFolderList(list);
  return path;
}

function setEntryFolder(e: VaultEntry, path: string): void {
  if (path) e.folder = path;
  else delete e.folder;
}
