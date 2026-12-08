import { contextBridge, ipcRenderer } from 'electron';
import { UpdatePreferences, UpdateState } from './updates/types';

// API segura expuesta al renderer (contextIsolation=true).
// Todo acceso a filesystem/IPC pasa por este puente tipado.
contextBridge.exposeInMainWorld('keyping', {
  platform: process.platform,
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  maximizeWindow: () => ipcRenderer.invoke('window:maximize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),

  ping: () => ipcRenderer.invoke('keyping:ping'),
  hasVault: () => ipcRenderer.invoke('keyping:hasVault'),
  checkVaultIntegrity: () => ipcRenderer.invoke('keyping:vaultIntegrity'),
  getHistorySettings: () => ipcRenderer.invoke('keyping:getHistorySettings'),
  updateHistorySettings: (maxHistoryPerEntry: number) =>
    ipcRenderer.invoke('keyping:updateHistorySettings', maxHistoryPerEntry),
  compactVault: (keepOnlyCurrent?: boolean, maxHistoryPerEntry?: number) =>
    ipcRenderer.invoke('keyping:compactVault', { keepOnlyCurrent, maxHistoryPerEntry }),
  getPasswordHistory: (id: string) =>
    ipcRenderer.invoke('keyping:getPasswordHistory', { id }),
  restorePasswordVersion: (id: string) =>
    ipcRenderer.invoke('keyping:restorePasswordVersion', { id }),
  deletePasswordVersion: (id: string) =>
    ipcRenderer.invoke('keyping:deletePasswordVersion', { id }),
  clearPasswordHistory: (id: string) =>
    ipcRenderer.invoke('keyping:clearPasswordHistory', { id }),

  checkCandidate: (pwd: string) =>
    ipcRenderer.invoke('keyping:check', { pwd }),

  savePassword: (
    pwd: string,
    label?: string,
    loginUrl?: string,
    passwordChangeUrl?: string,
    username?: string,
    email?: string,
    folder?: string,
    twoFactorEnabled?: boolean,
    iconName?: string,
    iconSource?: 'auto' | 'manual',
    detectedService?: string
  ) =>
    ipcRenderer.invoke('keyping:save', {
      pwd,
      label,
      loginUrl,
      passwordChangeUrl,
      username,
      email,
      folder,
      twoFactorEnabled,
      iconName,
      iconSource,
      detectedService
    }),

  listPasswords: () =>
    ipcRenderer.invoke('keyping:list'),

  copyPassword: (id: string) =>
    ipcRenderer.invoke('keyping:copy', { id }),

  copyText: (text: string) =>
    ipcRenderer.invoke('keyping:copyText', text),

  getPasswordHashes: () =>
    ipcRenderer.invoke('keyping:getPasswordHashes'),

  deletePassword: (id: string) =>
    ipcRenderer.invoke('keyping:delete', { id }),

  updatePassword: (id: string, pwd: string) =>
    ipcRenderer.invoke('keyping:update', { id, pwd }),

  updateMeta: (
    id: string,
    label: string,
    loginUrl: string,
    passwordChangeUrl: string,
    username?: string,
    email?: string,
    folder?: string,
    twoFactorEnabled?: boolean,
    iconName?: string,
    iconSource?: 'auto' | 'manual',
    detectedService?: string
  ) =>
    ipcRenderer.invoke('keyping:updateMeta', {
      id,
      label,
      loginUrl,
      passwordChangeUrl,
      username,
      email,
      folder,
      twoFactorEnabled,
      iconName,
      iconSource,
      detectedService
    }),

  // ---- 2.0 ----
  // Alta y edición con objeto (tipo, campos personalizados, etiquetas, caducidad...).
  createEntry: (secret: string, meta: Record<string, unknown>) =>
    ipcRenderer.invoke('keyping:save', { ...meta, pwd: secret }),
  updateEntry: (id: string, meta: Record<string, unknown>) =>
    ipcRenderer.invoke('keyping:updateMeta', { ...meta, id }),
  getFieldValue: (entryId: string, fieldId: string) => ipcRenderer.invoke('keyping:field:get', entryId, fieldId),
  copyField: (entryId: string, fieldId: string) => ipcRenderer.invoke('keyping:field:copy', entryId, fieldId),
  listFolders: () => ipcRenderer.invoke('keyping:folders:list'),
  createFolder: (path: string) => ipcRenderer.invoke('keyping:folders:create', path),
  moveFolder: (from: string, to: string) => ipcRenderer.invoke('keyping:folders:move', from, to),
  deleteFolder: (path: string) => ipcRenderer.invoke('keyping:folders:delete', path),
  listTemplates: () => ipcRenderer.invoke('keyping:templates:list'),
  saveTemplate: (tpl: unknown) => ipcRenderer.invoke('keyping:templates:save', tpl),
  deleteTemplate: (id: string) => ipcRenderer.invoke('keyping:templates:delete', id),
  pickAttachments: (entryId: string) => ipcRenderer.invoke('keyping:attachment:pick', entryId),
  addAttachmentData: (entryId: string, input: { name: string; mime?: string; dataBase64: string }) =>
    ipcRenderer.invoke('keyping:attachment:addData', entryId, input),
  saveAttachment: (entryId: string, attachmentId: string) => ipcRenderer.invoke('keyping:attachment:save', entryId, attachmentId),
  previewAttachment: (entryId: string, attachmentId: string) => ipcRenderer.invoke('keyping:attachment:preview', entryId, attachmentId),
  renameAttachment: (entryId: string, attachmentId: string, name: string) =>
    ipcRenderer.invoke('keyping:attachment:rename', entryId, attachmentId, name),
  removeAttachment: (entryId: string, attachmentId: string) => ipcRenderer.invoke('keyping:attachment:remove', entryId, attachmentId),
  getAttachmentUsage: () => ipcRenderer.invoke('keyping:attachment:usage'),
  previewEnv: (scope: unknown) => ipcRenderer.invoke('keyping:env:preview', scope),
  copyEnv: (scope: unknown, password: string) => ipcRenderer.invoke('keyping:env:copy', scope, password),
  saveEnv: (scope: unknown, password: string) => ipcRenderer.invoke('keyping:env:save', scope, password),
  mergeIntoService: (ids: string[], opts: unknown) => ipcRenderer.invoke('keyping:service:merge', ids, opts),
  envImportPreview: (text: string, opts: unknown) => ipcRenderer.invoke('keyping:envImport:preview', text, opts),
  envImportApply: (text: string, opts: unknown) => ipcRenderer.invoke('keyping:envImport:apply', text, opts),

  // Auth: password verified in main process, session key derived there.
  authUnlock: (password: string, legacyCheck?: { salt: string; check: string; iterations: number } | null) =>
    ipcRenderer.invoke('keyping:auth:unlock', password, legacyCheck ?? null),
  authSetup: (password: string) => ipcRenderer.invoke('keyping:auth:setup', password),
  // Primera ejecución: crea la bóveda con la contraseña de un archivo .kpenc y lo importa entero.
  authSetupFromImport: (raw: string, password: string) =>
    ipcRenderer.invoke('keyping:auth:setupFromImport', raw, password),
  authChange: (current: string, next: string) => ipcRenderer.invoke('keyping:auth:change', current, next),
  setAttemptPolicy: (policy: { freeAttempts: number; baseDelayMs: number; growthFactor: number }) =>
    ipcRenderer.invoke('keyping:auth:setPolicy', policy),
  onSessionLocked: (listener: () => void): (() => void) => {
    const wrapped = () => listener();
    ipcRenderer.on('keyping:session:locked', wrapped);
    return () => ipcRenderer.removeListener('keyping:session:locked', wrapped);
  },
  /** 2.1: la conexión con Claude cambió la bóveda (con permiso de la persona). */
  onVaultChanged: (listener: () => void): (() => void) => {
    const wrapped = () => listener();
    ipcRenderer.on('keyping:vault:changed', wrapped);
    return () => ipcRenderer.removeListener('keyping:vault:changed', wrapped);
  },
  captureStatus: () => ipcRenderer.invoke('keyping:capture:get'),
  setCaptureAllowed: (allow: boolean) => ipcRenderer.invoke('keyping:capture:set', allow),
  mcpStatus: (lang?: string) => ipcRenderer.invoke('keyping:mcp:status', lang),
  mcpSet: (enabled: boolean, lang?: string) => ipcRenderer.invoke('keyping:mcp:set', enabled, lang),
  authVerify: (password: string) => ipcRenderer.invoke('keyping:auth:verify', password),
  sessionLock: () => ipcRenderer.invoke('keyping:session:lock'),

  getMainCooldown: () => ipcRenderer.invoke('keyping:auth:getCooldown'),

  getPassword: (id: string) =>
    ipcRenderer.invoke('keyping:getPassword', { id }),

  openExternal: (url: string) =>
    ipcRenderer.invoke('keyping:openExternal', url),

  exportVault: (mode?: 'native' | 'master', password?: string, includeHistory?: boolean) =>
    ipcRenderer.invoke('keyping:exportVault', { mode, password, includeHistory }),

  parseImport: (raw: string, password?: string) =>
    ipcRenderer.invoke('keyping:parseImport', raw, password),

  // Importa lo último analizado con parseImport (los secretos nunca pasan por el renderer).
  importVault: (mode: 'overwrite' | 'merge', selection?: { idx: number; label?: string }[]) =>
    ipcRenderer.invoke('keyping:importVault', { mode, selection: selection ?? [] }),

  getUpdateState: (): Promise<UpdateState> =>
    ipcRenderer.invoke('keyping:update:getState'),

  getUpdatePreferences: (): Promise<UpdatePreferences> =>
    ipcRenderer.invoke('keyping:update:getPreferences'),

  setUpdatePreferences: (preferences: Partial<UpdatePreferences>): Promise<UpdatePreferences> =>
    ipcRenderer.invoke('keyping:update:setPreferences', preferences),

  checkForUpdates: (manual: boolean = true): Promise<UpdateState> =>
    ipcRenderer.invoke('keyping:update:check', manual !== false),

  downloadUpdate: (): Promise<UpdateState> =>
    ipcRenderer.invoke('keyping:update:download'),

  installUpdateAndRestart: (): Promise<boolean> =>
    ipcRenderer.invoke('keyping:update:install'),

  postponeUpdate: (): Promise<UpdateState> =>
    ipcRenderer.invoke('keyping:update:postpone'),

  onUpdateState: (listener: (payload: UpdateState) => void): (() => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: UpdateState) => listener(payload);
    ipcRenderer.on('keyping:update:state', wrapped);
    return () => ipcRenderer.removeListener('keyping:update:state', wrapped);
  }
});
