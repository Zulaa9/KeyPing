// Plataforma móvil con Capacitor. Los datos viven en el almacenamiento interno privado de la app
// (Context.getFilesDir()/keyping) a través del plugin nativo KeypingNative; no hay red.
import { Capacitor, registerPlugin } from '@capacitor/core';
import { installMobileBridge, notifyPaused } from './mobile-bridge';

type KeypingNativePlugin = {
  readFile(o: { name: string }): Promise<{ data: string | null }>;
  writeFile(o: { name: string; data: string }): Promise<void>;
  deleteFile(o: { name: string }): Promise<void>;
  copySensitive(o: { text: string; ttlMs: number }): Promise<{ ok: boolean }>;
  clearClipboardIfOwned(): Promise<void>;
  openExternal(o: { url: string }): Promise<{ ok: boolean }>;
  saveFile(o: { filename: string; data: string }): Promise<{ ok: boolean }>;
  shareFile(o: { filename: string; data: string }): Promise<{ ok: boolean }>;
  pickFile(): Promise<{ ok: boolean; name?: string; data?: string; error?: 'too-large' | 'read-error' }>;
  monotonicClock(): Promise<{ elapsed: number; boot: number }>;
  biometricStatus(): Promise<{ available: boolean; enabled: boolean }>;
  biometricEnable(o: { secret: string; title: string; cancel: string }): Promise<{ ok: boolean }>;
  biometricUnlock(o: { title: string; cancel: string }): Promise<{ ok: boolean; secret?: string }>;
  biometricDisable(): Promise<void>;
  addListener(event: 'paused', fn: () => void): Promise<unknown>;
};

const Native = registerPlugin<KeypingNativePlugin>('KeypingNative');

export const PLATFORM_TARGET = 'mobile' as const;

export async function installPlatform(): Promise<void> {
  // Reloj del dispositivo que no se puede cambiar desde los ajustes. Se lee una vez y se avanza con
  // performance.now(); si este se queda corto (la app en reposo), la espera solo puede alargarse, nunca acortarse.
  let base: { elapsed: number; boot: number; at: number } | null = null;
  try {
    const c = await Native.monotonicClock();
    if (Number.isFinite(c.elapsed)) base = { elapsed: c.elapsed, boot: Number(c.boot) || 0, at: performance.now() };
  } catch {
    base = null; // plataforma sin el método (iOS): se usa solo la hora del sistema
  }
  installMobileBridge(
    Capacitor.getPlatform(),
    {
      read: async name => (await Native.readFile({ name })).data,
      write: async (name, data) => { await Native.writeFile({ name, data }); },
      remove: async name => { await Native.deleteFile({ name }); }
    },
    {
      copySensitive: async (text, ttlMs) => (await Native.copySensitive({ text, ttlMs })).ok,
      // En el móvil la app se bloquea en cuanto pasa a segundo plano, que es justo cuando se va a pegar
      // en otra app: el portapapeles no se vacía al bloquear, solo a los 20 s (copySensitive).
      clearClipboardIfOwned: async () => {},
      openExternal: async url => (await Native.openExternal({ url })).ok,
      monotonicClock: () => (base ? { t: base.elapsed + (performance.now() - base.at), boot: base.boot } : null),
      // Solo Android: en iOS el plugin no tiene estos métodos y status() falla -> «no disponible».
      biometric: Capacitor.getPlatform() !== 'android' ? undefined : {
        status: () => Native.biometricStatus(),
        enable: async (secret, p) => (await Native.biometricEnable({ secret, title: p.title, cancel: p.cancel })).ok === true,
        unlock: async p => {
          const r = await Native.biometricUnlock({ title: p.title, cancel: p.cancel });
          return r.ok && typeof r.secret === 'string' ? r.secret : null;
        },
        disable: () => Native.biometricDisable()
      }
    },
    {
      saveExportFile: async (filename, data, how) =>
        (how === 'share' ? await Native.shareFile({ filename, data }) : await Native.saveFile({ filename, data })).ok,
      pickImportFile: async () => {
        const r = await Native.pickFile();
        if (r.ok && typeof r.data === 'string') return { name: r.name || '', text: r.data };
        return r.error ? { error: r.error } : null;
      }
    }
  );
  // onPause de la actividad (por si el WebView no llega a emitir visibilitychange).
  await Native.addListener('paused', () => notifyPaused());
}
