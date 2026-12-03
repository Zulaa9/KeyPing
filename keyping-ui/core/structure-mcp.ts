// Conexión con Claude por MCP (2.1, núcleo compartido, sin dependencias ni red).
// Claude ve y ordena la ESTRUCTURA de la bóveda (fichas, carpetas, proyectos, entornos, nombres de variables y
// caducidades), nunca un valor: ni contraseñas, ni claves, ni campos visibles, ni usuarios o correos.
// Cada cambio lo confirma la persona en KeyPing antes de guardarse. Este módulo solo traduce mensajes
// JSON-RPC de MCP a operaciones; el transporte (stdio + socket local) vive en electron/mcp.
import type { VaultEntry } from './types';
import { normalizeFolderPath, isInFolder } from './folders';
import { collectEnvLines } from './env-export';
import type { CredentialMetaPatch } from './vault-model';
import type { MergeOptions } from './service-ops';
import { effectiveExpiry } from './expiry';

export const MCP_PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
export const MCP_MAX_IDS = 200;

export type ChangeRequest = { action: string; summary: string; items: string[] };

/** Lo que la app ofrece al servidor MCP. Las escrituras solo se llaman después de confirm(). */
export type StructureApi = {
  isUnlocked(): boolean;
  entries(): Promise<VaultEntry[]>;
  folders(): Promise<string[]>;
  confirm(change: ChangeRequest): Promise<boolean>;
  moveToFolder(id: string, folder: string): Promise<void>;
  setProjects(id: string, projects: string[]): Promise<void>;
  rename(id: string, label: string): Promise<void>;
  merge(ids: string[], opts: MergeOptions): Promise<{ id: string; merged: number }>;
  updateCredential(entryId: string, fieldId: string, patch: CredentialMetaPatch): Promise<void>;
};

type JsonSchema = Record<string, unknown>;
export type McpTool = { name: string; title: string; description: string; inputSchema: JsonSchema; annotations?: Record<string, boolean> };

const idsSchema = { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: MCP_MAX_IDS, description: 'Card ids from keyping_get_structure.' };

export const MCP_TOOLS: McpTool[] = [
  {
    name: 'keyping_get_structure',
    title: 'Ver la estructura de la bóveda',
    description: 'Lists the KeyPing vault structure: folders, projects (with environments) and cards (id, name, kind, folder, projects, '
      + 'environment, tags, site host, expiry) with their credentials (id, name, role, .env variable name, environment, expiry). '
      + 'Never returns secret values, visible field values, usernames or emails. Optional filters: project or folder.',
    inputSchema: {
      type: 'object',
      properties: { project: { type: 'string' }, folder: { type: 'string', description: 'Folder path such as "Nemulo/Meta" (includes subfolders).' } },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true }
  },
  {
    name: 'keyping_env_variables',
    title: 'Ver variables .env de un proyecto',
    description: 'Lists the variable NAMES (no values) that "Copy .env" would produce for a project or folder and optional environment, '
      + 'with the card each one comes from, repeated names, and credentials that still have no variable name.',
    inputSchema: {
      type: 'object',
      properties: { project: { type: 'string' }, folder: { type: 'string' }, environment: { type: 'string' } },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true }
  },
  {
    name: 'keyping_move_to_folder',
    title: 'Mover fichas a una carpeta',
    description: 'Moves cards to a folder ("" = no folder). The user must approve the change in KeyPing.',
    inputSchema: { type: 'object', properties: { ids: idsSchema, folder: { type: 'string' } }, required: ['ids', 'folder'], additionalProperties: false },
    annotations: { destructiveHint: false }
  },
  {
    name: 'keyping_set_projects',
    title: 'Asignar proyectos',
    description: 'Adds, removes or replaces project labels on cards (mode add | remove | replace). The user must approve the change in KeyPing.',
    inputSchema: {
      type: 'object',
      properties: { ids: idsSchema, projects: { type: 'array', items: { type: 'string' }, maxItems: 20 }, mode: { type: 'string', enum: ['add', 'remove', 'replace'] } },
      required: ['ids', 'projects'], additionalProperties: false
    },
    annotations: { destructiveHint: false }
  },
  {
    name: 'keyping_rename',
    title: 'Renombrar una ficha',
    description: 'Renames a card. The user must approve the change in KeyPing.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' } }, required: ['id', 'label'], additionalProperties: false },
    annotations: { destructiveHint: false }
  },
  {
    name: 'keyping_merge_into_service',
    title: 'Juntar en una ficha de servicio',
    description: 'Merges 2 or more cards (passwords, API keys, notes) into one service card: the others become its credentials and '
      + 'move to history. KeyPing backs up the vault first. The user must approve the change in KeyPing.',
    inputSchema: {
      type: 'object',
      properties: { ids: { ...idsSchema, minItems: 2 }, label: { type: 'string' }, projects: { type: 'array', items: { type: 'string' }, maxItems: 20 } },
      required: ['ids'], additionalProperties: false
    },
    annotations: { destructiveHint: false }
  },
  {
    name: 'keyping_update_credential',
    title: 'Ordenar una credencial',
    description: 'Changes the name, role (apiKey, token, secret, password, id, other), .env variable name or environment of one credential, '
      + 'never its value. null removes role, variable or environment. The user must approve the change in KeyPing.',
    inputSchema: {
      type: 'object',
      properties: {
        entryId: { type: 'string' }, credentialId: { type: 'string' }, name: { type: 'string' },
        role: { type: ['string', 'null'] }, env: { type: ['string', 'null'] }, environment: { type: ['string', 'null'] }
      },
      required: ['entryId', 'credentialId'], additionalProperties: false
    },
    annotations: { destructiveHint: false }
  }
];

