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
    updateCredential: (e, f, p) => ops.updateCredentialMeta(e, f, p).then(() => undefined),
    createCards: async cards => (await ops.addMany(cards.map(meta => ({ secret: '', meta })))).map(e => e.id)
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
  const d = new Date(1_900_000_000_000);
  assert.equal(card.expires, `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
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

// ---- Fichas vacías (keyping_create_cards) ----

const NEW_CARDS = [
  {
    label: 'Twilio', folder: 'Nemulo/Servicios', projects: ['Nemulo'], site: 'https://console.twilio.com/',
    credentials: [
      { name: 'Account SID', role: 'id', env: 'TWILIO_ACCOUNT_SID', visible: true },
      { name: 'Auth token', role: 'token', env: 'TWILIO_AUTH_TOKEN', environment: 'Producción', expires: '2027-06-30', link: 'https://console.twilio.com/' }
    ]
  },
  { label: 'Anthropic', folder: 'Nemulo/Servicios', projects: ['Nemulo'], credentials: [{ name: 'API key', role: 'apiKey', env: 'ANTHROPIC_API_KEY' }] },
  { label: 'Notas sueltas' }
];

test('MCP crear fichas: un solo cuadro, todas vacías y Claude ve qué valores faltan', async () => {
  const s = setup();
  await seed(s.ops);
  const r = await callTool(s.api, 'keyping_create_cards', { cards: NEW_CARDS });
  assert.equal(r.isError, undefined, text(r));
  assert.equal(s.asked.length, 1);
  assert.equal(s.asked[0].action, 'create');
  assert.equal(s.asked[0].summary, '3');
  assert.deepEqual(s.asked[0].items, ['Twilio — Nemulo/Servicios (2)', 'Anthropic — Nemulo/Servicios (1)', 'Notas sueltas (0)']);
  const out = JSON.parse(text(r));
  assert.deepEqual(out.created.map((c: any) => c.label), ['Twilio', 'Anthropic', 'Notas sueltas']);
  assert.deepEqual(out.skipped, []);

  const created = (await s.ops.entries()).filter(e => out.created.some((c: any) => c.id === e.id));
  assert.equal(created.length, 3);
  for (const e of created) {
    assert.equal(e.kind, 'service');
    assert.equal(e.secret, '');
    assert.equal(e.length, 0);
    for (const f of e.customFields || []) assert.equal(f.value, '', 'ninguna credencial lleva valor');
  }
  const twilio = created.find(e => e.label === 'Twilio')!;
  assert.equal(twilio.folder, 'Nemulo/Servicios');
  assert.deepEqual(twilio.projects, ['Nemulo']);
  assert.equal(twilio.loginUrl, 'https://console.twilio.com/');
  const [sid, token] = twilio.customFields!;
  assert.equal(sid.type, 'text');
  assert.equal(sid.env, 'TWILIO_ACCOUNT_SID');
  assert.equal(token.type, 'hidden');
  assert.equal(token.role, 'token');
  assert.equal(token.environment, 'producción');
  assert.equal(token.link, 'https://console.twilio.com/');
  assert.equal(new Date(token.expiresAt!).getDate(), 30);
  assert.equal(created.find(e => e.label === 'Notas sueltas')!.folder, undefined);

  // La estructura marca lo que falta por rellenar y sigue sin llevar valores.
  const st = JSON.parse(text(await callTool(s.api, 'keyping_get_structure', { folder: 'Nemulo/Servicios' })));
  const card = st.cards.find((c: any) => c.label === 'Twilio');
  assert.deepEqual(card.credentials.map((c: any) => c.missingValue), [true, true]);
  assert.equal(card.credentials[1].expires, '2027-06-30', 'la fecha pedida vuelve igual (sin desfase por zona horaria)');
  assert.equal(card.hasPassword, undefined);
  const metaCard = JSON.parse(text(await callTool(s.api, 'keyping_get_structure', {}))).cards.find((c: any) => c.label === 'Meta');
  assert.ok(metaCard.credentials.every((c: any) => c.missingValue === undefined));

  // Mientras no tengan valor no entran en «Copiar .env» (no se generan líneas vacías).
  const vars = JSON.parse(text(await callTool(s.api, 'keyping_env_variables', { project: 'Nemulo' })));
  assert.equal(vars.variables.some((v: any) => v.name === 'TWILIO_AUTH_TOKEN'), false);

  // Repetir la misma petición no duplica nada ni pregunta.
  const again = JSON.parse(text(await callTool(s.api, 'keyping_create_cards', { cards: NEW_CARDS })));
  assert.deepEqual(again.created, []);
  assert.deepEqual(again.skipped, ['Twilio', 'Anthropic', 'Notas sueltas']);
  assert.equal(s.asked.length, 1);
});

test('MCP crear fichas: no admite valores y valida todo antes de preguntar', async () => {
  const s = setup();
  await seed(s.ops);
  const before = JSON.stringify(s.data);
  const withValue = await callTool(s.api, 'keyping_create_cards', { cards: [{ label: 'X', credentials: [{ name: 'Token', value: 'sk-ficticio' }] }] });
  assert.equal(withValue.isError, true);
  assert.match(text(withValue), /unknown property "value"/);
  const cardValue = await callTool(s.api, 'keyping_create_cards', { cards: [{ label: 'X', password: 'Pass-ficticia' }] });
  assert.match(text(cardValue), /unknown property "password"/);
  const badEnv = await callTool(s.api, 'keyping_create_cards', { cards: [{ label: 'X' }, { label: 'Y', credentials: [{ name: 'k', env: '1-mal' }] }] });
  assert.match(text(badEnv), /card 2 \("Y"\): invalid-env-name/);
  assert.match(text(await callTool(s.api, 'keyping_create_cards', { cards: [{ label: 'X', expires: '2027-02-30' }] })), /invalid date/);
  assert.match(text(await callTool(s.api, 'keyping_create_cards', { cards: [{ label: 'X', site: 'javascript:alert(1)' }] })), /invalid-url/);
  assert.match(text(await callTool(s.api, 'keyping_create_cards', { cards: [{ label: 'X', credentials: [{ name: 'k', role: 'clave' }] }] })), /invalid role/);
  assert.match(text(await callTool(s.api, 'keyping_create_cards', { cards: [{ label: 'X' }, { label: 'x' }] })), /repeated/);
  assert.match(text(await callTool(s.api, 'keyping_create_cards', { cards: Array.from({ length: 51 }, (_, i) => ({ label: `F${i}` })) })), /at most 50/);
  assert.equal(s.asked.length, 0, 'nada inválido llega al cuadro');
  assert.equal(JSON.stringify(s.data), before);

  const denied = setup(false);
  await seed(denied.ops);
  const snap = JSON.stringify(denied.data);
  const no = await callTool(denied.api, 'keyping_create_cards', { cards: NEW_CARDS });
  assert.match(text(no), /declined/);
  assert.equal(JSON.stringify(denied.data), snap, 'si se rechaza, no se crea nada');
});
