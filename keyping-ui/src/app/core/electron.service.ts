import { Injectable } from '@angular/core';

export type CheckLevel = 'ok' | 'warn' | 'danger';

export type CheckResult = {
  level: CheckLevel;
  reasons: string[];
  codes?: { code: string; params?: Record<string, string | number> }[];
};

export type VaultImportEntry = {
  id?: string;
  label?: string;
  loginUrl?: string;
  passwordChangeUrl?: string;
  username?: string;
  email?: string;
  folder?: string;
  twoFactorEnabled?: boolean;
  iconName?: string;
  iconSource?: 'auto' | 'manual';
  detectedService?: string;
  password?: string;
  secret?: string;
  createdAt?: number;
  updatedAt?: number;
};

export type VaultImportPreview = {
  entries: VaultImportEntry[];
  source: 'encrypted' | 'plain' | 'master';
  requiresPassword?: boolean;
  masterPayload?: any;
};

export type EntryKind = 'password' | 'apiKey' | 'note' | 'document' | 'service';
export type CustomFieldType = 'text' | 'url' | 'hidden';
export type CredentialRole = 'apiKey' | 'token' | 'secret' | 'password' | 'id' | 'other';
/** Datos de credencial (2.1) de un campo: sirven en cualquier tipo de elemento. */
export type CredentialExtras = {
  role?: CredentialRole;
  env?: string;
  environment?: string;
  expiresAt?: number;
  link?: string;
  note?: string;
};
/** En la lista, los campos ocultos llegan sin valor (solo su longitud). */
export type PublicCustomField = { id: string; name: string; type: CustomFieldType; value?: string; length?: number } & CredentialExtras;
export type CustomFieldInput = { id?: string; name: string; type: CustomFieldType; value: string } & CredentialExtras;
export type AttachmentMeta = { id: string; name: string; mime: string; size: number; addedAt: number; sha256: string };
export type TemplateField = { name: string; type: CustomFieldType; role?: CredentialRole; env?: string };
export type EntryTemplate = { id: string; name: string; kind: EntryKind; icon?: string; fields: TemplateField[]; builtIn?: boolean };

/** Metadatos editables de una entrada 2.0 (se envían como objeto). */
export type EntryMetaPatch = {
  label?: string;
  loginUrl?: string;
  passwordChangeUrl?: string;
  username?: string;
  email?: string;
  folder?: string;
  twoFactorEnabled?: boolean;
  iconName?: string;
  iconSource?: 'auto' | 'manual';
  detectedService?: string;
  kind?: EntryKind;
  customFields?: CustomFieldInput[];
  tags?: string[];
  expiresAt?: number | null;
  pinned?: boolean;
  templateId?: string | null;
  envName?: string | null;
  projects?: string[];
  environment?: string | null;
};

export type PasswordMeta = {
  id: string;
  kind?: EntryKind;
  customFields?: PublicCustomField[];
  attachments?: AttachmentMeta[];
  tags?: string[];
  expiresAt?: number;
  pinned?: boolean;
  templateId?: string;
  envName?: string;
  projects?: string[];
  environment?: string;
  createdAt: number;
  updatedAt?: number;
  twoFactorEnabled?: boolean;
  folder?: string;
  length: number;
  classMask: number;
  label?: string;
  loginUrl?: string;
  passwordChangeUrl?: string;
  username?: string;
  email?: string;
  iconName?: string;
  iconSource?: 'auto' | 'manual';
  detectedService?: string;
  active?: boolean;
  previousId?: string;
};

export type VaultIntegrityIssueCode =
  | 'missing-file'
  | 'read-error'
  | 'invalid-header'
  | 'decrypt-failed'
  | 'invalid-json'
  | 'invalid-structure'
  | 'implausible-timestamps'
  | 'attachment-missing';

export type VaultIntegrityIssue = {
  code: VaultIntegrityIssueCode;
  count?: number;
  detail?: string;
};

