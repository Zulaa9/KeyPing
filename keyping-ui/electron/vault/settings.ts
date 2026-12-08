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
  /**
   * Sello de `mcpEnabled` hecho con la clave de la sesión (ver sessionMac en crypto.ts). Este archivo va en
   * claro: sin el sello, otro programa del equipo podría encender la conexión editándolo.
   */
  mcpMac?: string;
  /** Permitir capturas de pantalla de la ventana (por defecto, bloqueadas en la app instalada). */
  allowScreenCapture?: boolean;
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
      mcpEnabled: parsed.mcpEnabled === true,
      mcpMac: typeof parsed.mcpMac === 'string' && parsed.mcpMac.length <= 128 ? parsed.mcpMac : '',
      allowScreenCapture: parsed.allowScreenCapture === true
    };
  } catch {
    return { maxHistoryPerEntry: DEFAULT_MAX_HISTORY, mcpEnabled: false, mcpMac: '', allowScreenCapture: false };
  }
}

export async function saveSettings(partial: StoredSettings): Promise<Required<StoredSettings>> {
  // Guarda ajustes normalizados y devuelve el estado final persistido.
  const current = await loadSettings();
  const next: Required<StoredSettings> = {
    maxHistoryPerEntry: clampHistory(partial.maxHistoryPerEntry ?? current.maxHistoryPerEntry),
    mcpEnabled: typeof partial.mcpEnabled === 'boolean' ? partial.mcpEnabled : current.mcpEnabled,
    mcpMac: typeof partial.mcpMac === 'string' ? partial.mcpMac : current.mcpMac,
    allowScreenCapture: typeof partial.allowScreenCapture === 'boolean' ? partial.allowScreenCapture : current.allowScreenCapture
  };
  await atomicWriteFile(settingsPath(), JSON.stringify(next));
  return next;
}
