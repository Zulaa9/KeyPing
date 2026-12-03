import { promises as fs } from 'fs';
import { dataFile } from './paths';
import { atomicWriteFile } from './fsutil';

// Ajustes persistidos del módulo vault (p. ej. límite de historial por entrada).
const SETTINGS_FILE = 'keyping-settings.json';
export const DEFAULT_MAX_HISTORY = 20;

type StoredSettings = {
  maxHistoryPerEntry?: number;
  /** Conexión con Claude (MCP de estructura). Apagada por defecto. */
  mcpEnabled?: boolean;
};

function settingsPath(): string {
  return dataFile(SETTINGS_FILE);
}

function clampHistory(value: number): number {
  const v = Number.isFinite(value) ? Math.round(value) : DEFAULT_MAX_HISTORY;
  return Math.min(200, Math.max(1, v));
}

export async function loadSettings(): Promise<Required<StoredSettings>> {
  // Lee ajustes con valor por defecto seguro si no existen o están corruptos.
  const file = settingsPath();
  try {
    const raw = await fs.readFile(file, 'utf8');
    const parsed = JSON.parse(raw) as StoredSettings;
    return {
      maxHistoryPerEntry: clampHistory(parsed.maxHistoryPerEntry ?? DEFAULT_MAX_HISTORY),
      mcpEnabled: parsed.mcpEnabled === true
    };
  } catch {
    return { maxHistoryPerEntry: DEFAULT_MAX_HISTORY, mcpEnabled: false };
  }
}

export async function saveSettings(partial: StoredSettings): Promise<Required<StoredSettings>> {
  // Guarda ajustes normalizados y devuelve el estado final persistido.
  const current = await loadSettings();
  const next: Required<StoredSettings> = {
    maxHistoryPerEntry: clampHistory(partial.maxHistoryPerEntry ?? current.maxHistoryPerEntry),
    mcpEnabled: typeof partial.mcpEnabled === 'boolean' ? partial.mcpEnabled : current.mcpEnabled
  };
  await atomicWriteFile(settingsPath(), JSON.stringify(next));
  return next;
}