export type VaultIntegrityStatus = 'ok' | 'warn' | 'error';

export type VaultIntegrityReport = {
  status: VaultIntegrityStatus;
  fileExists: boolean;
  issues: VaultIntegrityIssue[];
  entries?: number;
  checkedAt: number;
};

export type PasswordHistoryEntry = PasswordMeta;

type KeypingApi = {
  // Contrato del bridge expuesto por preload (`window.keyping`).
  platform: string;
  minimizeWindow(): Promise<void>;
  maximizeWindow(): Promise<void>;
  closeWindow(): Promise<void>;

  checkCandidate(pwd: string): Promise<CheckResult>;
  savePassword(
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
  ): Promise<PasswordMeta>;
  listPasswords(): Promise<PasswordMeta[]>;
  copyPassword(id: string): Promise<boolean>;
  deletePassword(id: string): Promise<boolean>;
  updatePassword(id: string, pwd: string): Promise<PasswordMeta>;
  updateMeta(
    id: string,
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
  ): Promise<PasswordMeta>;
  copySecure?(text: string, ttlMs?: number): Promise<boolean>;
  getPassword(id: string): Promise<string | null>;
  openExternal(url: string): Promise<boolean>;
  exportVault(mode?: 'native' | 'master', password?: string, includeHistory?: boolean): Promise<{ base64?: string; payload?: any; filename: string; format: string; enc: string }>;
  parseImport(raw: string, password?: string): Promise<VaultImportPreview>;
  importVault(mode: 'overwrite' | 'merge', selection?: { idx: number; label?: string }[]): Promise<{ imported: number; overwritten: boolean }>;
  getPasswordHistory(id: string): Promise<PasswordHistoryEntry[]>;
  restorePasswordVersion(id: string): Promise<PasswordHistoryEntry>;
  deletePasswordVersion(id: string): Promise<boolean>;
  clearPasswordHistory(id: string): Promise<number>;
  getHistorySettings(): Promise<{ maxHistoryPerEntry: number }>;
  updateHistorySettings(maxHistoryPerEntry: number): Promise<{ maxHistoryPerEntry: number }>;
  compactVault(keepOnlyCurrent?: boolean, maxHistoryPerEntry?: number): Promise<{ removed: number; kept: number; chains: number }>;
  checkVaultIntegrity(): Promise<VaultIntegrityReport>;
  ping?(): Promise<string>;
  // 2.0
  createEntry(secret: string, meta: EntryMetaPatch): Promise<PasswordMeta>;
  updateEntry(id: string, meta: EntryMetaPatch): Promise<PasswordMeta>;
  getFieldValue(entryId: string, fieldId: string): Promise<string | null>;
  copyField(entryId: string, fieldId: string): Promise<boolean>;
  listFolders(): Promise<string[]>;
  createFolder(path: string): Promise<string>;
  moveFolder(from: string, to: string): Promise<{ entries: number; folders: number }>;
  deleteFolder(path: string): Promise<{ entries: number; folders: number }>;
  listTemplates(): Promise<EntryTemplate[]>;
  saveTemplate(tpl: Partial<EntryTemplate>): Promise<EntryTemplate>;
  deleteTemplate(id: string): Promise<boolean>;
  pickAttachments(entryId: string): Promise<{ added: AttachmentMeta[]; rejected: { name: string; reason: string }[] }>;
  addAttachmentData(entryId: string, input: { name: string; mime?: string; dataBase64: string }): Promise<AttachmentMeta>;
  saveAttachment(entryId: string, attachmentId: string): Promise<boolean>;
  previewAttachment(entryId: string, attachmentId: string): Promise<{ kind: 'image'; dataUrl: string } | { kind: 'text'; text: string } | null>;
  renameAttachment(entryId: string, attachmentId: string, name: string): Promise<boolean>;
  removeAttachment(entryId: string, attachmentId: string): Promise<boolean>;
  getAttachmentUsage(): Promise<{ used: number; limit: number; perFile: number }>;
  previewEnv(scope: EnvScope | string): Promise<{ names: string[]; duplicates: string[]; skipped?: string[] }>;
  copyEnv(scope: EnvScope | string, password: string): Promise<{ count: number; duplicates?: string[] }>;
  saveEnv(scope: EnvScope | string, password: string): Promise<{ count: number; saved: boolean; duplicates?: string[] }>;
  mergeIntoService?(ids: string[], opts: { label?: string; projects?: string[] }): Promise<{ entry: PasswordMeta; merged: number; fields: number; attachments: number }>;
  envImportPreview?(text: string, opts: EnvImportOptions): Promise<EnvImportPlan>;
  envImportApply?(text: string, opts: EnvImportOptions): Promise<EnvImportResult>;
  onVaultChanged?(listener: () => void): () => void;
  captureStatus?(): Promise<{ allowed: boolean; enforced: boolean }>;
  setCaptureAllowed?(allow: boolean): Promise<{ allowed: boolean; enforced: boolean }>;
  mcpStatus?(lang?: string): Promise<McpStatus>;
  mcpSet?(enabled: boolean, lang?: string): Promise<McpStatus>;
};

