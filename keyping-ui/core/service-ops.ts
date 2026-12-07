// Fichas de servicio (2.1, núcleo compartido): «Juntar en una ficha» e importación de un .env que se
// reparte solo entre las fichas de cada servicio. Funciones puras sobre VaultData: el bloqueo, el hash
// con clave y el guardado los pone VaultOps.
import type { CredentialRole, CustomField, VaultData, VaultEntry } from './types';
import { buildIndexes, classMask, entryKind, MAX_CUSTOM_FIELDS, MAX_FIELD_NAME_LENGTH, MAX_FIELD_VALUE_LENGTH, sanitizeEnvironment, sanitizeProjects, sanitizeTags } from './vault-model';
import { normalizePattern } from './similarity';
import { catalogService, classifyEnvVar, parseEnvText, type EnvClassification } from './service-catalog';

type Deps = { uuid(): string; now(): number; hash(secret: string): string };

/** Versión vigente de la cadena de una entrada (o null si está borrada o no existe). */
function current(vault: VaultData, id: string): VaultEntry | null {
  const idx = buildIndexes(vault.entries);
  let e = idx.byId.get(id);
  const seen = new Set<string>();
  while (e && idx.childByPrev.has(e.id) && !seen.has(e.id)) { seen.add(e.id); e = idx.childByPrev.get(e.id)!; }
  return e && e.active !== false ? e : null;
}

/** Nueva versión de `old` (copia profunda de listas) que queda vigente; `old` pasa al historial. */
function newVersion(vault: VaultData, old: VaultEntry, deps: Deps): VaultEntry {
  old.active = false;
  const next: VaultEntry = {
    ...old,
    customFields: old.customFields?.map(f => ({ ...f })),
    attachments: old.attachments?.map(a => ({ ...a })),
    tags: old.tags ? [...old.tags] : undefined,
    projects: old.projects ? [...old.projects] : undefined,
    id: deps.uuid(),
    updatedAt: deps.now(),
    active: true,
    previousId: old.id
  };
  for (const k of ['customFields', 'attachments', 'tags', 'projects'] as const) if (next[k] === undefined) delete next[k];
  vault.entries.push(next);
  return next;
}

function newServiceEntry(deps: Deps, label: string, secret = ''): VaultEntry {
  const now = deps.now();
  return {
    id: deps.uuid(),
    createdAt: now,
    updatedAt: now,
    twoFactorEnabled: false,
    length: secret.length,
    classMask: classMask(secret),
    hash: deps.hash(secret),
    secret,
    normalized: normalizePattern(secret),
    label,
    active: true,
    kind: 'service'
  };
}

function uniqueFieldId(fields: CustomField[], id: string | undefined, deps: Deps): string {
  return id && !fields.some(f => f.id === id) ? id : deps.uuid();
}

// ---- Juntar en una ficha ----

export type MergeOptions = { label?: string; projects?: string[] };
export type MergeResult = { entry: VaultEntry; merged: number; fields: number; attachments: number };

/**
 * Junta varias entradas en una ficha de servicio. La base es la primera ficha de servicio o, si no hay,
 * la primera contraseña: conserva su id de historial, su acceso (usuario, correo, contraseña, 2FA) y su
 * carpeta. El resto pasan a ser credenciales de la ficha (con su variable .env, entorno, caducidad y
 * consola), sus campos y adjuntos se mueven a la ficha y las entradas originales se borran (quedan en
 * el historial de la bóveda, como al borrar). Lanza si algo no cabe sin perder datos.
 */
