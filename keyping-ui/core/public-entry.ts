// Lo que sale hacia la interfaz de una entrada, igual en escritorio (main) y móvil (KeypingService):
// nunca `secret`, `hash` ni `normalized`, ni el valor de los campos ocultos (se piden uno a uno).
import type { EntryMetaInput } from './vault-model';

export const PUBLIC_FIELDS = [
  'id', 'createdAt', 'updatedAt', 'length', 'classMask', 'label', 'loginUrl', 'passwordChangeUrl',
  'username', 'email', 'folder', 'twoFactorEnabled', 'iconName', 'iconSource', 'detectedService',
  'kind', 'tags', 'expiresAt', 'pinned', 'templateId', 'envName', 'attachments', 'projects', 'environment'
] as const;

/** Datos de credencial de un campo que sí salen (nunca el valor de un campo oculto). */
const FIELD_EXTRAS = ['role', 'env', 'environment', 'expiresAt', 'link', 'note'] as const;

// Devuelve `any` a propósito: es lo que recibe la interfaz por el puente, sin tipos compartidos.
export function toPublic(e: any, withHistoryFields = false): any {
  const out: Record<string, unknown> = {};
  for (const k of PUBLIC_FIELDS) if (e[k] !== undefined) out[k] = e[k];
  if (Array.isArray(e.customFields)) out['customFields'] = publicFields(e.customFields);
  if (withHistoryFields) {
    out['active'] = e.active;
    out['previousId'] = e.previousId;
  }
  return out;
}

export function publicFields(fields: any[]): Record<string, unknown>[] {
  return fields.map(f => {
    const out: Record<string, unknown> = f?.type === 'hidden'
      ? { id: f.id, name: f.name, type: 'hidden', length: typeof f.value === 'string' ? f.value.length : 0 }
      : { id: f.id, name: f.name, type: f.type, value: f.value };
    for (const k of FIELD_EXTRAS) if (f?.[k] !== undefined) out[k] = f[k];
    return out;
  });
}

/** Copia solo los campos de metadatos admitidos (lo demás se ignora). */
export function metaFrom(args: any): EntryMetaInput {
  const a = args && typeof args === 'object' ? args : {};
  return {
    label: a.label,
    loginUrl: a.loginUrl,
    passwordChangeUrl: a.passwordChangeUrl,
    username: a.username,
    email: a.email,
    folder: a.folder,
    twoFactorEnabled: a.twoFactorEnabled,
    iconName: a.iconName,
    iconSource: a.iconSource,
    detectedService: a.detectedService,
    kind: a.kind,
    customFields: a.customFields,
    tags: a.tags,
    expiresAt: a.expiresAt,
    pinned: a.pinned,
    templateId: a.templateId,
    envName: a.envName,
    projects: a.projects,
    environment: a.environment
  };
}

/** Vista previa en la app: solo imágenes y texto; el resto se guarda en disco. */
export const ATTACHMENT_PREVIEW_MIME = /^(image\/(png|jpeg|gif|webp|bmp)|text\/plain)$/;