/** Conexión con Claude (MCP de estructura, 2.1). */
export type McpStatus = { enabled: boolean; running: boolean; error?: string; config: { command: string; args: string[]; env: Record<string, string> } };

/** Ámbito del .env: carpeta, o proyecto y entorno (2.1). */
export type EnvScope = { folder?: string; project?: string; environment?: string };
export type EnvImportOptions = { project?: string; environment?: string; targets?: Record<number, string> };
export type EnvImportItem = {
  line: number; name: string; length: number; fieldName: string; role: CredentialRole; visible: boolean;
  serviceId: string | null; environment: string; target: string; targetLabel: string; action: 'add' | 'update' | 'same' | 'skip';
};
export type EnvImportPlan = { items: EnvImportItem[]; newFichas: string[]; empty: number };
export type EnvImportResult = { added: number; updated: number; same: number; skipped: number; linked?: number; created: string[]; fichas: string[] };

@Injectable({ providedIn: 'root' })
export class ElectronService {
  private get api(): KeypingApi | undefined {
    // Punto único de acceso al bridge para mantener el tipado centralizado.
    return (window as any).keyping as KeypingApi | undefined;
  }

  isElectron(): boolean {
    // Permite desactivar features nativas cuando se ejecuta en navegador puro.
    return !!this.api;
  }

  isLinux(): boolean {
    return this.api?.platform === 'linux';
  }

  minimizeWindow(): void {
    void this.api?.minimizeWindow();
  }

  maximizeWindow(): void {
    void this.api?.maximizeWindow();
  }

  closeWindow(): void {
    void this.api?.closeWindow();
  }

  async checkCandidate(pwd: string): Promise<CheckResult> {
    if (!this.api) throw new Error('No preload API available');
    return this.api.checkCandidate(pwd);
  }

  async savePassword(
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
  ): Promise<PasswordMeta> {
    if (!this.api) throw new Error('No preload API available');
    return this.api.savePassword(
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
    );
  }

  async listPasswords(): Promise<PasswordMeta[]> {
    if (!this.api) throw new Error('No preload API available');
    return this.api.listPasswords();
  }

  async copyPassword(id: string): Promise<boolean> {
    if (!this.api) throw new Error('No preload API available');
    return this.api.copyPassword(id);
  }

  async deletePassword(id: string): Promise<void> {
    if (!this.api) throw new Error('No preload API available');
    await this.api.deletePassword(id);
  }

  async copySecure(text: string, ttlMs = 20_000): Promise<void> {
    if (!this.api || !this.api.copySecure) {
      throw new Error('Secure clipboard API not available');
    }
    await this.api.copySecure(text, ttlMs);
  }

