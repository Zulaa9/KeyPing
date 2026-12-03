// Plantillas de serie (2.0). No se guardan en la bóveda: el nombre y los campos son claves de traducción
// que la interfaz resuelve al crear el elemento, así los campos quedan en el idioma de quien los crea.
import type { CredentialRole, EntryKind, CustomFieldType } from './types';
import { SERVICE_CATALOG } from './service-catalog';

export type BuiltInTemplate = {
  id: string;
  /** Clave de traducción del nombre. */
  nameKey: string;
  kind: EntryKind;
  icon: string;
  /** Claves de traducción de los nombres de campo (o `name` literal: términos del propio servicio). */
  fields: { nameKey?: string; name?: string; type: CustomFieldType; role?: CredentialRole; env?: string }[];
  /** Sugiere rellenar el nombre de variable de entorno. */
  env?: boolean;
  /** 2.1: nombre literal de la ficha (marca) en lugar de `nameKey`. */
  label?: string;
  loginUrl?: string;
  /** 2.1: plantilla de ficha de servicio del catálogo. */
  service?: boolean;
};

export const BUILT_IN_TEMPLATES: readonly BuiltInTemplate[] = [
  { id: 'builtin:login', nameKey: 'tpl.login', kind: 'password', icon: 'key', fields: [] },
  {
    id: 'builtin:apiKey', nameKey: 'tpl.apiKey', kind: 'apiKey', icon: 'code', env: true,
    fields: [
      { nameKey: 'tpl.field.usageUrl', type: 'url' },
      { nameKey: 'tpl.field.billingUrl', type: 'url' },
      { nameKey: 'tpl.field.docsUrl', type: 'url' }
    ]
  },
  {
    id: 'builtin:server', nameKey: 'tpl.server', kind: 'password', icon: 'server',
    fields: [
      { nameKey: 'tpl.field.host', type: 'text' },
      { nameKey: 'tpl.field.port', type: 'text' },
      { nameKey: 'tpl.field.sshKey', type: 'hidden' }
    ]
  },
  {
    id: 'builtin:database', nameKey: 'tpl.database', kind: 'password', icon: 'database',
    fields: [
      { nameKey: 'tpl.field.host', type: 'text' },
      { nameKey: 'tpl.field.port', type: 'text' },
      { nameKey: 'tpl.field.dbName', type: 'text' },
      { nameKey: 'tpl.field.connectionString', type: 'hidden' }
    ]
  },
  {
    id: 'builtin:client', nameKey: 'tpl.client', kind: 'password', icon: 'store',
    fields: [
      { nameKey: 'tpl.field.business', type: 'text' },
      { nameKey: 'tpl.field.adminUrl', type: 'url' }
    ]
  },
  { id: 'builtin:note', nameKey: 'tpl.note', kind: 'note', icon: 'note', fields: [] },
  { id: 'builtin:document', nameKey: 'tpl.document', kind: 'document', icon: 'file', fields: [] }
];

/** 2.1: fichas de servicio (una por servicio del catálogo) y una en blanco. */
export const SERVICE_TEMPLATES: readonly BuiltInTemplate[] = [
  ...SERVICE_CATALOG.map(svc => ({
    id: `builtin:svc-${svc.id}`,
    nameKey: '',
    label: svc.label,
    kind: 'service' as EntryKind,
    icon: svc.icon || 'store',
    loginUrl: svc.loginUrl,
    service: true,
    fields: svc.fields.map(f => ({ nameKey: f.nameKey, name: f.name, type: f.type, role: f.role, env: f.env }))
  })),
  { id: 'builtin:service', nameKey: 'tpl.service', kind: 'service', icon: 'store', service: true, fields: [] }
];
