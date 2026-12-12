// Punto de entrada del proceso principal (Electron).
import type { EnvScope } from '../core/env-export';
import type { EnvImportOptions } from '../core/service-ops';
import {
  app,
  BrowserWindow,
  BrowserWindowConstructorOptions,
  clipboard,
  dialog,
  ipcMain,
  IpcMainInvokeEvent,
  Menu,
  powerMonitor,
  session,
  shell
} from 'electron';
import * as fs from 'fs';
import { Socket as NetSocket } from 'net';
import * as path from 'path';
import { pathToFileURL } from 'url';
import {
  addPasswordToVault,
  getVaultEntries,
  softDeleteEntry,
  replacePasswordForEntry,
  getPasswordPlain,
  updateEntryMeta,
  exportEncryptedVault,
  exportVaultWithPassword,
  parseImportPayload,
  classifyImport,
  overwriteVaultWithEntries,
  mergeVaultEntries,
  checkVaultIntegrity,
  getPasswordHistory,
  restorePasswordVersion,
  deleteHistoryVersion,
  deleteHistoryForEntry,
  compactVault,
  getHistorySettings,
  updateHistorySettings,
  getPasswordHashes,
  runStartupMigrations,
  ImportEntry,
  getCustomFieldValue,
  listFolders,
  createFolder,
  moveFolder,
  deleteFolder,
  listTemplates,
  saveTemplate,
  deleteTemplate,
  addAttachment,
  getAttachmentData,
  renameAttachment,
  removeAttachment,
  getAttachmentUsage,
  getEnvBlock,
  mergeEntriesIntoService,
  getEnvImportPlan,
  importEnvText,
  updateCredentialMeta,
  addEntriesToVault,
  getMcpEnabled,
  setMcpEnabled,
  getAllowScreenCapture,
  setAllowScreenCapture,
} from './vault';
import { safeFileName } from '../core/vault-model';
import { enableArgon2Calibration } from '../core/kdf';
import { displayText } from '../core/structure-mcp';
import type { ImportExtras } from '../core/vault-ops';
import { ATTACHMENT_PREVIEW_MIME, metaFrom, publicFields, toPublic } from '../core/public-entry';
import { MAX_ATTACHMENT_BYTES } from '../core/vault-ops';
import {
  loadVault,
  loadVaultWithKey,
  saveVault,
  vaultFileExists,
  writePendingVault,
  promotePendingVault,
  discardPendingVault,
  recoverPendingVault,
  reencryptBackups,
  VaultUnreadableError,
} from './vault/file';
import {
  hasAuthFile,
  authFromNewerVersion,
  setupMasterPassword,
  verifyPasswordAndDeriveKey,
  setSessionKey,
  clearSessionKey,
  hasSessionKey,
  deriveLegacyMasterKey,
  hasLegacyKeyFile,
  removeLegacyKeyFile,
  deriveNewAuth,
  authNeedsKdfUpgrade,
  previousVaultKeys,
  commitAuth,
  verifyLegacyRendererCheck,
} from './vault/crypto';
import { withVaultLock } from './vault/fsutil';
import { dataDir, storeUserDataDir } from './vault/paths';
import { AttemptGuard } from './auth-attempts';
import { safeExternalHref } from './url-utils';
import { checkPasswordBetter } from './password-check';
import { AutoUpdateService } from './updates/auto-update.service';
import { ClipboardClearSessionManager } from './clipboard-clear-session';
import { writeSecretToWindowsClipboard } from './windows-clipboard';
import { getLinuxWindowIcon } from './window-icon';
import { disableSpellcheckDownloads } from './spellcheck';
import { McpHost } from './mcp/host';
import { runBridge } from './mcp/bridge';
import type { ChangeRequest, StructureApi } from '../core/structure-mcp';

// En la app instalada no se permite abrir un puerto de depuración remota: otro programa del
// equipo podría lanzar KeyPing así y leer la sesión desbloqueada. (Los fuses ya bloquean
// --inspect y NODE_OPTIONS; este switch es de Chromium y no lo cubre ningún fuse.)
// Tampoco se admiten otros interruptores de Chromium que debilitan el aislamiento del renderer o cargan código
// ajeno (extensiones, lanzadores de procesos, opciones de V8).
const DEBUG_SWITCHES = [
  'remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address', 'remote-allow-origins',
  // (allow-file-access-from-files no está en la lista: Electron lo añade siempre por su cuenta.)
  'disable-web-security', 'allow-running-insecure-content',
  'load-extension', 'disable-extensions-except', 'js-flags', 'enable-logging', 'log-net-log',
  'renderer-cmd-prefix', 'gpu-launcher', 'utility-cmd-prefix', 'ppapi-plugin-launcher',
  'disable-site-isolation-trials', 'ignore-certificate-errors', 'proxy-server', 'proxy-pac-url', 'host-rules'
];
const blockedSwitches = DEBUG_SWITCHES.filter(s => app.commandLine.hasSwitch(s));
if (app.isPackaged && blockedSwitches.length > 0) {
  console.error(`[main] switches not allowed in the packaged app: ${blockedSwitches.join(', ')}`);
  app.exit(1);
  process.exit(1);
}

// Prefiere Wayland cuando está disponible (evita keylogging X11 por otras apps).
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
}

// Solo en desarrollo o pruebas: permite aislar los datos en un directorio temporal y no tocar
// nunca la bóveda real del equipo (npm run dev, Playwright).
if (!app.isPackaged && process.env.KEYPING_USER_DATA_DIR) {
  app.setPath('userData', path.resolve(process.env.KEYPING_USER_DATA_DIR));
} else if (process.windowsStore === true) {
  // La versión de Microsoft Store tiene datos propios (dentro del paquete; se borran al
  // desinstalarla) y nunca lee ni copia la bóveda de la versión de GitHub (%APPDATA%\keyping-ui).
  app.setPath('userData', storeUserDataDir(app.getPath('appData')));
}

// Modo puente de la conexión con Claude: Claude lanza el propio ejecutable con --keyping-mcp-bridge y habla por
// stdio. Este proceso no abre ventanas ni toma el bloqueo de instancia única: solo reenvía al KeyPing abierto
// por el socket local (los fuses impiden ELECTRON_RUN_AS_NODE, así que no se usa).
export const MCP_BRIDGE_FLAG = '--keyping-mcp-bridge';

// En Windows, el proceso principal de Electron no recibe un process.stdin de verdad cuando la entrada es una
// tubería: es un flujo vacío que termina al instante, y el puente se cerraba nada más arrancar. El descriptor 0
// sí es la tubería que ha abierto Claude, así que se lee directamente.
function bridgeInput(): NodeJS.ReadableStream {
  if ((process.stdin as { fd?: number }).fd === 0) return process.stdin;
  try {
    return new NetSocket({ fd: 0, readable: true, writable: false });
  } catch {
    return fs.createReadStream('', { fd: 0 });
  }
}
const MCP_BRIDGE_MODE = process.argv.includes(MCP_BRIDGE_FLAG);
if (MCP_BRIDGE_MODE) {
  const flagIndex = process.argv.indexOf('--data-dir');
  const vaultDir = flagIndex >= 0 && process.argv[flagIndex + 1] ? path.resolve(process.argv[flagIndex + 1]) : app.getPath('userData');
  // Los archivos de Chromium de este proceso van a una carpeta temporal, nunca junto a la bóveda.
  app.setPath('userData', path.join(app.getPath('temp'), 'keyping-mcp-bridge'));
  app.disableHardwareAcceleration();
  app.dock?.hide();
  const input = bridgeInput();
  runBridge(vaultDir, input, process.stdout, app.getVersion());
  input.on('end', () => app.exit(0));
  input.on('close', () => app.exit(0));
  input.on('error', () => app.exit(0));
}

const CLIPBOARD_TTL_MS = 20_000;
const MAX_ID_LENGTH = 128;
const MAX_IMPORT_TEXT = 64 * 1024 * 1024; // cabe una bóveda con 25 MB de adjuntos
// Una instalación empaquetada nunca carga un servidor de desarrollo, aunque exista la variable.
const DEV_SERVER_URL = !app.isPackaged ? process.env.VITE_DEV_SERVER_URL : undefined;