export function mergeIntoService(vault: VaultData, ids: string[], opts: MergeOptions, deps: Deps): MergeResult {
  const entries: VaultEntry[] = [];
  for (const id of ids) {
    const e = current(vault, id);
    if (e && !entries.includes(e)) entries.push(e);
  }
  if (entries.length < 2) throw new Error('merge-needs-two');
  const base = entries.find(e => entryKind(e) === 'service') || entries.find(e => entryKind(e) === 'password') || null;
  const others = entries.filter(e => e !== base);

  let target: VaultEntry;
  if (base) {
    target = newVersion(vault, base, deps);
    target.kind = 'service';
  } else {
    target = newServiceEntry(deps, opts.label || entries[0].label || 'Servicio');
    target.folder = entries[0].folder;
    if (!target.folder) delete target.folder;
    vault.entries.push(target);
  }
  if (opts.label?.trim()) target.label = opts.label.trim().slice(0, 512);

  const fields: CustomField[] = (target.customFields || []).map(f => ({ ...f }));
  const tags = [...(target.tags || [])];
  const projects = [...(target.projects || []), ...(opts.projects || [])];
  let movedAtt = 0;

  for (const e of others) {
    const kind = entryKind(e);
    const label = (e.label || '').trim();
    const secret = e.secret || '';
    const add = (f: Omit<CustomField, 'id'> & { id?: string }) => {
      if (f.value.length > MAX_FIELD_VALUE_LENGTH) throw new Error('merge-value-too-long');
      const field: CustomField = { ...f, id: uniqueFieldId(fields, f.id, deps) } as CustomField;
      for (const k of Object.keys(field) as (keyof CustomField)[]) if (field[k] === undefined || field[k] === '') if (k !== 'value') delete field[k];
      fields.push(field);
    };
    const who = [e.username, e.email].filter(Boolean).join(' · ');
    if (kind === 'apiKey' && secret) {
      add({ name: label || 'API key', type: 'hidden', value: secret, role: 'apiKey', env: e.envName, environment: e.environment,
        expiresAt: e.expiresAt, link: e.loginUrl || e.passwordChangeUrl, note: who || undefined });
    } else if ((kind === 'password' || kind === 'service') && secret) {
      add({ name: label || 'Contraseña', type: 'hidden', value: secret, role: 'password', expiresAt: e.expiresAt,
        link: e.passwordChangeUrl || e.loginUrl, note: who || undefined });
    } else if ((kind === 'note' || kind === 'document') && secret) {
      add({ name: label || 'Nota', type: 'hidden', value: secret, role: 'other', expiresAt: e.expiresAt });
    }
    for (const f of e.customFields || []) add({ ...f });
    for (const a of e.attachments || []) {
      if (!(target.attachments || []).some(x => x.id === a.id)) {
        target.attachments = [...(target.attachments || []), { ...a }];
        movedAtt++;
      }
    }
    tags.push(...(e.tags || []));
    projects.push(...(e.projects || []));
    if (e.pinned) target.pinned = true;
    if (!target.username && e.username && kind !== 'apiKey') target.username = e.username;
    if (!target.email && e.email && kind !== 'apiKey') target.email = e.email;
    // La entrada de origen se borra; sus adjuntos ya son de la ficha.
    e.active = false;
    delete e.attachments;
  }
  if (fields.length > MAX_CUSTOM_FIELDS) throw new Error('merge-too-many-fields');
  if (fields.length) target.customFields = fields;
  const t = sanitizeTags(tags);
  if (t.length) target.tags = t;
  const p = sanitizeProjects(projects);
  if (p.length) target.projects = p;
  delete target.envName;
  delete target.environment;
  target.updatedAt = deps.now();
  return { entry: target, merged: others.length, fields: fields.length, attachments: movedAtt };
}

// ---- Importar un .env ----

export type EnvImportOptions = {
  project?: string;
  environment?: string;
  /** Por número de línea: ficha a la que va (id de ficha existente, `new:<servicio>` o `skip`). */
  targets?: Record<number, string>;
};

export type EnvImportAction = 'add' | 'update' | 'same' | 'skip';

/** Lo que se ve antes de importar. Sin valores: solo su longitud. */
export type EnvImportItem = {
  line: number;
  name: string;
  length: number;
  fieldName: string;
  role: CredentialRole;
  visible: boolean;
  serviceId: string | null;
  environment: string;
  /** Ficha de destino: id existente o `new:<servicio>`. */
  target: string;
  targetLabel: string;
  action: EnvImportAction;
};

export type EnvImportPlan = { items: EnvImportItem[]; newFichas: string[]; empty: number };

function serviceLabel(serviceId: string | null): string {
  return catalogService(serviceId || undefined)?.label || 'Otros secretos';
}