  async updatePassword(id: string, pwd: string): Promise<PasswordMeta> {
    if (!this.api) throw new Error('No preload API available');
    return this.api.updatePassword(id, pwd);
  }
  async updateMeta(
    id: string,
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
  ): Promise<PasswordMeta> {
    if (!this.api || !this.api.updateMeta) {
      throw new Error('No preload API available');
    }
    return this.api.updateMeta(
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
    );
  }

  async openExternal(url: string): Promise<void> {
    if (!this.api) throw new Error('No preload API available');
    await this.api.openExternal(url);
  }

  async getPassword(id: string): Promise<string | null> {
    if (!this.api) throw new Error('No preload API available');
    return this.api.getPassword(id);
  }

  async exportVault(mode: 'native' | 'master', password?: string, includeHistory?: boolean): Promise<{ base64?: string; payload?: any; filename: string; format: string; enc: string }> {
    if (!this.api || !this.api.exportVault) throw new Error('No preload API available');
    return this.api.exportVault(mode, password, includeHistory);
  }

  async parseImport(raw: string, password?: string): Promise<VaultImportPreview> {
    if (!this.api || !this.api.parseImport) throw new Error('No preload API available');
    return this.api.parseImport(raw, password);
  }

  async importVault(mode: 'overwrite' | 'merge', selection?: { idx: number; label?: string }[]): Promise<{ imported: number; overwritten: boolean }> {
    if (!this.api || !this.api.importVault) throw new Error('No preload API available');
    return this.api.importVault(mode, selection);
  }

  async getPasswordHistory(id: string): Promise<PasswordHistoryEntry[]> {
    if (!this.api || !this.api.getPasswordHistory) throw new Error('No preload API available');
    return this.api.getPasswordHistory(id);
  }

  async restorePasswordVersion(id: string): Promise<PasswordHistoryEntry> {
    if (!this.api || !this.api.restorePasswordVersion) throw new Error('No preload API available');
    return this.api.restorePasswordVersion(id);
  }

  async deletePasswordVersion(id: string): Promise<boolean> {
    if (!this.api || !this.api.deletePasswordVersion) throw new Error('No preload API available');
    return this.api.deletePasswordVersion(id);
  }

  async clearPasswordHistory(id: string): Promise<number> {
    if (!this.api || !this.api.clearPasswordHistory) throw new Error('No preload API available');
    return this.api.clearPasswordHistory(id);
  }

  async getHistorySettings(): Promise<{ maxHistoryPerEntry: number }> {
    if (!this.api || !this.api.getHistorySettings) throw new Error('No preload API available');
    return this.api.getHistorySettings();
  }

  async updateHistorySettings(maxHistoryPerEntry: number): Promise<{ maxHistoryPerEntry: number }> {
    if (!this.api || !this.api.updateHistorySettings) throw new Error('No preload API available');
    return this.api.updateHistorySettings(maxHistoryPerEntry);
  }

  async compactVault(keepOnlyCurrent?: boolean, maxHistoryPerEntry?: number): Promise<{ removed: number; kept: number; chains: number }> {
    if (!this.api || !this.api.compactVault) throw new Error('No preload API available');
    return this.api.compactVault(keepOnlyCurrent, maxHistoryPerEntry);
  }

  async getVaultIntegrity(): Promise<VaultIntegrityReport> {
    if (!this.api || !this.api.checkVaultIntegrity) throw new Error('No preload API available');
    return this.api.checkVaultIntegrity();
  }

  // ---- 2.0 ----
  private need(): KeypingApi {
    if (!this.api) throw new Error('No preload API available');
    return this.api;
  }