let win: BrowserWindow | null = null;
let sessionUnlocked = false;
const isWindows = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const attempts = new AttemptGuard();

function rendererIndexPath(): string {
  return path.join(app.getAppPath(), 'dist', 'keyping-ui', 'browser', 'index.html');
}

function isTrustedRendererUrl(url: string): boolean {
  if (!url) return false;
  if (DEV_SERVER_URL) {
    try {
      return new URL(url).origin === new URL(DEV_SERVER_URL).origin;
    } catch {
      return false;
    }
  }
  // Solo el index.html de la app (la navegación interna usa #/ruta).
  // Con base href "./" y rutas hash, la URL del marco puede ser el directorio del renderer.
  const withoutHash = url.split('#')[0].split('?')[0];
  return trustedRendererUrls().has(withoutHash);
}

// La ruta de la app tal como la da Electron y también resuelta por el sistema: si KeyPing se abre por una ruta
// corta de Windows (C:\Users\NOMBRE~1\...) o a través de un enlace, Chromium carga la página con la ruta
// real y, comparando solo con la primera, la app rechazaba sus propias llamadas.
let trustedUrls: Set<string> | null = null;
function trustedRendererUrls(): Set<string> {
  if (trustedUrls) return trustedUrls;
  const out = new Set<string>();
  const add = (indexPath: string) => {
    out.add(pathToFileURL(indexPath).href);
    out.add(pathToFileURL(path.dirname(indexPath) + path.sep).href);
  };
  const indexPath = rendererIndexPath();
  add(indexPath);
  try {
    // La carpeta de la app (o el app.asar) existe en disco; lo de dentro del asar no se puede resolver.
    const appPath = app.getAppPath();
    const real = fs.realpathSync.native(appPath);
    if (real !== appPath) add(path.join(real, path.relative(appPath, indexPath)));
  } catch {
    /* se queda solo con la ruta que da Electron */
  }
  trustedUrls = out;
  return out;
}

// Solo la ventana principal de KeyPing, cargada desde los archivos de la app, puede usar el IPC.
function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  if (!win || win.isDestroyed() || event.sender !== win.webContents) return false;
  const frame = event.senderFrame;
  if (!frame || frame !== win.webContents.mainFrame) return false;
  return isTrustedRendererUrl(frame.url);
}

function isUnlocked(): boolean {
  return sessionUnlocked && hasSessionKey();
}

type HandleOptions = { unlocked?: boolean; whenLocked?: () => unknown };

function handle(channel: string, fn: (...args: any[]) => unknown, opts: HandleOptions = {}): void {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isTrustedSender(event)) throw new Error('Untrusted sender');
    if (opts.unlocked && !isUnlocked()) {
      if (opts.whenLocked) return opts.whenLocked();
      throw new Error('Session locked');
    }
    return fn(...args);
  });
}

function asId(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > MAX_ID_LENGTH) throw new Error('Invalid id');
  return value;
}

function idArg(args: unknown): string {
  return asId((args as { id?: unknown } | undefined)?.id);
}

const clipboardSessionManager = new ClipboardClearSessionManager({
  readClipboardText: () => clipboard.readText(),
  clearClipboard: () => clipboard.clear(),
  schedule: (fn, ttlMs) => setTimeout(fn, ttlMs),
  cancel: handle => clearTimeout(handle),
  warn: message => console.warn(message)
});

const autoUpdateService = new AutoUpdateService(() => BrowserWindow.getAllWindows(), isTrustedSender);

/** Bloquea la sesión en el proceso principal: borra la clave y el portapapeles propio. */
// Cambia cada vez que se bloquea: un desbloqueo o un cambio de clave que estuviera a medias no reabre la sesión.
let lockGeneration = 0;

function lockSession(notifyRenderer: boolean): void {
  const wasUnlocked = sessionUnlocked;
  lockGeneration++;
  sessionUnlocked = false;
  clearSessionKey();
  pendingImport = null;
  void clipboardSessionManager.clearNowIfOwned();
  // La conexión con Claude solo existe con la bóveda abierta: al bloquear se cierra el socket y se borra el token.
  void stopMcp();
  if (notifyRenderer && wasUnlocked && win && !win.isDestroyed()) {
    win.webContents.send('keyping:session:locked');
  }
}

/**
 * En la app instalada la ventana no aparece en capturas ni grabaciones de pantalla (Windows y macOS; en Linux
 * el sistema no lo ofrece), salvo que la persona lo permita en Ajustes. En desarrollo no se aplica.
 */
async function applyContentProtection(): Promise<void> {
  if (!app.isPackaged) return;
  const allow = await getAllowScreenCapture().catch(() => false);
  if (win && !win.isDestroyed()) win.setContentProtection(!allow);
}

function createWindow() {
  const isLinux = process.platform === 'linux';
  const windowOptions: BrowserWindowConstructorOptions = {
    width: 1100,
    height: 720,
    show: isLinux,
    backgroundColor: '#0f172a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // Sin DevTools en la app publicada: nadie con acceso a la ventana puede inspeccionar secretos.
      devTools: !app.isPackaged,
      // El corrector de Chromium descarga diccionarios de Internet en Linux y analizaría lo que se escribe.
      spellcheck: false
    }
  };

  const linuxIcon = getLinuxWindowIcon({
    platform: process.platform,
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath
  });
  if (linuxIcon) windowOptions.icon = linuxIcon;

  if (isWindows || isMac) {
    windowOptions.titleBarStyle = 'hidden';
    windowOptions.titleBarOverlay = {
      color: '#0b1220',
      symbolColor: '#e5e7eb',
      height: 32
    };
  }

  if (isMac) {
    windowOptions.trafficLightPosition = { x: 18, y: 18 };
  }

  if (isLinux) {
    windowOptions.frame = false;
  }

  win = new BrowserWindow(windowOptions);
  autoUpdateService.attachWindow(win);
  void applyContentProtection();

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
    if (isMainFrame) {
      console.error('[main] renderer failed to load', { errorCode, errorDescription });
    }
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('[main] render process gone', details.reason);
    lockSession(false);
  });

  win.webContents.on('did-navigate', () => {
    lockSession(false);
  });

  win.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    const href = safeExternalHref(targetUrl);
    if (href) void shell.openExternal(href);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, targetUrl) => {
    if (isTrustedRendererUrl(targetUrl)) return;
    e.preventDefault();
    const href = safeExternalHref(targetUrl);
    if (href && /^https?:/i.test(targetUrl)) void shell.openExternal(href);
  });
  win.webContents.on('will-attach-webview', e => e.preventDefault());

  if (isLinux) {
    const gdkScale = parseInt(process.env['GDK_SCALE'] ?? '1', 10);
    if (gdkScale > 1) {
      win.webContents.once('did-finish-load', () => {
        win?.webContents.setZoomFactor(1 / gdkScale);
      });
    }
  }

  if (DEV_SERVER_URL) {
    void win.loadURL(DEV_SERVER_URL);
  } else {
    const indexPath = rendererIndexPath();
    if (!fs.existsSync(indexPath)) {
      console.error('[main] renderer index.html not found at expected path:', indexPath);
    }
    void win.loadFile(indexPath);
  }

  if (!isLinux) {
    win.once('ready-to-show', () => win?.show());
  }

  win.on('closed', () => {
    win = null;
  });
}

// Una sola instancia: dos procesos escribiendo la misma bóveda a la vez podrían pisarse.
// Antes de que exista ninguna sesión: evita que Electron descargue diccionarios ortográficos.
app.on('session-created', session => disableSpellcheckDownloads(session));

// Igual que el autobloqueo máximo de la interfaz (30 min).
const MAX_IDLE_SECONDS = 30 * 60;

