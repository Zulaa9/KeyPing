// Estado de la app móvil sobre el núcleo compartido (KeypingService). Sin red y sin copias en memoria de
// los secretos: la lista solo tiene datos públicos; la contraseña se pide al núcleo cuando hace falta.
import { Injectable, computed, signal } from '@angular/core';
import { platform } from './platform/mobile-bridge';
import { checkEntryUrl } from '../../../core/url-utils';
import { allFolders } from '../../../core/folders';
import { effectiveExpiry } from '../../../core/expiry';

export type EntryKind = 'password' | 'apiKey' | 'note' | 'document' | 'service';
export type CredentialRole = 'apiKey' | 'token' | 'secret' | 'password' | 'id' | 'other';
/** Campo personalizado tal como llega: los ocultos sin valor (solo su longitud). */
export type PublicField = {
  id: string; name: string; type: 'text' | 'url' | 'hidden'; value?: string; length?: number;
  /** Datos de credencial (2.1): papel, variable .env, entorno, caducidad, enlace y nota. Nunca el valor oculto. */
  role?: CredentialRole; env?: string; environment?: string; expiresAt?: number; link?: string; note?: string;
};
export type AttachmentMeta = { id: string; name: string; mime: string; size: number; sha256?: string; addedAt: number };

export type Entry = {
  id: string;
  createdAt: number;
  updatedAt?: number;
  length: number;
  classMask?: number;
  label?: string;
  loginUrl?: string;
  passwordChangeUrl?: string;
  username?: string;
  email?: string;
  folder?: string;
  twoFactorEnabled?: boolean;
  active?: boolean;
  previousId?: string;
  kind?: EntryKind;
  customFields?: PublicField[];
  attachments?: AttachmentMeta[];
  tags?: string[];
  expiresAt?: number;
  pinned?: boolean;
  envName?: string;
  projects?: string[];
  environment?: string;
};

export type EntryMeta = {
  label: string;
  username: string;
  email: string;
  loginUrl: string;
  passwordChangeUrl: string;
  folder: string;
  twoFactorEnabled: boolean;
  kind?: EntryKind;
  envName?: string;
};

export function kindOf(e: Entry | undefined): EntryKind {
  return e?.kind || 'password';
}

/** Días hasta la caducidad (negativo si ya caducó) o null. Aviso a 30 días, como en el escritorio. */
export function daysLeft(e: Entry, now = Date.now()): number | null {
  return daysUntil(effectiveExpiry(e), now);
}

/** Días hasta una fecha (negativo si ya pasó) o null. */
export function daysUntil(at: number | undefined, now = Date.now()): number | null {
  if (!at) return null;
  const d = new Date(now);
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((at - start) / 86_400_000);
}

/** Ficha de servicio o contraseña con contraseña propia: lo que analiza Salud. */
export function hasPassword(e: Entry): boolean {
  const k = kindOf(e);
  return k === 'password' || (k === 'service' && e.length > 0);
}

export function expiryState(e: Entry, now = Date.now()): 'expired' | 'expiring' | null {
  const d = daysLeft(e, now);
  if (d === null) return null;
  return d < 0 ? 'expired' : d <= 30 ? 'expiring' : null;
}

/** «A/B/C» se muestra «A › B › C». */
export function folderLabel(path: string | undefined): string {
  return (path || '').split('/').filter(Boolean).join(' › ');
}

export type Phase = 'loading' | 'setup' | 'locked' | 'unlocked' | 'unreadable';

const AUTOLOCK_KEY = 'kp-mobile-autolock-min';
export const AUTOLOCK_OPTIONS = [1, 5, 15] as const;