  createEntry(secret: string, meta: EntryMetaPatch): Promise<PasswordMeta> { return this.need().createEntry(secret, meta); }
  updateEntry(id: string, meta: EntryMetaPatch): Promise<PasswordMeta> { return this.need().updateEntry(id, meta); }
  getFieldValue(entryId: string, fieldId: string): Promise<string | null> { return this.need().getFieldValue(entryId, fieldId); }
  copyField(entryId: string, fieldId: string): Promise<boolean> { return this.need().copyField(entryId, fieldId); }
  listFolders(): Promise<string[]> { return this.api ? this.api.listFolders() : Promise.resolve([]); }
  createFolder(path: string): Promise<string> { return this.need().createFolder(path); }
  moveFolder(from: string, to: string) { return this.need().moveFolder(from, to); }
  deleteFolder(path: string) { return this.need().deleteFolder(path); }
  listTemplates(): Promise<EntryTemplate[]> { return this.api ? this.api.listTemplates() : Promise.resolve([]); }
  saveTemplate(tpl: Partial<EntryTemplate>): Promise<EntryTemplate> { return this.need().saveTemplate(tpl); }
  deleteTemplate(id: string): Promise<boolean> { return this.need().deleteTemplate(id); }
  pickAttachments(entryId: string) { return this.need().pickAttachments(entryId); }
  addAttachmentData(entryId: string, input: { name: string; mime?: string; dataBase64: string }) { return this.need().addAttachmentData(entryId, input); }
  saveAttachment(entryId: string, attachmentId: string) { return this.need().saveAttachment(entryId, attachmentId); }
  previewAttachment(entryId: string, attachmentId: string) { return this.need().previewAttachment(entryId, attachmentId); }
  renameAttachment(entryId: string, attachmentId: string, name: string) { return this.need().renameAttachment(entryId, attachmentId, name); }
  removeAttachment(entryId: string, attachmentId: string) { return this.need().removeAttachment(entryId, attachmentId); }
  getAttachmentUsage() { return this.need().getAttachmentUsage(); }
  previewEnv(scope: EnvScope | string) { return this.need().previewEnv(scope); }
  copyEnv(scope: EnvScope | string, password: string) { return this.need().copyEnv(scope, password); }
  saveEnv(scope: EnvScope | string, password: string) { return this.need().saveEnv(scope, password); }
  mergeIntoService(ids: string[], opts: { label?: string; projects?: string[] } = {}) {
    const api = this.need();
    if (!api.mergeIntoService) throw new Error('not-supported');
    return api.mergeIntoService(ids, opts);
  }
  envImportPreview(text: string, opts: EnvImportOptions = {}) {
    const api = this.need();
    if (!api.envImportPreview) throw new Error('not-supported');
    return api.envImportPreview(text, opts);
  }
  envImportApply(text: string, opts: EnvImportOptions = {}) {
    const api = this.need();
    if (!api.envImportApply) throw new Error('not-supported');
    return api.envImportApply(text, opts);
  }
  /** Capturas de pantalla de la ventana: bloqueadas por defecto en la app instalada. */
  captureStatus(): Promise<{ allowed: boolean; enforced: boolean } | null> {
    const api = this.need();
    return api.captureStatus ? api.captureStatus() : Promise.resolve(null);
  }
  setCaptureAllowed(allow: boolean): Promise<{ allowed: boolean; enforced: boolean }> {
    const api = this.need();
    if (!api.setCaptureAllowed) throw new Error('not-supported');
    return api.setCaptureAllowed(allow);
  }
  mcpStatus(lang?: string): Promise<McpStatus | null> {
    const api = this.need();
    return api.mcpStatus ? api.mcpStatus(lang) : Promise.resolve(null);
  }
  mcpSet(enabled: boolean, lang?: string): Promise<McpStatus> {
    const api = this.need();
    if (!api.mcpSet) throw new Error('not-supported');
    return api.mcpSet(enabled, lang);
  }
  /** Avisa cuando la bóveda cambia desde fuera de la ventana (Claude, con permiso). */
  onVaultChanged(listener: () => void): () => void {
    return this.api?.onVaultChanged?.(listener) ?? (() => {});
  }
}