// Ningún contenido web puede abrir ventanas, incrustar <webview> ni navegar fuera de la app, sea cual sea
// el webContents (la ventana principal añade después sus propias reglas, más estrictas).
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-attach-webview', e => e.preventDefault());
  contents.on('will-navigate', (e, targetUrl) => { if (!isTrustedRendererUrl(targetUrl)) e.preventDefault(); });
});

const gotSingleInstanceLock = MCP_BRIDGE_MODE ? false : app.requestSingleInstanceLock();
if (MCP_BRIDGE_MODE) {
  // Nada más: el puente ya está en marcha.
} else if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    // La memoria de Argon2id para bóvedas nuevas se ajusta a este equipo (se mide al crear la primera clave).
    enableArgon2Calibration();

    // La app no necesita cámara, micrófono, notificaciones ni geolocalización.
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(permission === 'clipboard-sanitized-write');
    });
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write');

    await attempts.load();

    // Suspender o bloquear la sesión del sistema bloquea también KeyPing.
    powerMonitor.on('suspend', () => lockSession(true));
    powerMonitor.on('lock-screen', () => lockSession(true));

    void autoUpdateService.initialize();
    // El renderer no necesita red: todo lo que carga son archivos de la app. En la app instalada se corta
    // cualquier otra petición de la sesión de la ventana (defensa en profundidad: aunque se colara contenido
    // activo, no podría enviar nada fuera). Las actualizaciones usan su propia sesión y no pasan por aquí.
    if (app.isPackaged) {
      session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
        const url = details.url;
        const local = url.startsWith('file:') || url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('devtools:');
        callback({ cancel: !local });
      });
    }

    // Respaldo del bloqueo por inactividad del renderer (que depende de que su temporizador siga vivo): si el
    // equipo lleva sin uso el máximo configurable, el proceso principal bloquea por su cuenta.
    setInterval(() => {
      try {
        if (isUnlocked() && powerMonitor.getSystemIdleTime() >= MAX_IDLE_SECONDS) lockSession(true);
      } catch { /* no-op */ }
    }, 30_000).unref();

    createWindow();
    // La conexión con Claude no arranca aquí: solo tras desbloquear (finishUnlock), y solo si el ajuste lleva
    // el sello de la sesión.
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  void mcpHost?.stop();
  void clipboardSessionManager.clearNowIfOwned();
  clipboardSessionManager.dispose();
  lockSession(false);
});

/* -------------------- Auth --------------------- */

type AuthResult =
  | { ok: true; warning?: 'vault-unreadable' | 'legacy-unverified' }
  | { ok: false; reason: 'invalid' | 'cooldown' | 'auth-missing' | 'vault-unreadable' | 'newer-version' | 'error'; remainingMs?: number; dataDir?: string };

type LegacyCheck = { salt?: unknown; check?: unknown; iterations?: unknown } | null | undefined;

function validPassword(password: unknown, minLength = 1): password is string {
  return typeof password === 'string' && password.length >= minLength && password.length <= 1024;
}

// Las comprobaciones de contraseña van de una en una: sin esto, varias peticiones simultáneas pasaban todas
// la comprobación de espera antes de que la primera registrara su fallo, y el retardo progresivo no contaba.
let authQueue: Promise<unknown> = Promise.resolve();
function serialAuth<T>(fn: () => Promise<T>): Promise<T> {
  const run = authQueue.then(fn, fn);
  authQueue = run.catch(() => undefined);
  return run;
}

function failAttempt(): AuthResult {
  attempts.recordFailure();
  const remainingMs = attempts.remainingMs();
  return remainingMs > 0 ? { ok: false, reason: 'cooldown', remainingMs } : { ok: false, reason: 'invalid' };
}

/**
 * Tras verificar la contraseña: completa un cambio de contraseña interrumpido y repara bóvedas
 * que quedaron cifradas con la clave heredada por un corte durante la migración de la 1.1.x.
 */
async function postUnlockRecovery(key: Buffer): Promise<void> {
  await withVaultLock(async () => {
    await recoverPendingVault(key);
    if (!(await vaultFileExists())) return;
    try {
      await loadVaultWithKey(key);
      if (await hasLegacyKeyFile()) await removeLegacyKeyFile();
      return;
    } catch (err) {
      if (!(err instanceof VaultUnreadableError) || err.reason !== 'decrypt-failed') return;
    }
    const legacyKey = await deriveLegacyMasterKey();
    if (!legacyKey) return;
    try {
      const legacyVault = await loadVaultWithKey(legacyKey);
      await writePendingVault(legacyVault, key);
      await promotePendingVault();
      await removeLegacyKeyFile();
      console.warn('[main] recovered vault still encrypted with the legacy key');
    } catch {
      /* no-op: el estado de integridad informará del problema */
    } finally {
      legacyKey.fill(0);
    }
  });
}

/**
 * Migración desde el esquema heredado (kp-master.key, KeyPing <= 1.0.x) en dos fases:
 * vault pendiente con la clave nueva -> kp-auth.json -> promoción -> borrado de la clave heredada.
 * Un corte en cualquier punto deja un estado del que el siguiente desbloqueo se recupera solo.
 */
async function migrateFromLegacyKey(password: string, legacyCheck: LegacyCheck): Promise<AuthResult> {
  const verdict = verifyLegacyRendererCheck(password, legacyCheck);
  if (verdict === false) return failAttempt();

  return withVaultLock(async (): Promise<AuthResult> => {
    const vaultExists = await vaultFileExists();
    const legacyKey = await deriveLegacyMasterKey();

    if (!legacyKey) {
      if (vaultExists) {
        // Hay bóveda pero ninguna forma de abrirla: no se crea una contraseña nueva encima.
        return { ok: false, reason: 'auth-missing', dataDir: dataDir() };
      }
      await setupMasterPassword(password);
      return { ok: true };
    }

    let legacyVault;
    try {
      legacyVault = await loadVaultWithKey(legacyKey);
    } catch {
      return { ok: false, reason: 'vault-unreadable', dataDir: dataDir() };
    } finally {
      legacyKey.fill(0);
    }

    const { auth, key } = await deriveNewAuth(password);
    try {
      if (vaultExists) await writePendingVault(legacyVault, key);
      await commitAuth(auth);
    } catch (err) {
      await discardPendingVault();
      key.fill(0);
      throw err;
    }
    setSessionKey(key);
    key.fill(0);
    if (vaultExists) await promotePendingVault();
    await removeLegacyKeyFile();
    // Sin verificador antiguo (localStorage borrado) no hay forma de comprobar que esta era la
    // contraseña de la 1.0.x: la clave heredada no depende de ella. Se avisa al usuario.
    return verdict === null && vaultExists ? { ok: true, warning: 'legacy-unverified' } : { ok: true };
  });
}

async function vaultReadableWarning(): Promise<AuthResult> {
  try {
    await loadVault();
    return { ok: true };
  } catch {
    return { ok: true, warning: 'vault-unreadable' };
  }
}

async function finishUnlock(): Promise<AuthResult> {
  sessionUnlocked = true;
  await attempts.reset();
  await runStartupMigrations().catch(err => console.error('[main] startup migration failed', err?.message));
  // Copias de seguridad que quedaron con una clave anterior (un cambio de clave interrumpido): se recifran ahora.
  await previousVaultKeys()
    .then(keys => (keys.length ? withVaultLock(() => reencryptBackups(keys)) : 0))
    .catch(err => console.error('[main] backup re-encryption failed', err?.message));
  if (await getMcpEnabled().catch(() => false)) await startMcp();
  return vaultReadableWarning();
}