/** Texto sin tildes ni mayúsculas para buscar («nandu» encuentra «Ñandú»). */
export function fold(s: string | undefined): string {
  return (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

export function displayName(e: Entry): string {
  return e.label || e.username || e.email || hostOf(e.loginUrl) || '';
}

export function hostOf(url?: string): string {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** Valida y normaliza un enlace como el escritorio: vacío o http(s) sin credenciales. */
export function cleanUrl(raw: string): { ok: boolean; value: string } {
  if (!raw.trim()) return { ok: true, value: '' };
  const r = checkEntryUrl(raw);
  return r.ok ? { ok: true, value: r.value } : { ok: false, value: '' };
}

@Injectable({ providedIn: 'root' })
export class VaultStore {
  readonly phase = signal<Phase>('loading');
  readonly entries = signal<Entry[]>([]);
  readonly loadError = signal(false);
  readonly autoLockMin = signal<number>(readAutoLock());
  /** Carpetas creadas vacías (en el escritorio o aquí). */
  readonly explicitFolders = signal<string[]>([]);
  /** Todas las rutas de carpeta, con sus niveles intermedios («A», «A/B»...). */
  readonly folders = computed(() => allFolders({ entries: this.entries(), folders: this.explicitFolders() }));
  /** Solo contraseñas: lo que analiza la pestaña Salud. */
  readonly passwords = computed(() => this.entries().filter(hasPassword));

  private idleTimer?: ReturnType<typeof setTimeout>;
  private readonly lockListeners = new Set<() => void>();

  get svc() {
    return platform().service;
  }

  async init(): Promise<void> {
    this.svc.onSessionLocked(() => this.onLocked());
    for (const ev of ['pointerdown', 'keydown', 'input', 'scroll'] as const) {
      document.addEventListener(ev, () => this.bumpIdle(), { passive: true, capture: true });
    }
    try {
      this.phase.set((await this.svc.hasVault()) ? 'locked' : 'setup');
    } catch {
      // El almacenamiento existe pero no se puede leer (por ejemplo, falta la clave de este dispositivo). No se
      // ofrece crear una bóveda nueva: se escribiría encima de los datos.
      this.phase.set('unreadable');
    }
  }

  onLock(fn: () => void): void {
    this.lockListeners.add(fn);
  }

  private onLocked(): void {
    // Lo primero: retirar de la pantalla todo lo que estaba a la vista.
    clearTimeout(this.idleTimer);
    this.entries.set([]);
    if (this.phase() !== 'setup') this.phase.set('locked');
    for (const fn of this.lockListeners) fn();
    (document.activeElement as HTMLElement | null)?.blur?.();
  }

  private bumpIdle(): void {
    if (this.phase() !== 'unlocked') return;
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.svc.lockNow(true), this.autoLockMin() * 60_000);
  }

  setAutoLock(min: number): void {
    this.autoLockMin.set(min);
    try { localStorage.setItem(AUTOLOCK_KEY, String(min)); } catch { /* sin persistencia */ }
    this.bumpIdle();
  }

  async afterUnlock(): Promise<void> {
    this.phase.set('unlocked');
    this.bumpIdle();
    await this.refresh();
  }

  async refresh(): Promise<void> {
    try {
      const list = (await this.svc.listPasswords()) as Entry[];
      this.explicitFolders.set(((await this.svc.listFolders()) as string[]) || []);
      this.loadError.set(false);
      this.entries.set([...list].sort(byName));
    } catch {
      this.loadError.set(true);
    }
  }

  lock(): void {
    this.svc.lockNow(true);
  }

  byId(id: string): Entry | undefined {
    return this.entries().find(e => e.id === id);
  }

  async add(secret: string, m: EntryMeta): Promise<Entry> {
    const e = (await this.svc.createEntry(secret, metaPatch(m))) as Entry;
    await this.refresh();
    return e;
  }

  /** Solo cambia lo que edita el móvil: campos personalizados, adjuntos y etiquetas se conservan. */
  async updateMeta(id: string, m: EntryMeta): Promise<Entry> {
    const e = (await this.svc.updateEntry(id, metaPatch(m))) as Entry;
    await this.refresh();
    return e;
  }

  async togglePin(e: Entry): Promise<void> {
    await this.svc.updateEntry(e.id, { pinned: !e.pinned });
    await this.refresh();
  }

  /** Nueva versión de la contraseña: la anterior pasa al historial. Devuelve el id de la versión activa. */
  async replacePassword(id: string, password: string): Promise<Entry> {
    const e = (await this.svc.updatePassword(id, password)) as Entry;
    await this.refresh();
    return e;
  }

  async remove(id: string): Promise<void> {
    await this.svc.deletePassword(id);
    await this.refresh();
  }
}

function metaPatch(m: EntryMeta): Record<string, unknown> {
  const kind = m.kind || 'password';
  const out: Record<string, unknown> = { label: m.label, folder: m.folder, kind };
  // Las notas no llevan datos de acceso; lo demás se manda tal cual (vacío = quitar).
  if (kind !== 'note') {
    Object.assign(out, { username: m.username, email: m.email, loginUrl: m.loginUrl, passwordChangeUrl: m.passwordChangeUrl });
  }
  if (kind === 'password' || kind === 'service') out['twoFactorEnabled'] = m.twoFactorEnabled;
  if (kind === 'apiKey') out['envName'] = m.envName ? m.envName : null;
  return out;
}

/** Orden por nombre; las entradas sin nombre van al final. */
function byName(a: Entry, b: Entry): number {
  const na = fold(displayName(a));
  const nb = fold(displayName(b));
  if (!na !== !nb) return na ? -1 : 1;
  return na.localeCompare(nb);
}

function readAutoLock(): number {
  try {
    const v = Number(localStorage.getItem(AUTOLOCK_KEY));
    if ((AUTOLOCK_OPTIONS as readonly number[]).includes(v)) return v;
  } catch { /* sin persistencia */ }
  return 5;
}
