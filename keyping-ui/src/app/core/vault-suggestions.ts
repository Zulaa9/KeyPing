import type { PasswordMeta } from './electron.service';
import { allFolders } from '../../../core/folders';

export type VaultSuggestions = { folders: string[]; tags: string[]; usernames: string[]; emails: string[]; fieldNames: string[]; projects?: string[]; environments?: string[] };

function uniqueSorted(values: (string | undefined)[]): string[] {
  const map = new Map<string, string>();
  for (const v of values) {
    const t = (v || '').trim();
    if (t && !map.has(t.toLocaleLowerCase())) map.set(t.toLocaleLowerCase(), t);
  }
  return [...map.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

/** Valores ya usados en la bóveda, para los combobox (elegir de los existentes o crear). */
export function collectSuggestions(entries: PasswordMeta[], explicitFolders: string[] = []): VaultSuggestions {
  return {
    folders: allFolders({ entries, folders: explicitFolders }),
    tags: uniqueSorted(entries.flatMap(e => e.tags || [])),
    usernames: uniqueSorted(entries.map(e => e.username)),
    emails: uniqueSorted(entries.map(e => e.email)),
    fieldNames: uniqueSorted(entries.flatMap(e => (e.customFields || []).map(f => f.name))),
    projects: uniqueSorted(entries.flatMap(e => e.projects || [])),
    environments: uniqueSorted(entries.flatMap(e => [e.environment, ...(e.customFields || []).map(f => f.environment)]))
  };
}