// Verifies the master password in the main process and unlocks the session.
// Handles first-launch migration from the legacy random-key scheme automatically.
handle('keyping:auth:unlock', (password: unknown, legacyCheck?: LegacyCheck): Promise<AuthResult> => serialAuth(async (): Promise<AuthResult> => {
  if (!validPassword(password)) return { ok: false, reason: 'invalid' };
  if (attempts.isCoolingDown()) return { ok: false, reason: 'cooldown', remainingMs: attempts.remainingMs() };

  let migrationWarning: 'legacy-unverified' | undefined;
  const generation = lockGeneration;
  try {
    if (await hasAuthFile()) {
      // Bóveda de una versión más nueva: no es una contraseña incorrecta ni cuenta como intento.
      if (await authFromNewerVersion()) return { ok: false, reason: 'newer-version', dataDir: dataDir() };
      const key = await verifyPasswordAndDeriveKey(password);
      if (!key) return failAttempt();
      try {
        await postUnlockRecovery(key);
      } catch (err: any) {
        console.error('[main] post-unlock recovery failed', err?.message);
      }
      // Se bloqueó (suspensión, pantalla de bloqueo) mientras se derivaba la clave: no se abre la sesión.
      if (generation !== lockGeneration) {
        key.fill(0);
        return { ok: false, reason: 'error' };
      }
      setSessionKey(key);
      // Bóveda con la derivación anterior (PBKDF2): pasa a Argon2id con la misma contraseña. Si falla, la
      // sesión sigue abierta con la clave de siempre y se reintenta en el próximo desbloqueo.
      if (await authNeedsKdfUpgrade()) {
        try {
          await rekeyVault(key, password);
        } catch (err: any) {
          console.error('[main] KDF upgrade failed', err?.message);
        }
      }
      key.fill(0);
      if (generation !== lockGeneration) {
        clearSessionKey();
        return { ok: false, reason: 'error' };
      }
    } else {
      const res = await migrateFromLegacyKey(password, legacyCheck);
      if (!res.ok) return res;
      if (res.warning === 'legacy-unverified') migrationWarning = res.warning;
    }
  } catch (err: any) {
    console.error('[main] unlock failed', err?.message);
    return { ok: false, reason: 'error' };
  }

  const done = await finishUnlock();
  // Un aviso de bóveda ilegible pesa más que el de migración sin verificar.
  if (done.ok && !done.warning && migrationWarning) return { ok: true, warning: migrationWarning };
  return done;
}));

// Initial setup only. Refuses when a vault or legacy key already exists (prevents takeover and
// prevents creating a new master password over a vault that could no longer be opened).
handle('keyping:auth:setup', async (password: unknown): Promise<AuthResult> => {
  if (!validPassword(password, 8)) throw new Error('Invalid password length');
  if (isUnlocked() || await hasAuthFile()) throw new Error('Unauthorized');
  if (await hasLegacyKeyFile()) {
    // Instalación 1.0.x sin datos en localStorage: se migra con la contraseña elegida.
    const res = await migrateFromLegacyKey(password, null);
    if (!res.ok) return res;
    const done = await finishUnlock();
    if (done.ok && !done.warning && res.warning) return { ok: true, warning: res.warning };
    return done;
  }
  if (await vaultFileExists()) return { ok: false, reason: 'auth-missing', dataDir: dataDir() };

  await setupMasterPassword(password);
  return finishUnlock();
});

type SetupImportResult =
  | { ok: true; imported: number; warning?: 'vault-unreadable' | 'import-failed' }
  | { ok: false; reason: 'invalid' | 'invalid-file' | 'not-portable' | 'wrong-password' | 'too-large' | 'too-short' | 'error' };

/**
 * Primera ejecución con una bóveda que ya existe en otro equipo o en el móvil: se crea la bóveda
 * con la contraseña con la que se exportó el archivo .kpenc (la maestra de origen) y se importa
 * entero, historial incluido. Mismas condiciones que keyping:auth:setup: solo sin datos previos.
 * El archivo se descifra antes de crear nada; si la contraseña no es la del archivo, no cambia nada.
 */
handle('keyping:auth:setupFromImport', async (raw: unknown, password: unknown): Promise<SetupImportResult> => {
  if (typeof raw !== 'string' || !raw || raw.length > MAX_IMPORT_TEXT) return { ok: false, reason: 'invalid-file' };
  if (!validPassword(password)) return { ok: false, reason: 'invalid' };
  if (isUnlocked() || await hasAuthFile() || await hasLegacyKeyFile() || await vaultFileExists()) {
    throw new Error('Unauthorized');
  }

  let kind: ReturnType<typeof classifyImport>['kind'];
  try {
    kind = classifyImport(raw).kind;
  } catch {
    return { ok: false, reason: 'invalid-file' };
  }
  // Solo el formato portable: la copia nativa (.keyping) depende de la clave del equipo que la
  // creó y el texto plano no trae contraseña maestra; ambos se importan después desde Ajustes.
  if (kind !== 'master') return { ok: false, reason: 'not-portable' };

  let entries: ImportEntry[];
  let extras: ImportExtras | undefined;
  try {
    // .kpenc v2 o v3: con la 2.0 también trae carpetas, plantillas y adjuntos.
    ({ entries, extras } = await parseImportPayload(raw, password));
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg === 'import-wrong-password') return { ok: false, reason: 'wrong-password' };
    if (msg === 'import-too-large') return { ok: false, reason: 'too-large' };
    return { ok: false, reason: 'invalid-file' };
  }
  // La maestra de KeyPing exige 8 caracteres; una exportación con una más corta no sirve como maestra.
  if (password.length < 8) return { ok: false, reason: 'too-short' };

  try {
    await setupMasterPassword(password);
  } catch (err: any) {
    console.error('[main] setup from import failed', err?.message);
    clearSessionKey();
    return { ok: false, reason: 'error' };
  }

  let imported = 0;
  let importFailed = false;
  try {
    imported = await overwriteVaultWithEntries(entries, extras);
  } catch (err: any) {
    // La bóveda ya existe (vacía) con la contraseña del archivo: se puede importar desde Ajustes.
    console.error('[main] import after setup failed', err?.message);
    importFailed = true;
  }
  const done = await finishUnlock();
  if (!done.ok) return { ok: false, reason: 'error' };
  if (done.warning === 'vault-unreadable') return { ok: true, imported, warning: 'vault-unreadable' };
  return importFailed ? { ok: true, imported, warning: 'import-failed' } : { ok: true, imported };
});

/**
 * Deriva una clave nueva para `password` (sal nueva, Argon2id) y deja la bóveda, las copias de seguridad y el
 * sello de la conexión con Claude cifrados con ella, en dos fases. Si algo falla antes de guardar kp-auth.json,
 * nada cambia y se lanza el error; si falla después, el siguiente desbloqueo completa el cambio
 * (recoverPendingVault). Lo usan el cambio de contraseña maestra y el paso de PBKDF2 a Argon2id.
 */
async function rekeyVault(currentKey: Buffer, password: string): Promise<boolean> {
  const generation = lockGeneration;
  const mcpWasOn = await getMcpEnabled().catch(() => false);
  // La clave que se retira y las anteriores a ella se guardan en el kp-auth.json nuevo, cifradas con la clave
  // nueva: las exportaciones nativas y las copias de seguridad hechas con ellas se siguen pudiendo abrir.
  const previous = [Buffer.from(currentKey), ...(await previousVaultKeys())];
  let stillOpen = true;
  try {
    await withVaultLock(async () => {
      const exists = await vaultFileExists();
      const vault = exists ? await loadVault() : null; // ilegible -> aborta sin tocar nada
      const { auth, key } = await deriveNewAuth(password, previous);
      try {
        if (vault) await writePendingVault(vault, key);
        await commitAuth(auth);
      } catch (err) {
        await discardPendingVault();
        key.fill(0);
        throw err;
      }
      // Si KeyPing se bloqueó mientras tanto (suspensión, pantalla de bloqueo, inactividad), el cambio se
      // completa en disco pero la sesión sigue cerrada.
      stillOpen = generation === lockGeneration;
      if (stillOpen) setSessionKey(key);
      key.fill(0);
      if (vault) {
        try {
          await promotePendingVault();
        } catch {
          // Con la sesión cerrada se deja la bóveda pendiente: el próximo desbloqueo la promueve.
          if (stillOpen) {
            await saveVault(vault);
            await discardPendingVault();
          }
        }
      }
    });
    if (!stillOpen) return false;
    // Las copias de seguridad pasan a la clave nueva, y el sello del ajuste de la conexión con Claude también
    // (depende de la clave de la sesión, que acaba de cambiar). Si algo falla aquí, las copias se recifran en
    // el próximo desbloqueo (la clave anterior va en kp-auth.json).
    try {
      await withVaultLock(() => reencryptBackups(previous));
      if (mcpWasOn) await setMcpEnabled(true);
    } catch (err: any) {
      console.error('[main] post-rekey maintenance failed', err?.message);
    }
    return generation === lockGeneration;
  } finally {
    for (const k of previous) k.fill(0);
  }
}