function findFicha(vault: VaultData, serviceId: string | null, project: string | undefined): VaultEntry | null {
  const label = serviceLabel(serviceId).toLocaleLowerCase();
  const candidates = vault.entries.filter(e => e.active !== false && entryKind(e) === 'service' &&
    ((serviceId && e.templateId === `builtin:svc-${serviceId}`) || (e.label || '').trim().toLocaleLowerCase() === label));
  if (!candidates.length) return null;
  const p = project?.toLocaleLowerCase();
  return (p && candidates.find(e => (e.projects || []).some(x => x.toLocaleLowerCase() === p))) || candidates[0];
}

function sameEnv(a: string | undefined, b: string | undefined): boolean {
  return (a || '').toLocaleLowerCase() === (b || '').toLocaleLowerCase();
}

type Resolved = { pair: { name: string; value: string; line: number }; cls: EnvClassification; environment: string; target: string; ficha: VaultEntry | null };

function resolve(vault: VaultData, text: string, opts: EnvImportOptions): { resolved: Resolved[]; empty: number } {
  const pairs = parseEnvText(text);
  const environmentDefault = sanitizeEnvironment(opts.environment);
  const resolved: Resolved[] = [];
  let empty = 0;
  for (const pair of pairs) {
    if (!pair.value) { empty++; continue; }
    const cls = classifyEnvVar(pair.name, pair.value);
    const environment = environmentDefault || cls.environmentHint || '';
    const chosen = opts.targets?.[pair.line];
    let ficha: VaultEntry | null = null;
    let target: string;
    if (chosen === 'skip') target = 'skip';
    else if (chosen && !chosen.startsWith('new:')) {
      ficha = current(vault, chosen);
      target = ficha ? ficha.id : `new:${cls.serviceId || 'other'}`;
    } else if (chosen?.startsWith('new:')) target = chosen;
    else {
      ficha = findFicha(vault, cls.serviceId, opts.project);
      target = ficha ? ficha.id : `new:${cls.serviceId || 'other'}`;
    }
    resolved.push({ pair, cls, environment, target, ficha });
  }
  return { resolved, empty };
}

/** Plan de importación (sin valores) para enseñarlo antes de guardar. */
export function planEnvImport(vault: VaultData, text: string, opts: EnvImportOptions = {}): EnvImportPlan {
  const { resolved, empty } = resolve(vault, text, opts);
  const items: EnvImportItem[] = [];
  const newFichas = new Set<string>();
  const seen = new Set<string>();
  for (const r of resolved) {
    let action: EnvImportAction = 'add';
    if (r.target === 'skip') action = 'skip';
    else if (r.ficha) {
      const existing = (r.ficha.customFields || []).find(f => (f.env || f.name) === r.pair.name && sameEnv(f.environment, r.environment));
      if (existing) action = existing.value === r.pair.value ? 'same' : 'update';
    }
    const key = `${r.target}|${r.pair.name}|${r.environment}`;
    if (action !== 'skip' && seen.has(key)) action = 'skip'; // repetida en el propio texto: gana la primera
    seen.add(key);
    if (r.target.startsWith('new:') && action !== 'skip') newFichas.add(r.target);
    const svcId = r.target.startsWith('new:') ? r.target.slice(4) : r.cls.serviceId;
    items.push({
      line: r.pair.line,
      name: r.pair.name,
      length: r.pair.value.length,
      fieldName: r.cls.fieldName,
      role: r.cls.role,
      visible: r.cls.type === 'text',
      serviceId: r.cls.serviceId,
      environment: r.environment,
      target: r.target,
      targetLabel: r.ficha?.label || serviceLabel(svcId === 'other' ? null : svcId),
      action
    });
  }
  return { items, newFichas: [...newFichas], empty };
}

/** linked: fichas existentes que solo ganaron el proyecto elegido o pasaron una credencial a oculta (sin versión nueva). */
export type EnvImportResult = { added: number; updated: number; same: number; skipped: number; linked: number; created: string[]; fichas: string[] };

/**
 * Aplica la importación: crea las fichas que falten (con el proyecto elegido) y añade o actualiza las
 * credenciales. Cambiar el valor de una credencial oculta deja la versión anterior en el historial.
 */