export const MCP_INSTRUCTIONS = 'KeyPing is the user\'s local password and API key manager. You only see and reorganise its structure; '
  + 'secret values never reach you, so never ask the user to paste secrets in the chat: they add values in KeyPing '
  + '(for example with "Import .env", which classifies variables locally). Every change waits for the user\'s approval in KeyPing.';

// ---------------------------------------------------------------------------------------------------------------
// Vista sin valores
// ---------------------------------------------------------------------------------------------------------------

function day(ms: number | undefined): string | undefined {
  return ms ? new Date(ms).toISOString().slice(0, 10) : undefined;
}

function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return undefined; }
}

function sameText(a: string | undefined, b: string | undefined): boolean {
  return (a || '').toLocaleLowerCase() === (b || '').toLocaleLowerCase();
}

export type StructureCard = {
  id: string; label: string; kind: string; folder?: string; projects?: string[]; environment?: string; tags?: string[];
  site?: string; hasPassword?: boolean; hasUsername?: boolean; hasEmail?: boolean; envName?: string; expires?: string;
  credentials?: { id: string; name: string; type: string; role?: string; env?: string; environment?: string; expires?: string; hasLink?: boolean }[];
};

/** Una ficha sin ningún valor. */
export function structureCard(e: VaultEntry): StructureCard {
  const kind = e.kind || 'password';
  const card: StructureCard = { id: e.id, label: e.label || '', kind };
  if (e.folder) card.folder = e.folder;
  if (e.projects?.length) card.projects = [...e.projects];
  if (e.environment) card.environment = e.environment;
  if (e.tags?.length) card.tags = [...e.tags];
  const site = hostOf(e.loginUrl);
  if (site) card.site = site;
  if ((kind === 'password' || kind === 'service') && e.secret) card.hasPassword = true;
  if (e.username) card.hasUsername = true;
  if (e.email) card.hasEmail = true;
  if (e.envName) card.envName = e.envName;
  const exp = day(effectiveExpiry(e));
  if (exp) card.expires = exp;
  const creds = (e.customFields || []).map(f => {
    const c: NonNullable<StructureCard['credentials']>[number] = { id: f.id, name: f.name, type: f.type };
    if (f.role) c.role = f.role;
    if (f.env) c.env = f.env;
    if (f.environment) c.environment = f.environment;
    const fx = day(f.expiresAt);
    if (fx) c.expires = fx;
    if (f.link) c.hasLink = true;
    return c;
  });
  if (creds.length) card.credentials = creds;
  return card;
}

function activeEntries(entries: VaultEntry[]): VaultEntry[] {
  return entries.filter(e => e.active !== false);
}

export function vaultStructure(entries: VaultEntry[], folders: string[], filter: { project?: string; folder?: string } = {}) {
  const active = activeEntries(entries);
  const projects = new Map<string, { name: string; cards: number; environments: Set<string> }>();
  for (const e of active) {
    for (const p of e.projects || []) {
      const key = p.toLocaleLowerCase();
      const cur = projects.get(key) || { name: p, cards: 0, environments: new Set<string>() };
      cur.cards++;
      for (const env of [e.environment, ...(e.customFields || []).map(f => f.environment)]) if (env) cur.environments.add(env);
      projects.set(key, cur);
    }
  }
  const folder = filter.folder !== undefined ? normalizeFolderPath(filter.folder) : undefined;
  const cards = active
    .filter(e => !filter.project || (e.projects || []).some(p => sameText(p, filter.project)))
    .filter(e => folder === undefined || isInFolder(normalizeFolderPath(e.folder), folder))
    .sort((a, b) => (a.folder || '').localeCompare(b.folder || '') || (a.label || '').localeCompare(b.label || ''))
    .map(structureCard);
  return {
    folders,
    projects: [...projects.values()].map(p => ({ name: p.name, cards: p.cards, environments: [...p.environments].sort() })),
    cards
  };
}