/**
 * Cambio de contraseña maestra en dos fases. Verifica la actual en el proceso principal.
 * Si algo falla antes de guardar kp-auth.json, nada cambia; si falla después, el siguiente
 * desbloqueo con la contraseña nueva completa el cambio (recoverPendingVault).
 */
handle('keyping:auth:change', (current: unknown, next: unknown): Promise<AuthResult> => serialAuth(async (): Promise<AuthResult> => {
  if (!validPassword(current) || !validPassword(next, 8)) return { ok: false, reason: 'invalid' };
  if (attempts.isCoolingDown()) return { ok: false, reason: 'cooldown', remainingMs: attempts.remainingMs() };
  const currentKey = await verifyPasswordAndDeriveKey(current);
  if (!currentKey) return failAttempt();
  await attempts.reset();
  try {
    await rekeyVault(currentKey, next);
  } catch (err: any) {
    console.error('[main] master password change failed', err?.message);
    return { ok: false, reason: err instanceof VaultUnreadableError ? 'vault-unreadable' : 'error' };
  } finally {
    currentKey.fill(0);
  }
  return { ok: true };
}));

handle('keyping:session:lock', () => {
  lockSession(false);
});

// Re-verifies the master password without altering session state.
// Used by sensitive operations (e.g., vault export) that require explicit re-confirmation.
handle('keyping:auth:verify', (password: unknown) => serialAuth(async () => {
  if (!validPassword(password)) return false;
  if (attempts.isCoolingDown()) return false;

  const key = await verifyPasswordAndDeriveKey(password);
  if (!key) {
    attempts.recordFailure();
    return false;
  }
  key.fill(0);
  return true;
}), { unlocked: true, whenLocked: () => false });

handle('keyping:auth:getCooldown', () => attempts.snapshot());

handle('keyping:auth:setPolicy', async (policy: unknown) => attempts.setPolicy(policy), { unlocked: true });

/* -------------------- Vault --------------------- */

// toPublic/metaFrom: core/public-entry.ts (los comparte la app móvil).

handle('keyping:ping', () => 'pong');

// Hay datos que proteger: auth actual, clave heredada (1.0.x) o un vault sin auth.
handle('keyping:hasVault', async () =>
  (await hasAuthFile()) || (await hasLegacyKeyFile()) || (await vaultFileExists())
);

handle('keyping:vaultIntegrity', () => checkVaultIntegrity(), { unlocked: true });

handle('keyping:getHistorySettings', () => getHistorySettings(), { unlocked: true });

handle('keyping:updateHistorySettings', (maxHistoryPerEntry: unknown) =>
  updateHistorySettings(Number(maxHistoryPerEntry)), { unlocked: true });

handle('keyping:compactVault', (args?: { keepOnlyCurrent?: unknown; maxHistoryPerEntry?: unknown }) =>
  compactVault({
    keepOnlyCurrent: args?.keepOnlyCurrent === true,
    maxHistoryPerEntry: typeof args?.maxHistoryPerEntry === 'number' ? args.maxHistoryPerEntry : undefined
  }), { unlocked: true });

handle('keyping:check', (args: { pwd?: unknown }) => {
  const pwd = typeof args?.pwd === 'string' ? args.pwd : '';
  return checkPasswordBetter(pwd);
}, { unlocked: true, whenLocked: () => ({ level: 'ok', reasons: [], codes: [] }) });

handle('keyping:save', async (args: any) => {
  // El núcleo valida el secreto según el tipo (contraseña, API key, nota o documento).
  const entry = await addPasswordToVault(args?.pwd, metaFrom(args));
  return toPublic(entry);
}, { unlocked: true });

handle('keyping:list', async () => {
  const entries = await getVaultEntries();
  return entries.filter(e => e.active !== false).map(e => toPublic(e));
}, { unlocked: true, whenLocked: () => [] });

// Las copias se encadenan: el proceso auxiliar de Windows tarda unos instantes y dos copias
// seguidas no deben terminar en orden inverso.
let clipboardQueue: Promise<unknown> = Promise.resolve();

function copySensitiveText(text: string): Promise<void> {
  const run = clipboardQueue.then(async () => {
    const excluded = isWindows && await writeSecretToWindowsClipboard(text);
    if (!excluded) {
      if (isWindows) console.warn('[main] clipboard exclusion unavailable, using plain copy');
      await clipboard.writeText(text);
    }
    clipboardSessionManager.startSession(text, CLIPBOARD_TTL_MS);
  });
  clipboardQueue = run.catch(() => undefined);
  return run;
}

handle('keyping:copy', async (args: unknown) => {
  const secret = await getPasswordPlain(idArg(args));
  if (!secret) return false;
  await copySensitiveText(secret);
  return true;
}, { unlocked: true, whenLocked: () => false });

handle('keyping:copyText', async (text: unknown) => {
  if (typeof text !== 'string' || !text || text.length > 10_000) return false;
  await copySensitiveText(text);
  return true;
}, { unlocked: true, whenLocked: () => false });

handle('keyping:getPasswordHashes', () => getPasswordHashes(), { unlocked: true, whenLocked: () => [] });

handle('keyping:delete', async (args: unknown) => {
  await softDeleteEntry(idArg(args));
  return true;
}, { unlocked: true });

handle('keyping:update', async (args: any) => {
  const updated = await replacePasswordForEntry(idArg(args), args?.pwd);
  if (!updated) throw new Error('Entry not found');
  return toPublic(updated);
}, { unlocked: true });

handle('keyping:updateMeta', async (args: any) => {
  const entry = await updateEntryMeta(idArg(args), metaFrom(args));
  return toPublic(entry);
}, { unlocked: true });

handle('keyping:getPasswordHistory', async (args: unknown) => {
  const history = await getPasswordHistory(idArg(args));
  return history.map(e => toPublic(e, true));
}, { unlocked: true });

handle('keyping:restorePasswordVersion', async (args: unknown) => {
  const restored = await restorePasswordVersion(idArg(args));
  if (!restored) throw new Error('Version not found');
  return toPublic(restored, true);
}, { unlocked: true });

handle('keyping:deletePasswordVersion', (args: unknown) => deleteHistoryVersion(idArg(args)), { unlocked: true });

handle('keyping:clearPasswordHistory', (args: unknown) => deleteHistoryForEntry(idArg(args)), { unlocked: true });

handle('keyping:getPassword', (args: unknown) => getPasswordPlain(idArg(args)), { unlocked: true, whenLocked: () => null });

handle('keyping:openExternal', async (rawUrl: unknown) => {
  const href = safeExternalHref(rawUrl);
  if (!href) return false;
  try {
    await shell.openExternal(href);
    return true;
  } catch {
    console.error('[main] unable to open external url');
    return false;
  }
});

handle('keyping:exportVault', async (args?: { mode?: unknown; password?: unknown; includeHistory?: unknown }) => {
  const mode = args?.mode === 'native' ? 'native' : 'master';
  const includeHistory = args?.includeHistory !== false;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');

  if (mode === 'native') {
    const { buf, format } = await exportEncryptedVault(includeHistory);
    return { base64: buf.toString('base64'), filename: `keyping-vault-${stamp}.keyping`, format, enc: 'native' };
  }

  // La misma longitud mínima que la contraseña maestra: un archivo exportado se puede atacar sin límite de intentos.
  if (!validPassword(args?.password, 8)) throw new Error('Password required for export');
  const payload = await exportVaultWithPassword(args!.password as string, includeHistory);
  return { payload, filename: `keyping-vault-${stamp}.kpenc`, format: payload.format, enc: payload.enc };
}, { unlocked: true });