export function applyEnvImport(vault: VaultData, text: string, opts: EnvImportOptions, deps: Deps): EnvImportResult {
  const plan = planEnvImport(vault, text, opts);
  const { resolved } = resolve(vault, text, opts);
  const byLine = new Map(resolved.map(r => [r.pair.line, r]));
  const project = opts.project?.trim() ? sanitizeProjects([opts.project])[0] : undefined;
  const result: EnvImportResult = { added: 0, updated: 0, same: 0, skipped: 0, linked: 0, created: [], fichas: [] };
  const created = new Map<string, VaultEntry>();
  const versioned = new Map<string, VaultEntry>();

  const fichaFor = (target: string): VaultEntry | null => {
    if (target.startsWith('new:')) {
      let e = created.get(target);
      if (!e) {
        const svc = catalogService(target.slice(4));
        e = newServiceEntry(deps, svc?.label || 'Otros secretos');
        if (svc) { e.templateId = `builtin:svc-${svc.id}`; if (svc.loginUrl) e.loginUrl = svc.loginUrl; }
        if (project) e.projects = [project];
        vault.entries.push(e);
        created.set(target, e);
        result.created.push(e.id);
      }
      return e;
    }
    let e = versioned.get(target);
    if (!e) {
      const cur = current(vault, target);
      if (!cur) return null;
      e = newVersion(vault, cur, deps);
      versioned.set(target, e);
      versioned.set(e.id, e);
    }
    return e;
  };

  const hasProject = (e: VaultEntry) => !!project && (e.projects || []).some(p => p.toLocaleLowerCase() === project.toLocaleLowerCase());
  const linked = new Set<string>();

  for (const item of plan.items) {
    if (item.action === 'skip') { result.skipped++; continue; }
    const r = byLine.get(item.line)!;
    if (item.action === 'same') {
      // Mismo valor: no hace falta versión nueva, pero la ficha entra en el proyecto elegido (si no, su .env
      // la omitiría) y una credencial visible que ahora se clasifica como secreta pasa a oculta.
      result.same++;
      const e = versioned.get(item.target) || current(vault, item.target);
      if (!e) continue;
      const field = (e.customFields || []).find(f => (f.env || f.name) === r.pair.name && sameEnv(f.environment, r.environment));
      let changed = false;
      if (field && field.type === 'text' && r.cls.type === 'hidden') { field.type = 'hidden'; changed = true; }
      if (project && !hasProject(e)) { e.projects = sanitizeProjects([...(e.projects || []), project]); changed = true; }
      if (changed) { e.updatedAt = deps.now(); linked.add(e.id); }
      continue;
    }
    const ficha = fichaFor(item.target);
    if (!ficha) { result.skipped++; continue; }
    if (r.pair.value.length > MAX_FIELD_VALUE_LENGTH) { result.skipped++; continue; }
    const fields = ficha.customFields || (ficha.customFields = []);
    const existing = fields.find(f => (f.env || f.name) === r.pair.name && sameEnv(f.environment, r.environment));
    if (existing) {
      existing.value = r.pair.value;
      // Un valor que ahora lleva credenciales (p. ej. una URL con contraseña) no se queda en un campo visible.
      if (existing.type === 'text' && r.cls.type === 'hidden') existing.type = 'hidden';
      result.updated++;
    } else {
      if (fields.length >= MAX_CUSTOM_FIELDS) { result.skipped++; continue; }
      const f: CustomField = { id: deps.uuid(), name: r.cls.fieldName.slice(0, MAX_FIELD_NAME_LENGTH), type: r.cls.type, value: r.pair.value, role: r.cls.role, env: r.pair.name };
      if (r.environment) f.environment = r.environment;
      fields.push(f);
      result.added++;
    }
    if (project && !hasProject(ficha)) {
      ficha.projects = sanitizeProjects([...(ficha.projects || []), project]);
    }
    ficha.updatedAt = deps.now();
  }
  // Una ficha versionada sin cambios reales no debe dejar una versión vacía en el historial.
  for (const [key, e] of versioned) {
    if (key !== e.id) continue;
    const prev = vault.entries.find(x => x.id === e.previousId);
    if (prev && JSON.stringify({ ...prev, id: 0, active: 0, updatedAt: 0, previousId: 0 }) ===
      JSON.stringify({ ...e, id: 0, active: 0, updatedAt: 0, previousId: 0 })) {
      vault.entries = vault.entries.filter(x => x !== e);
      prev.active = true;
    } else {
      result.fichas.push(e.id);
    }
  }
  result.fichas.push(...result.created);
  result.linked = [...linked].filter(id => !result.fichas.includes(id)).length;
  return result;
}
