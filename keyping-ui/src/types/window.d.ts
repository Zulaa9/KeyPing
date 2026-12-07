// global window typings for preload api
export {};

declare global {
  type UpdateStatus =
    | 'idle'
    | 'checking'
    | 'available'
    | 'downloading'
    | 'downloaded'
    | 'upToDate'
    | 'error';

  type UpdateState = {
    status: UpdateStatus;
    currentVersion: string;
    availableVersion?: string;
    progressPercent?: number;
    transferredBytes?: number;
    totalBytes?: number;
    errorMessage?: string;
    checkedAt?: number;
  };

  type UpdatePreferences = {
    autoCheck: boolean;
    autoDownload: boolean;
    installOnQuit: boolean;
  };

  type KeypingAuthResult =
    | { ok: true; warning?: 'vault-unreadable' | 'legacy-unverified' }
    | { ok: false; reason: 'invalid' | 'cooldown' | 'auth-missing' | 'vault-unreadable' | 'newer-version' | 'error'; remainingMs?: number; dataDir?: string };

  type KeypingSetupImportResult =
    | { ok: true; imported: number; warning?: 'vault-unreadable' | 'import-failed' }
    | { ok: false; reason: 'invalid' | 'invalid-file' | 'not-portable' | 'wrong-password' | 'too-large' | 'too-short' | 'error' };

  interface Window {
    keyping?: {
      checkCandidate(pwd: string): Promise<{ level: 'ok' | 'warn' | 'danger'; reasons: string[]; codes?: { code: string; params?: Record<string, string | number> }[] }>;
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
      ): Promise<{
        id: string; createdAt: number; length: number; classMask: number;
        label?: string; loginUrl?: string; passwordChangeUrl?: string; username?: string; email?: string; folder?: string;
        iconName?: string; iconSource?: 'auto' | 'manual'; detectedService?: string;
      }>;
      listPasswords(): Promise<Array<{
        id: string; createdAt: number; length: number; classMask: number;
        label?: string; loginUrl?: string; passwordChangeUrl?: string; username?: string; email?: string; folder?: string;
        iconName?: string; iconSource?: 'auto' | 'manual'; detectedService?: string;
      }>>;
      updateMeta?(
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
      ): Promise<{
        id: string; createdAt: number; length: number; classMask: number;
        label?: string; loginUrl?: string; passwordChangeUrl?: string; username?: string; email?: string; folder?: string;
        iconName?: string; iconSource?: 'auto' | 'manual'; detectedService?: string;
      }>;
      getUpdateState?(): Promise<UpdateState>;
      getUpdatePreferences?(): Promise<UpdatePreferences>;
      setUpdatePreferences?(preferences: Partial<UpdatePreferences>): Promise<UpdatePreferences>;
      checkForUpdates?(manual?: boolean): Promise<UpdateState>;
      downloadUpdate?(): Promise<UpdateState>;
      installUpdateAndRestart?(): Promise<boolean>;
      postponeUpdate?(): Promise<UpdateState>;
      onUpdateState?(listener: (payload: UpdateState) => void): (() => void) | void;
      ping?(): Promise<string>;
      hasVault?(): Promise<boolean>;
      authUnlock?(password: string, legacyCheck?: { salt: string; check: string; iterations: number } | null): Promise<KeypingAuthResult | boolean>;
      authSetup?(password: string): Promise<KeypingAuthResult | boolean>;
      authSetupFromImport?(raw: string, password: string): Promise<KeypingSetupImportResult>;
      authChange?(current: string, next: string): Promise<KeypingAuthResult>;
      setAttemptPolicy?(policy: { freeAttempts: number; baseDelayMs: number; growthFactor: number }): Promise<unknown>;
      onSessionLocked?(listener: () => void): () => void;
      authVerify?(password: string): Promise<boolean>;
      sessionLock?(): Promise<void>;
      getMainCooldown?(): Promise<{ failedAttempts: number; nextUnlockAt: number; remainingMs: number }>;
      getPassword?(id: string): Promise<string | null>;
      copyText?(text: string): Promise<boolean>;
      getPasswordHashes?(): Promise<Array<{ id: string; hash: string }>>;
    };
  }
}