// Las entradas descifradas de un archivo de importación se quedan en el proceso principal.
// Al renderer solo llegan los metadatos para la vista previa; al confirmar, envía qué índices
// quiere y el proceso principal hace la importación con los secretos que ya tiene.
type PendingImport = { entries: ImportEntry[]; extras?: ImportExtras; source: 'encrypted' | 'plain' | 'master'; at: number };
let pendingImport: PendingImport | null = null;
const PENDING_IMPORT_TTL_MS = 30 * 60 * 1000;

function takePendingImport(): PendingImport {
  if (!pendingImport || Date.now() - pendingImport.at > PENDING_IMPORT_TTL_MS) {
    pendingImport = null;
    throw new Error('import-expired');
  }
  return pendingImport;
}

// Vista previa de una importación: solo los campos públicos conocidos (lista blanca). Antes se devolvía
// cualquier clave desconocida del archivo, y uno hostil podía llenar la interfaz de datos arbitrarios.
function previewEntry(e: ImportEntry): Record<string, unknown> {
  const src: any = e && typeof e === 'object' ? e : {};
  return toPublic({ ...src, customFields: Array.isArray(src.customFields) ? src.customFields.filter((f: any) => f && typeof f === 'object') : undefined }, true);
}

handle('keyping:parseImport', async (raw: unknown, password?: unknown) => {
  if (typeof raw !== 'string' || raw.length > MAX_IMPORT_TEXT) throw new Error('invalid-import-file');
  const parsed = await parseImportPayload(raw, validPassword(password) ? password : undefined);
  pendingImport = parsed.requiresPassword ? null : { entries: parsed.entries, extras: parsed.extras, source: parsed.source, at: Date.now() };
  return {
    source: parsed.source,
    requiresPassword: parsed.requiresPassword,
    entries: parsed.entries.map(previewEntry)
  };
}, { unlocked: true });

handle('keyping:importVault', async (args: any) => {
  const mode = args?.mode === 'overwrite' ? 'overwrite' : args?.mode === 'merge' ? 'merge' : null;
  if (!mode) throw new Error('invalid-import-mode');
  const pending = takePendingImport();

  if (mode === 'overwrite') {
    const imported = await overwriteVaultWithEntries(pending.entries, pending.extras);
    pendingImport = null;
    return { imported, overwritten: true };
  }

  const selection: unknown[] = Array.isArray(args?.selection) ? args.selection : [];
  const byId = new Map<string, ImportEntry>();
  for (const e of pending.entries) if (typeof e.id === 'string') byId.set(e.id, e);
  const now = Date.now();
  const toMerge: ImportEntry[] = [];
  const used = new Set<number>();
  for (const sel of selection) {
    const idx = Number((sel as any)?.idx);
    if (!Number.isInteger(idx) || idx < 0 || idx >= pending.entries.length || used.has(idx)) continue;
    used.add(idx);
    const head = { ...pending.entries[idx] };
    const label = (sel as any)?.label;
    if (typeof label === 'string') head.label = label.slice(0, 512);
    head.updatedAt = now;
    toMerge.push(head);
    // Versiones anteriores de esa entrada (historial) dentro del mismo archivo.
    const seen = new Set<string>(head.id ? [head.id] : []);
    let prev = typeof head.previousId === 'string' ? byId.get(head.previousId) : undefined;
    while (prev && !(prev.id && seen.has(prev.id))) {
      if (prev.id) seen.add(prev.id);
      toMerge.push(prev);
      prev = typeof prev.previousId === 'string' ? byId.get(prev.previousId) : undefined;
    }
  }
  const imported = await mergeVaultEntries(toMerge, pending.extras);
  pendingImport = null;
  return { imported, overwritten: false };
}, { unlocked: true });

/* -------------------- 2.0: campos, carpetas, plantillas, adjuntos y .env --------------------- */

function strArg(value: unknown, max = 2048): string {
  if (typeof value !== 'string' || value.length > max) throw new Error('invalid-argument');
  return value;
}

handle('keyping:field:get', (entryId: unknown, fieldId: unknown) =>
  getCustomFieldValue(asId(entryId), asId(fieldId)), { unlocked: true, whenLocked: () => null });

handle('keyping:field:copy', async (entryId: unknown, fieldId: unknown) => {
  const value = await getCustomFieldValue(asId(entryId), asId(fieldId));
  if (!value) return false;
  await copySensitiveText(value);
  return true;
}, { unlocked: true, whenLocked: () => false });

handle('keyping:folders:list', () => listFolders(), { unlocked: true, whenLocked: () => [] });
handle('keyping:folders:create', (path: unknown) => createFolder(strArg(path)), { unlocked: true });
handle('keyping:folders:move', (from: unknown, to: unknown) => moveFolder(strArg(from), strArg(to)), { unlocked: true });
handle('keyping:folders:delete', (path: unknown) => deleteFolder(strArg(path)), { unlocked: true });

handle('keyping:templates:list', () => listTemplates(), { unlocked: true, whenLocked: () => [] });
handle('keyping:templates:save', (tpl: unknown) => saveTemplate((tpl && typeof tpl === 'object' ? tpl : {}) as any), { unlocked: true });
handle('keyping:templates:delete', (id: unknown) => deleteTemplate(asId(id)), { unlocked: true });


function guessMime(name: string): string {
  const ext = path.extname(name).toLowerCase();
  const map: Record<string, string> = {
    '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
    '.webp': 'image/webp', '.bmp': 'image/bmp', '.txt': 'text/plain', '.md': 'text/plain', '.json': 'application/json',
    '.csv': 'text/csv', '.zip': 'application/zip', '.key': 'application/octet-stream', '.pem': 'application/x-pem-file'
  };
  return map[ext] || 'application/octet-stream';
}

// Elegir un archivo lo hace el proceso principal: el renderer nunca recibe rutas del disco.
handle('keyping:attachment:pick', async (entryId: unknown) => {
  const id = asId(entryId);
  if (!win) return { added: [], rejected: [] };
  const res = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] });
  if (res.canceled) return { added: [], rejected: [] };
  const added: unknown[] = [];
  const rejected: { name: string; reason: string }[] = [];
  for (const file of res.filePaths.slice(0, 20)) {
    const name = path.basename(file);
    try {
      const stat = await fs.promises.stat(file);
      if (!stat.isFile()) throw new Error('attachment-invalid');
      if (stat.size > MAX_ATTACHMENT_BYTES) throw new Error('attachment-too-large');
      const data = await fs.promises.readFile(file);
      added.push(await addAttachment(id, { name, mime: guessMime(name), dataBase64: data.toString('base64') }));
      data.fill(0);
    } catch (err: any) {
      rejected.push({ name, reason: typeof err?.message === 'string' && err.message.startsWith('attachment-') ? err.message : 'attachment-invalid' });
    }
  }
  return { added, rejected };
}, { unlocked: true });

// Arrastrar y soltar: el renderer lee el archivo y envía su contenido (con el mismo límite).
handle('keyping:attachment:addData', async (entryId: unknown, input: any) => {
  const name = strArg(input?.name, 255);
  const dataBase64 = strArg(input?.dataBase64, Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + 4);
  return addAttachment(asId(entryId), { name, mime: typeof input?.mime === 'string' && input.mime ? input.mime : guessMime(name), dataBase64 });
}, { unlocked: true });

handle('keyping:attachment:save', async (entryId: unknown, attachmentId: unknown) => {
  const found = await getAttachmentData(asId(entryId), asId(attachmentId));
  if (!found || !win) return false;
  // Solo un nombre de archivo: un adjunto importado no puede proponer una ruta (p. ej. la carpeta de inicio).
  const res = await dialog.showSaveDialog(win, { defaultPath: path.basename(safeFileName(found.meta.name) || 'archivo') });
  if (res.canceled || !res.filePath) return false;
  const buf = Buffer.from(found.dataBase64, 'base64');
  await fs.promises.writeFile(res.filePath, buf, { mode: 0o600 });
  buf.fill(0);
  return true;
}, { unlocked: true, whenLocked: () => false });

