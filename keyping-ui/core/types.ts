// Tipos de dominio del vault de KeyPing (núcleo compartido escritorio/móvil).

/**
 * Tipo de elemento (2.0). Sin `kind` = contraseña (bóvedas 1.x). `service` (2.1) es una ficha de
 * servicio: acceso opcional (contraseña en `secret`, usuario, correo) y varias credenciales en
 * `customFields`.
 */
export type EntryKind = 'password' | 'apiKey' | 'note' | 'document' | 'service';

/** Campo personalizado: texto visible, enlace que se abre o valor oculto que se copia como un secreto. */
export type CustomFieldType = 'text' | 'url' | 'hidden';
/** Qué es una credencial (solo para mostrarla y buscarla; no cambia cómo se guarda). */
export type CredentialRole = 'apiKey' | 'token' | 'secret' | 'password' | 'id' | 'other';
/**
 * Campo personalizado / credencial. Los datos opcionales de credencial (2.1) sirven en cualquier tipo de
 * elemento: variable .env, entorno («producción», «pruebas»…), caducidad, enlace a la consola y nota.
 */
export type CustomField = {
  id: string;
  name: string;
  type: CustomFieldType;
  value: string;
  role?: CredentialRole;
  /** Nombre de variable de entorno para el .env. */
  env?: string;
  environment?: string;
  expiresAt?: number;
  /** Consola donde se crea o se rota. */
  link?: string;
  note?: string;
};

/** Metadatos de un adjunto. El contenido cifrado va en `VaultData.attachments[id]`. */
export type AttachmentMeta = { id: string; name: string; mime: string; size: number; addedAt: number; sha256: string };

/** Plantilla de elemento: tipo y campos personalizados que se crean ya puestos. */
export type TemplateField = { name: string; type: CustomFieldType; role?: CredentialRole; env?: string };
export type EntryTemplate = { id: string; name: string; kind: EntryKind; icon?: string; fields: TemplateField[]; builtIn?: boolean };

export type VaultEntry = {
  id: string;
  createdAt: number;
  updatedAt?: number;
  twoFactorEnabled?: boolean;
  length: number;
  classMask: number;
  hash: string;
  secret?: string;
  normalized?: string;
  label?: string;
  active?: boolean;
  previousId?: string;
  loginUrl?: string;
  passwordChangeUrl?: string;
  username?: string;
  email?: string;
  folder?: string;
  iconName?: string;
  iconSource?: 'auto' | 'manual';
  detectedService?: string;
  // ---- 2.0 ----
  kind?: EntryKind;
  customFields?: CustomField[];
  attachments?: AttachmentMeta[];
  tags?: string[];
  /** Fecha de caducidad (ms, inicio del día local en que caduca). */
  expiresAt?: number;
  pinned?: boolean;
  templateId?: string;
  /** Nombre de variable de entorno del secreto principal (para «Copiar como .env»). */
  envName?: string;
  // ---- 2.1 ----
  /** Proyectos a los que sirve («Nemulo», «Asistente»…). Una ficha puede servir a varios. */
  projects?: string[];
  /** Entorno del secreto principal (API key con variable .env). */
  environment?: string;
};

export type VaultData = {
  entries: VaultEntry[];
  hashVersion?: string; // 'hmac-sha256-v1' when hashes are keyed HMAC; absent = legacy SHA-256
  /** 2 desde KeyPing 2.0. Ausente = bóveda 1.x. */
  schemaVersion?: number;
  /** Rutas de carpetas creadas explícitamente (también vacías). */
  folders?: string[];
  /** Plantillas creadas por la persona (las de serie no se guardan). */
  templates?: EntryTemplate[];
  /** Contenido de los adjuntos en base64, por id. Va cifrado con el resto de la bóveda. */
  attachments?: Record<string, string>;
  /**
   * Valor aleatorio que cambia cada vez que se enciende o apaga un ajuste sellado (la conexión con Claude).
   * Al ir dentro de la bóveda cifrada, restaurar un keyping-settings.json antiguo ya no vuelve a encenderlo.
   */
  settingsNonce?: string;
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
