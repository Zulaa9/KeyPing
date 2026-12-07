// KeyPing 2.1: conexión con Claude (MCP de estructura). Claude nunca recibe un valor y cada cambio pasa
// por la confirmación de la persona. Datos ficticios, bóveda en memoria.
import test from 'node:test';
import assert from 'node:assert/strict';
import { VaultOps } from '../vault-ops';
import type { VaultData } from '../types';
import { callTool, handleMcpMessage, staticMcpResponse, MCP_TOOLS, type ChangeRequest, type StructureApi } from '../structure-mcp';

const SECRETS = ['Pass-Meta-Ficticia', 'EAAGficticio123', 'EAAGpruebas', '2000000000000002', 'dev@ejemplo.test', 'usuario-ficticio', 'sk-ant-ficticia'];

function setup(answer = true) {
  let data: VaultData = { entries: [] };
  let n = 0;
  let t = 1_800_000_000_000;
  const ops = new VaultOps({
    load: async () => JSON.parse(JSON.stringify(data)),
    save: async d => { data = JSON.parse(JSON.stringify(d)); },
    hasher: async () => (s: string) => `h:${s.length}`,
    uuid: () => `id-${String(++n).padStart(4, '0')}`,
    now: () => (t += 1000),
    historyLimit: async () => 20,
    lock: fn => fn()
  });
  const asked: ChangeRequest[] = [];
  let unlocked = true;
  const api: StructureApi = {
    isUnlocked: () => unlocked,
    entries: () => ops.entries(),
    folders: () => ops.folders(),
    confirm: async c => { asked.push(c); return answer; },
    moveToFolder: async (id, folder) => { await ops.updateMeta(id, { folder }); },
    setProjects: async (id, projects) => { await ops.updateMeta(id, { projects }); },
    rename: async (id, label) => { await ops.updateMeta(id, { label }); },
    merge: async (ids, opts) => { const r = await ops.mergeEntries(ids, opts); return { id: r.entry.id, merged: r.merged }; },
    updateCredential: (e, f, p) => ops.updateCredentialMeta(e, f, p).then(() => undefined)
  };
  return { ops, api, asked, get data() { return data; }, lock: () => { unlocked = false; } };
}

async function seed(ops: VaultOps) {
  const meta = await ops.add('', {
    kind: 'service', label: 'Meta', email: 'dev@ejemplo.test', username: 'usuario-ficticio', folder: 'Nemulo', projects: ['Nemulo'],
    loginUrl: 'https://business.facebook.com/',
    customFields: [
      { name: 'Token permanente', type: 'hidden', value: 'EAAGficticio123', role: 'token', env: 'WHATSAPP_TOKEN', environment: 'producción' },
      { name: 'Phone number ID', type: 'text', value: '2000000000000002', role: 'id', env: 'WHATSAPP_PHONE_NUMBER_ID' },
      { name: 'Token de pruebas', type: 'hidden', value: 'EAAGpruebas', role: 'token', environment: 'pruebas', expiresAt: 1_900_000_000_000 }
    ]
  });
  const pass = await ops.add('Pass-Meta-Ficticia', { label: 'Meta Business', folder: 'Nemulo/Meta' });
  const key = await ops.add('sk-ant-ficticia', { kind: 'apiKey', label: 'Anthropic', envName: 'ANTHROPIC_API_KEY', folder: 'Nemulo/Meta' });
  return { meta, pass, key };
}

const text = (r: { content: { text: string }[] }) => r.content.map(c => c.text).join('\n');

test('MCP: la estructura y las variables nunca llevan valores, usuarios ni correos', async () => {
  const s = setup();
  const { meta } = await seed(s.ops);
  const structure = await callTool(s.api, 'keyping_get_structure', {});
  const env = await callTool(s.api, 'keyping_env_variables', { project: 'nemulo', environment: 'producción' });
  for (const out of [text(structure), text(env)]) {
    for (const secret of SECRETS) assert.equal(out.includes(secret), false, `no sale ${secret}`);
  }
  const parsed = JSON.parse(text(structure));
  const card = parsed.cards.find((c: any) => c.id === meta.id);
  assert.equal(card.kind, 'service');
  assert.equal(card.site, 'business.facebook.com');
  assert.equal(card.hasEmail, true);
  assert.deepEqual(card.credentials.map((c: any) => c.env ?? null), ['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', null]);
  assert.equal(card.expires, new Date(1_900_000_000_000).toISOString().slice(0, 10));
  assert.deepEqual(parsed.projects, [{ name: 'Nemulo', cards: 1, environments: ['producción', 'pruebas'] }]);

  const vars = JSON.parse(text(env));
  assert.deepEqual(vars.variables.map((v: any) => v.name), ['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID']);
  assert.deepEqual(vars.withoutVariable.map((v: any) => v.credential), ['Token de pruebas']);

  const filtered = JSON.parse(text(await callTool(s.api, 'keyping_get_structure', { folder: 'Nemulo/Meta' })));
  assert.deepEqual(filtered.cards.map((c: any) => c.label).sort(), ['Anthropic', 'Meta Business']);
});