// Vista previa solo de imágenes y texto (como data: URL o texto); el resto se guarda en disco.
handle('keyping:attachment:preview', async (entryId: unknown, attachmentId: unknown) => {
  const found = await getAttachmentData(asId(entryId), asId(attachmentId));
  if (!found || !ATTACHMENT_PREVIEW_MIME.test(found.meta.mime)) return null;
  if (found.meta.mime === 'text/plain') {
    return { kind: 'text', text: Buffer.from(found.dataBase64, 'base64').toString('utf8') };
  }
  return { kind: 'image', dataUrl: `data:${found.meta.mime};base64,${found.dataBase64}` };
}, { unlocked: true, whenLocked: () => null });

handle('keyping:attachment:rename', (entryId: unknown, attachmentId: unknown, name: unknown) =>
  renameAttachment(asId(entryId), asId(attachmentId), strArg(name, 255)), { unlocked: true });
handle('keyping:attachment:remove', (entryId: unknown, attachmentId: unknown) =>
  removeAttachment(asId(entryId), asId(attachmentId)), { unlocked: true });
handle('keyping:attachment:usage', () => getAttachmentUsage(), { unlocked: true });

// «Copiar carpeta como .env»: pide de nuevo la contraseña maestra porque saca muchas claves de golpe.
function verifyMasterForEnv(password: unknown): Promise<void> {
  return serialAuth(async () => {
    if (!validPassword(password)) throw new Error('env-password-required');
    if (attempts.isCoolingDown()) throw new Error('env-cooldown');
    const key = await verifyPasswordAndDeriveKey(password);
    if (!key) {
      attempts.recordFailure();
      throw new Error('env-wrong-password');
    }
    key.fill(0);
  });
}

// Ámbito del .env: carpeta (texto, como en la 2.0) o { project, environment } (2.1).
function envScopeArg(value: unknown): EnvScope | string {
  if (typeof value === 'string') return strArg(value);
  if (!value || typeof value !== 'object') throw new Error('invalid-argument');
  const v = value as Record<string, unknown>;
  const out: EnvScope = {};
  if (v['project'] !== undefined) out.project = strArg(v['project'], 64);
  if (v['folder'] !== undefined) out.folder = strArg(v['folder']);
  if (v['environment'] !== undefined) out.environment = strArg(v['environment'], 64);
  return out;
}

function envHeader(scope: EnvScope | string): string {
  if (typeof scope === 'string') return `KeyPing · ${scope || '/'}`;
  if (scope.project) return `KeyPing · ${scope.project}${scope.environment ? ` · ${scope.environment}` : ''}`;
  return `KeyPing · ${scope.folder || '/'}`;
}

// Resumen sin valores: qué variables saldrían (para mostrarlo antes de pedir la contraseña).
handle('keyping:env:preview', async (scope: unknown) => {
  const block = await getEnvBlock(envScopeArg(scope));
  return { names: block.names, duplicates: block.duplicates, skipped: block.skipped };
}, { unlocked: true });

handle('keyping:env:copy', async (scope: unknown, password: unknown) => {
  await verifyMasterForEnv(password);
  const s = envScopeArg(scope);
  const block = await getEnvBlock(s, envHeader(s));
  if (!block.count) return { count: 0 };
  await copySensitiveText(block.text);
  return { count: block.count, duplicates: block.duplicates };
}, { unlocked: true });

handle('keyping:env:save', async (scope: unknown, password: unknown) => {
  await verifyMasterForEnv(password);
  const s = envScopeArg(scope);
  const block = await getEnvBlock(s, envHeader(s));
  if (!block.count || !win) return { count: 0, saved: false };
  const res = await dialog.showSaveDialog(win, { defaultPath: '.env', showHiddenFiles: true } as any);
  if (res.canceled || !res.filePath) return { count: block.count, saved: false };
  await fs.promises.writeFile(res.filePath, block.text, { mode: 0o600 });
  return { count: block.count, saved: true, duplicates: block.duplicates };
}, { unlocked: true });

// 2.1: juntar entradas en una ficha de servicio (con copia de la bóveda antes).
handle('keyping:service:merge', (ids: unknown, opts: unknown) => {
  if (!Array.isArray(ids) || ids.length < 2 || ids.length > 200) throw new Error('invalid-argument');
  const o = opts && typeof opts === 'object' ? opts as Record<string, unknown> : {};
  const projects = Array.isArray(o['projects']) ? o['projects'].slice(0, 20).map(p => strArg(p, 64)) : undefined;
  return mergeEntriesIntoService(ids.map(asId), { label: o['label'] === undefined ? undefined : strArg(o['label'], 512), projects });
}, { unlocked: true });

// 2.1: importar un .env. El plan no lleva valores; el texto se lee de nuevo al aplicar.
const MAX_ENV_TEXT = 512 * 1024;
function envImportOpts(value: unknown): EnvImportOptions {
  const o = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const out: EnvImportOptions = {};
  if (o['project'] !== undefined) out.project = strArg(o['project'], 64);
  if (o['environment'] !== undefined) out.environment = strArg(o['environment'], 64);
  if (o['targets'] && typeof o['targets'] === 'object') {
    const targets: Record<number, string> = {};
    for (const [line, target] of Object.entries(o['targets'] as Record<string, unknown>).slice(0, 2000)) {
      const n = Number(line);
      if (Number.isInteger(n) && n > 0) targets[n] = strArg(target, 160);
    }
    out.targets = targets;
  }
  return out;
}
handle('keyping:envImport:preview', (text: unknown, opts: unknown) =>
  getEnvImportPlan(strArg(text, MAX_ENV_TEXT), envImportOpts(opts)), { unlocked: true });
handle('keyping:envImport:apply', (text: unknown, opts: unknown) =>
  importEnvText(strArg(text, MAX_ENV_TEXT), envImportOpts(opts)), { unlocked: true });

handle('window:minimize', () => { win?.minimize(); });
handle('window:maximize', () => {
  if (win?.isMaximized()) win.unmaximize();
  else win?.maximize();
});
handle('window:close', () => { win?.close(); });

/* -------------------- Conexión con Claude (MCP de estructura, 2.1) --------------------- */
// Apagada por defecto. Claude ve y ordena la estructura (nunca valores) por un socket local o una tubería con
// nombre, sin red; cada cambio lo aprueba la persona en un cuadro de diálogo de KeyPing.

let mcpHost: McpHost | null = null;
let mcpError = '';
let mcpLang: 'es' | 'en' = app.getLocale().toLowerCase().startsWith('es') ? 'es' : 'en';
let mcpConfirmQueue: Promise<unknown> = Promise.resolve();