export function envVariables(entries: VaultEntry[], scope: { project?: string; folder?: string; environment?: string }) {
  const active = activeEntries(entries);
  const byId = new Map(active.map(e => [e.id, e]));
  const lines = collectEnvLines(active, { project: scope.project, folder: scope.folder, environment: scope.environment });
  const seen = new Set<string>();
  const variables: { name: string; card: string; cardId: string; credential?: string; environment?: string; repeated?: boolean }[] = [];
  for (const l of lines) {
    const e = byId.get(l.entryId);
    const field = l.fieldId ? e?.customFields?.find(f => f.id === l.fieldId) : undefined;
    const v: (typeof variables)[number] = { name: l.name, card: e?.label || '', cardId: l.entryId };
    if (field) v.credential = field.name;
    if (l.environment) v.environment = l.environment;
    if (seen.has(l.name)) v.repeated = true;
    seen.add(l.name);
    variables.push(v);
  }
  // Credenciales ocultas del ámbito que aún no tienen variable: candidatas a ordenar.
  const scopeIds = active
    .filter(e => scope.project
      ? (e.projects || []).some(p => sameText(p, scope.project))
      : isInFolder(normalizeFolderPath(e.folder), normalizeFolderPath(scope.folder || '')))
    .map(e => e.id);
  const withoutVariable: { cardId: string; card: string; credentialId: string; credential: string }[] = [];
  for (const id of scopeIds) {
    const e = byId.get(id);
    for (const f of e?.customFields || []) {
      if (f.type === 'hidden' && !f.env && !/^[A-Z_][A-Z0-9_]{0,127}$/.test(f.name)) {
        withoutVariable.push({ cardId: e!.id, card: e!.label || '', credentialId: f.id, credential: f.name });
      }
    }
  }
  return { variables, withoutVariable };
}

// ---------------------------------------------------------------------------------------------------------------
// Herramientas
// ---------------------------------------------------------------------------------------------------------------

export type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

const ok = (data: unknown): ToolResult => ({ content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 1) }] });
const fail = (text: string): ToolResult => ({ content: [{ type: 'text', text }], isError: true });

function str(v: unknown, max = 512): string | undefined {
  return typeof v === 'string' ? v.slice(0, max) : undefined;
}

function strList(v: unknown, max: number): string[] {
  if (!Array.isArray(v)) throw new Error('expected-list');
  const out = v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map(x => x.trim().slice(0, 128));
  if (out.length > max) throw new Error('too-many');
  return [...new Set(out)];
}

function nameOf(byId: Map<string, VaultEntry>, id: string): string {
  return byId.get(id)?.label || id;
}