test('MCP: cada cambio pasa por la confirmación y, si se rechaza, no toca nada', async () => {
  const denied = setup(false);
  const d = await seed(denied.ops);
  const before = JSON.stringify(denied.data);
  const r = await callTool(denied.api, 'keyping_merge_into_service', { ids: [d.pass.id, d.key.id], label: 'Meta' });
  assert.equal(r.isError, true);
  assert.match(text(r), /declined/);
  assert.equal(JSON.stringify(denied.data), before);
  assert.equal(denied.asked.length, 1);
  assert.deepEqual(denied.asked[0].items, ['Meta Business', 'Anthropic']);

  const s = setup(true);
  const { meta, pass, key } = await seed(s.ops);
  assert.equal((await callTool(s.api, 'keyping_move_to_folder', { ids: [pass.id], folder: 'Personal/Meta' })).isError, undefined);
  assert.equal((await callTool(s.api, 'keyping_set_projects', { ids: [pass.id, key.id], projects: ['Nemulo'] })).isError, undefined);
  assert.equal((await callTool(s.api, 'keyping_set_projects', { ids: [meta.id], projects: ['nemulo'], mode: 'remove' })).isError, undefined);
  assert.equal((await callTool(s.api, 'keyping_rename', { id: key.id, label: 'Anthropic API' })).isError, undefined);
  const field = meta.customFields![2];
  const upd = await callTool(s.api, 'keyping_update_credential', { entryId: meta.id, credentialId: field.id, env: 'WHATSAPP_TOKEN', name: 'Token temporal' });
  assert.equal(upd.isError, undefined, text(upd));
  const bad = await callTool(s.api, 'keyping_update_credential', { entryId: meta.id, credentialId: field.id, env: '1-mal' });
  assert.equal(bad.isError, true);
  // Lo que no es válido se rechaza antes de preguntar: la persona no llega a ver esa confirmación.
  assert.equal(s.asked.length, 5);

  const active = (await s.ops.entries()).filter(e => e.active !== false);
  const byId = new Map(active.map(e => [e.id, e]));
  assert.equal(byId.get(pass.id)!.folder, 'Personal/Meta');
  assert.deepEqual(byId.get(key.id)!.projects, ['Nemulo']);
  assert.equal(byId.get(key.id)!.label, 'Anthropic API');
  assert.equal(byId.get(meta.id)!.projects, undefined);
  const f = byId.get(meta.id)!.customFields![2];
  assert.equal(f.value, 'EAAGpruebas', 'el valor no cambia');
  assert.equal(f.env, 'WHATSAPP_TOKEN');
  assert.equal(f.name, 'Token temporal');
  assert.equal(byId.get(pass.id)!.secret, 'Pass-Meta-Ficticia');

  const merged = await callTool(s.api, 'keyping_merge_into_service', { ids: [pass.id, key.id], label: 'Meta personal', projects: ['Nemulo'] });
  assert.equal(merged.isError, undefined, text(merged));
  assert.equal(text(merged).includes('sk-ant'), false);
});

test('MCP: ids desconocidos, bóveda bloqueada y herramientas inexistentes', async () => {
  const s = setup();
  await seed(s.ops);
  assert.match(text(await callTool(s.api, 'keyping_rename', { id: 'no-existe', label: 'x' })), /Unknown card ids/);
  assert.match(text(await callTool(s.api, 'keyping_borrar_todo', {})), /Unknown tool/);
  s.lock();
  const locked = await callTool(s.api, 'keyping_get_structure', {});
  assert.equal(locked.isError, true);
  assert.match(text(locked), /locked/);
  assert.equal(s.asked.length, 0);
});

test('MCP: JSON-RPC (initialize, tools/list, notificaciones, tools/call)', async () => {
  const s = setup();
  await seed(s.ops);
  const init = staticMcpResponse({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, '2.1.0') as any;
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal(init.result.serverInfo.name, 'keyping');
  const list = staticMcpResponse({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, '2.1.0') as any;
  assert.equal(list.result.tools.length, MCP_TOOLS.length);
  assert.ok(MCP_TOOLS.every(t => !/delete|remove_card|value/i.test(t.name)), 'no hay herramienta para borrar ni leer valores');
  assert.equal(staticMcpResponse({ jsonrpc: '2.0', method: 'notifications/initialized' }, '2.1.0'), 'notification');
  assert.equal(staticMcpResponse({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: {} }, '2.1.0'), null);
  const unknown = staticMcpResponse({ jsonrpc: '2.0', id: 4, method: 'resources/list' }, '2.1.0') as any;
  assert.equal(unknown.error.code, -32601);
  const call = await handleMcpMessage(s.api, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'keyping_get_structure', arguments: {} } }, '2.1.0') as any;
  assert.equal(call.id, 5);
  assert.equal(call.result.isError, undefined);
});