const MCP_TEXT = {
  es: {
    title: 'Claude quiere cambiar tu bóveda',
    allow: 'Permitir',
    deny: 'No permitir',
    detail: 'Claude solo ve nombres y estructura, nunca valores. Si no lo has pedido tú, pulsa «No permitir».',
    move: (s: string, n: number) => `Mover ${n} ficha(s) a «${s || 'Sin carpeta'}»`,
    'projects-add': (s: string, n: number) => `Añadir el proyecto «${s}» a ${n} ficha(s)`,
    'projects-remove': (s: string, n: number) => `Quitar el proyecto «${s}» de ${n} ficha(s)`,
    'projects-replace': (s: string, n: number) => `Dejar solo el proyecto «${s}» en ${n} ficha(s)`,
    rename: (s: string) => `Renombrar a «${s}»`,
    merge: (s: string, n: number) => `Juntar ${n} elementos en la ficha «${s}» (antes se hace una copia de la bóveda)`,
    credential: (s: string) => `Cambiar los datos de una credencial (no su valor): ${s}`,
    create: (s: string, n: number) => `Crear ${n} ficha(s) vacías con ${s} credencial(es) sin valor (los valores los pones tú al editar)`,
    more: (n: number, total: number) => `… y ${n} más que no caben aquí (${total} en total). Si no sabes cuáles son, pulsa «No permitir».`
  },
  en: {
    title: 'Claude wants to change your vault',
    allow: 'Allow',
    deny: 'Don\'t allow',
    detail: 'Claude only sees names and structure, never values. If you did not ask for this, choose "Don\'t allow".',
    move: (s: string, n: number) => `Move ${n} card(s) to "${s || 'No folder'}"`,
    'projects-add': (s: string, n: number) => `Add project "${s}" to ${n} card(s)`,
    'projects-remove': (s: string, n: number) => `Remove project "${s}" from ${n} card(s)`,
    'projects-replace': (s: string, n: number) => `Keep only project "${s}" on ${n} card(s)`,
    rename: (s: string) => `Rename to "${s}"`,
    merge: (s: string, n: number) => `Merge ${n} items into the card "${s}" (the vault is backed up first)`,
    credential: (s: string) => `Change a credential's details (not its value): ${s}`,
    create: (s: string, n: number) => `Create ${n} empty card(s) with ${s} credential(s) and no values (you add the values when editing)`,
    more: (n: number, total: number) => `… and ${n} more that do not fit here (${total} in total). If you do not know which, choose "Don't allow".`
  }
} as const;

// Tope de cuadros en espera y de cuadros por minuto: un cliente (o un modelo engañado por un texto de la
// bóveda) no puede bombardear con confirmaciones hasta que alguien pulse «Permitir» por cansancio.
const MCP_MAX_PENDING_CONFIRMS = 3;
const MCP_MAX_CONFIRMS_PER_MINUTE = 12;
const MCP_ITEMS_SHOWN = 40;
let mcpPendingConfirms = 0;
let mcpConfirmTimes: number[] = [];

function confirmMcpChange(change: ChangeRequest): Promise<boolean> {
  const nowMs = Date.now();
  mcpConfirmTimes = mcpConfirmTimes.filter(t => nowMs - t < 60_000);
  if (mcpPendingConfirms >= MCP_MAX_PENDING_CONFIRMS || mcpConfirmTimes.length >= MCP_MAX_CONFIRMS_PER_MINUTE) {
    return Promise.reject(new Error('Too many change requests are waiting for the user. Wait and ask the user before retrying.'));
  }
  mcpConfirmTimes.push(nowMs);
  mcpPendingConfirms++;
  // Un cuadro cada vez: las peticiones se ponen en cola.
  const run = async (): Promise<boolean> => {
    if (!win || win.isDestroyed() || !isUnlocked()) return false;
    const t = MCP_TEXT[mcpLang];
    const describe = (t as any)[change.action] as ((s: string, n: number) => string) | undefined;
    // Todo lo que se enseña pasa por displayText: una línea por elemento, sin caracteres de control ni de
    // dirección de escritura, para que el cuadro no pueda llevar líneas inventadas.
    const items = change.items.slice(0, MCP_ITEMS_SHOWN).map(i => `• ${displayText(i, 100)}`);
    if (change.items.length > MCP_ITEMS_SHOWN) items.push(t.more(change.items.length - MCP_ITEMS_SHOWN, change.items.length));
    change = { ...change, summary: displayText(change.summary, 300) };
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    const res = await dialog.showMessageBox(win, {
      type: 'question',
      title: t.title,
      message: describe ? describe(change.summary, change.items.length) : change.action,
      detail: `${items.join('\n')}\n\n${t.detail}`,
      buttons: [t.deny, t.allow],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    });
    return res.response === 1;
  };
  const next = mcpConfirmQueue.then(run, run).finally(() => { mcpPendingConfirms--; });
  mcpConfirmQueue = next.catch(() => false);
  return next;
}

function notifyVaultChanged(): void {
  if (win && !win.isDestroyed()) win.webContents.send('keyping:vault:changed');
}

const mcpApi: StructureApi = {
  isUnlocked: () => isUnlocked(),
  entries: () => getVaultEntries(),
  folders: () => listFolders(),
  confirm: change => confirmMcpChange(change),
  moveToFolder: async (id, folder) => { await updateEntryMeta(id, { folder }); notifyVaultChanged(); },
  setProjects: async (id, projects) => { await updateEntryMeta(id, { projects }); notifyVaultChanged(); },
  rename: async (id, label) => { await updateEntryMeta(id, { label }); notifyVaultChanged(); },
  merge: async (ids, opts) => {
    const res = await mergeEntriesIntoService(ids, opts);
    notifyVaultChanged();
    return { id: res.entry.id, merged: res.merged };
  },
  updateCredential: async (entryId, fieldId, patch) => { await updateCredentialMeta(entryId, fieldId, patch); notifyVaultChanged(); },
  // Fichas vacías: el secreto principal es '' y cada credencial llega sin valor desde newCardSpecs.
  createCards: async cards => {
    const created = await addEntriesToVault(cards.map(meta => ({ secret: '', meta })));
    notifyVaultChanged();
    return created.map(e => e.id);
  }
};

// Arranques y paradas en serie: un bloqueo que llega mientras el servidor todavía está arrancando no puede dejar
// uno escuchando sin dueño, ni una parada pendiente llevarse por delante un arranque posterior.
let mcpQueue: Promise<void> = Promise.resolve();

function startMcp(): Promise<void> {
  mcpQueue = mcpQueue.then(async () => {
    if (mcpHost?.running || !sessionUnlocked) return;
    const host = new McpHost({ dataDir: dataDir(), version: app.getVersion(), api: mcpApi });
    try {
      await host.start();
      mcpHost = host;
      mcpError = '';
    } catch (err: any) {
      await host.stop().catch(() => undefined);
      mcpError = String(err?.message || err);
      mcpHost = null;
    }
  });
  return mcpQueue;
}

function stopMcp(): Promise<void> {
  mcpQueue = mcpQueue.then(async () => {
    const host = mcpHost;
    mcpHost = null;
    mcpError = '';
    await host?.stop().catch(() => undefined);
  });
  return mcpQueue;
}

/** Configuración para Claude: el propio ejecutable de KeyPing en modo puente, por stdio. */
function mcpClientConfig() {
  const args = [MCP_BRIDGE_FLAG, '--data-dir', dataDir()];
  // Sin empaquetar, el ejecutable es Electron y necesita la carpeta de la app.
  if (!app.isPackaged) args.unshift(app.getAppPath());
  // En un AppImage, execPath es el montaje temporal (/tmp/.mount_…), que cambia en cada arranque: se usa la
  // ruta del propio .AppImage, que admite los mismos argumentos.
  const appImage = process.platform === 'linux' && app.isPackaged ? process.env['APPIMAGE'] : undefined;
  return { command: appImage || process.execPath, args, env: {} as Record<string, string> };
}

async function mcpStatus() {
  return { enabled: await getMcpEnabled(), running: !!mcpHost?.running, error: mcpError || undefined, config: mcpClientConfig() };
}

function langArg(value: unknown): void {
  if (value === 'es' || value === 'en') mcpLang = value;
}

// Capturas de pantalla de la ventana: bloqueadas en la app instalada salvo que se permitan aquí.
handle('keyping:capture:get', async () => ({ allowed: await getAllowScreenCapture(), enforced: app.isPackaged && process.platform !== 'linux' }));
handle('keyping:capture:set', async (allow: unknown) => {
  const allowed = await setAllowScreenCapture(allow === true);
  await applyContentProtection();
  return { allowed, enforced: app.isPackaged && process.platform !== 'linux' };
}, { unlocked: true });

handle('keyping:mcp:status', async (lang: unknown) => { langArg(lang); return mcpStatus(); });
handle('keyping:mcp:set', async (enabled: unknown, lang: unknown) => {
  langArg(lang);
  const on = await setMcpEnabled(enabled === true);
  if (on) await startMcp();
  else await stopMcp();
  return mcpStatus();
}, { unlocked: true });