export async function callTool(api: StructureApi, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  if (!MCP_TOOLS.some(t => t.name === name)) return fail(`Unknown tool: ${name}`);
  if (!api.isUnlocked()) return fail('KeyPing is locked. Ask the user to unlock KeyPing and try again.');
  try {
    const entries = await api.entries();
    const byId = new Map(activeEntries(entries).map(e => [e.id, e]));
    const needIds = (list: string[]) => {
      const missing = list.filter(id => !byId.has(id));
      if (missing.length) throw new Error(`Unknown card ids: ${missing.slice(0, 5).join(', ')}`);
    };
    const confirm = async (change: ChangeRequest) => {
      if (!(await api.confirm(change))) throw new Error('declined');
    };

    switch (name) {
      case 'keyping_get_structure':
        return ok(vaultStructure(entries, await api.folders(), { project: str(args['project'], 48), folder: str(args['folder'], 1024) }));
      case 'keyping_env_variables':
        return ok(envVariables(entries, { project: str(args['project'], 48), folder: str(args['folder'], 1024), environment: str(args['environment'], 32) }));
      case 'keyping_move_to_folder': {
        const ids = strList(args['ids'], MCP_MAX_IDS);
        needIds(ids);
        const folder = normalizeFolderPath(str(args['folder'], 1024) || '');
        await confirm({ action: 'move', summary: folder, items: ids.map(id => nameOf(byId, id)) });
        for (const id of ids) await api.moveToFolder(id, folder);
        return ok(`Moved ${ids.length} card(s) to "${folder || '(no folder)'}".`);
      }
      case 'keyping_set_projects': {
        const ids = strList(args['ids'], MCP_MAX_IDS);
        needIds(ids);
        const projects = strList(args['projects'], 20);
        const mode = args['mode'] === 'remove' || args['mode'] === 'replace' ? args['mode'] : 'add';
        await confirm({ action: `projects-${mode}`, summary: projects.join(', '), items: ids.map(id => nameOf(byId, id)) });
        for (const id of ids) {
          const cur = byId.get(id)!.projects || [];
          const next = mode === 'replace' ? projects
            : mode === 'remove' ? cur.filter(p => !projects.some(x => sameText(x, p)))
            : [...cur, ...projects.filter(p => !cur.some(c => sameText(c, p)))];
          await api.setProjects(id, next);
        }
        return ok(`Projects updated on ${ids.length} card(s).`);
      }
      case 'keyping_rename': {
        const id = str(args['id'], 128) || '';
        needIds([id]);
        const label = (str(args['label'], 512) || '').trim();
        if (!label) return fail('label is required');
        await confirm({ action: 'rename', summary: label, items: [nameOf(byId, id)] });
        await api.rename(id, label);
        return ok(`Renamed to "${label}".`);
      }
      case 'keyping_merge_into_service': {
        const ids = strList(args['ids'], MCP_MAX_IDS);
        if (ids.length < 2) return fail('At least 2 cards are needed.');
        needIds(ids);
        const label = str(args['label'], 512)?.trim();
        const projects = args['projects'] === undefined ? undefined : strList(args['projects'], 20);
        await confirm({ action: 'merge', summary: label || nameOf(byId, ids[0]), items: ids.map(id => nameOf(byId, id)) });
        const res = await api.merge(ids, { label, projects });
        return ok({ serviceCardId: res.id, merged: res.merged });
      }
      case 'keyping_update_credential': {
        const entryId = str(args['entryId'], 128) || '';
        needIds([entryId]);
        const fieldId = str(args['credentialId'], 128) || '';
        const field = byId.get(entryId)!.customFields?.find(f => f.id === fieldId);
        if (!field) return fail('Unknown credentialId for this card.');
        const patch: CredentialMetaPatch = {};
        if (typeof args['name'] === 'string') patch.name = args['name'];
        for (const k of ['role', 'env', 'environment'] as const) {
          if (args[k] === null || typeof args[k] === 'string') patch[k] = args[k] as string | null;
        }
        const parts = Object.entries(patch).map(([k, v]) => `${k}: ${v === null ? '—' : v}`);
        if (!parts.length) return fail('Nothing to change.');
        await confirm({ action: 'credential', summary: parts.join(' · '), items: [`${nameOf(byId, entryId)} › ${field.name}`] });
        await api.updateCredential(entryId, fieldId, patch);
        return ok('Credential updated.');
      }
    }
    return fail(`Unknown tool: ${name}`);
  } catch (err: any) {
    const msg = String(err?.message || err);
    if (msg === 'declined') return fail('The user declined this change in KeyPing. Do not retry unless they ask.');
    return fail(`KeyPing could not do it: ${msg}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// JSON-RPC de MCP
// ---------------------------------------------------------------------------------------------------------------

export type JsonRpcMessage = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any };
export type JsonRpcResponse = { jsonrpc: '2.0'; id: string | number | null; result?: unknown; error?: { code: number; message: string } };

/** Respuestas que no necesitan la bóveda (initialize, ping, tools/list). null si el mensaje no es de esos. */
export function staticMcpResponse(msg: JsonRpcMessage, version: string): JsonRpcResponse | null | 'notification' {
  if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') {
    return { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Invalid request' } };
  }
  if (msg.id === undefined || msg.id === null) return 'notification';
  const id = msg.id;
  switch (msg.method) {
    case 'initialize': {
      const asked = msg.params?.protocolVersion;
      return {
        jsonrpc: '2.0', id, result: {
          protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'keyping', title: 'KeyPing', version },
          instructions: MCP_INSTRUCTIONS
        }
      };
    }
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };
    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
    case 'tools/call':
      return null;
    default:
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
  }
}

/** Atiende un mensaje completo: lo estático aquí y tools/call contra la bóveda. null = notificación, sin respuesta. */
export async function handleMcpMessage(api: StructureApi, msg: JsonRpcMessage, version: string): Promise<JsonRpcResponse | null> {
  const fixed = staticMcpResponse(msg, version);
  if (fixed === 'notification') return null;
  if (fixed) return fixed;
  const name = msg.params?.name;
  const args = msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {};
  if (typeof name !== 'string') return { jsonrpc: '2.0', id: msg.id!, error: { code: -32602, message: 'Missing tool name' } };
  return { jsonrpc: '2.0', id: msg.id!, result: await callTool(api, name, args) };
}
