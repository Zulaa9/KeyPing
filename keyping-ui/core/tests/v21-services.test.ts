// KeyPing 2.1: fichas de servicio con varias credenciales, proyectos y entornos, .env por proyecto,
// «Juntar en una ficha» e importación de un .env que se clasifica sola. Datos ficticios.
import test from 'node:test';
import assert from 'node:assert/strict';
import { VaultOps } from '../vault-ops';
import type { VaultData } from '../types';
import { collectEnvLines, formatEnv } from '../env-export';
import { classifyEnvVar, humanizeEnvName, parseEnvText } from '../service-catalog';
import { effectiveExpiry, isPasswordEntry, parseVaultJson, SCHEMA_VERSION, sanitizeCustomFields } from '../vault-model';
import { toPublic } from '../public-entry';
import { SERVICE_TEMPLATES } from '../templates';

// SID ficticio construido en tiempo de ejecución: el escáner de secretos de GitHub toma el literal por real.
const FAKE_SID = 'AC' + '0123456789abcdef'.repeat(2);
function memoryOps(initial: VaultData = { entries: [] }) {
  let data: VaultData = JSON.parse(JSON.stringify(initial));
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
  return { ops, get data() { return data; } };
}

const DAY = 86_400_000;

test('ficha de servicio: acceso opcional, credenciales con datos propios y salida pública sin valores', async () => {
  const m = memoryOps();
  const exp = 1_900_000_000_000;
  const e = await m.ops.add('', {
    kind: 'service', label: 'Meta', email: 'dev@ejemplo.test', projects: ['Nemulo', 'nemulo', 'Asistente'],
    customFields: [
      { name: 'Token permanente', type: 'hidden', value: 'EAAGficticio123', role: 'token', env: 'WHATSAPP_TOKEN', environment: 'Producción', link: 'https://business.facebook.com/' },
      { name: 'Phone number ID', type: 'text', value: '2000000000000002', role: 'id', env: 'WHATSAPP_PHONE_NUMBER_ID' },
      { name: 'Token de pruebas', type: 'hidden', value: 'EAAGpruebas', role: 'token', env: 'WHATSAPP_TOKEN', environment: 'pruebas', expiresAt: exp, note: '24 h' }
    ]
  });
  assert.equal(e.kind, 'service');
  assert.equal(e.secret, '');
  assert.deepEqual(e.projects, ['Nemulo', 'Asistente']);
  assert.equal(e.customFields![0].environment, 'producción');
  assert.equal(e.customFields![2].expiresAt, exp);
  assert.equal(isPasswordEntry(e), false, 'sin contraseña no entra en salud');
  assert.equal(effectiveExpiry(e), exp);

  const pub = toPublic(e);
  assert.equal(JSON.stringify(pub).includes('EAAG'), false, 'ningún valor oculto sale hacia la interfaz');
  assert.equal(pub.customFields[0].env, 'WHATSAPP_TOKEN');
  assert.equal(pub.customFields[0].environment, 'producción');
  assert.equal(pub.customFields[2].note, '24 h');
  assert.deepEqual(pub.projects, ['Nemulo', 'Asistente']);

  await assert.rejects(m.ops.add('', { kind: 'service', label: 'X', customFields: [{ name: 'a', type: 'hidden', value: 'b', env: '1MAL' }] }), /invalid-env-name/);
  await assert.rejects(m.ops.add('', { kind: 'service', label: 'X', customFields: [{ name: 'a', type: 'hidden', value: 'b', link: 'javascript:alert(1)' }] }), /invalid-url/);

  // Con contraseña de acceso sí cuenta para salud.
  const g = await m.ops.add('Contraseña-Ficticia-9', { kind: 'service', label: 'GitHub' });
  assert.equal(isPasswordEntry(g), true);
  assert.equal(m.data.schemaVersion, SCHEMA_VERSION);
});

test('cambiar el valor de una credencial deja la versión anterior en el historial y se puede restaurar', async () => {
  const m = memoryOps();
  const e = await m.ops.add('', { kind: 'service', label: 'Twilio', customFields: [{ name: 'Auth token', type: 'hidden', value: 'uno', env: 'TWILIO_AUTH_TOKEN' }] });
  const f = e.customFields![0];
  const v2 = await m.ops.updateMeta(e.id, { customFields: [{ ...f, value: 'dos' }] });
  assert.notEqual(v2.id, e.id);
  const hist = await m.ops.history(v2.id);
  assert.equal(hist.length, 2);
  const restored = await m.ops.restoreVersion(e.id);
  assert.ok(restored, 'una ficha sin contraseña también se restaura');
  assert.equal(restored!.customFields![0].value, 'uno');
  assert.equal(restored!.customFields![0].env, 'TWILIO_AUTH_TOKEN');
});

test('.env por proyecto y entorno: une varias fichas y deja fuera otros entornos', async () => {
  const m = memoryOps();
  await m.ops.add('', { kind: 'service', label: 'Meta', projects: ['Nemulo'], customFields: [
    { name: 'Token', type: 'hidden', value: 'prod-token', env: 'WHATSAPP_TOKEN', environment: 'producción' },
    { name: 'Token pruebas', type: 'hidden', value: 'dev-token', env: 'WHATSAPP_TOKEN', environment: 'pruebas' },
    { name: 'App ID', type: 'text', value: '123', env: 'META_APP_ID' },
    { name: 'Consola', type: 'url', value: 'https://business.facebook.com/' }
  ] });
  await m.ops.add('', { kind: 'service', label: 'Supabase', projects: ['nemulo'], customFields: [
    { name: 'Service role', type: 'hidden', value: 'sr', env: 'SUPABASE_SERVICE_ROLE_KEY', environment: 'producción' }
  ] });
  await m.ops.add('sk-ant-ficticia', { kind: 'apiKey', label: 'Anthropic', envName: 'ANTHROPIC_API_KEY', projects: ['Nemulo'] });
  await m.ops.add('', { kind: 'service', label: 'Otro', projects: ['KeyPing'], customFields: [{ name: 'X', type: 'hidden', value: 'no', env: 'NO_ENTRA' }] });

  const prod = await m.ops.envBlock({ project: 'Nemulo', environment: 'Producción' });
  assert.deepEqual(prod.names.sort(), ['ANTHROPIC_API_KEY', 'META_APP_ID', 'SUPABASE_SERVICE_ROLE_KEY', 'WHATSAPP_TOKEN']);
  assert.match(prod.text, /WHATSAPP_TOKEN=prod-token/);
  assert.doesNotMatch(prod.text, /dev-token|NO_ENTRA/);

  const all = await m.ops.envBlock({ project: 'Nemulo' });
  assert.deepEqual(all.duplicates, ['WHATSAPP_TOKEN'], 'sin entorno, el mismo nombre en dos entornos se avisa');

  // Compatibilidad: la carpeta sigue funcionando como en la 2.0 (cadena = carpeta).
  const lines = collectEnvLines(m.data.entries, '');
  assert.ok(lines.some(l => l.name === 'ANTHROPIC_API_KEY'));
  assert.equal(formatEnv([]).count, 0);
});

test('juntar en una ficha: contraseña como acceso, API keys y notas como credenciales, adjuntos y etiquetas', async () => {
  const m = memoryOps();
  const pwd = await m.ops.add('Pass-Meta-Ficticia-1', { label: 'Meta Business', email: 'dev@ejemplo.test', folder: 'Nemulo/Meta', twoFactorEnabled: true, tags: ['meta'] });
  const tok = await m.ops.add('EAAGprod', { kind: 'apiKey', label: 'Token WhatsApp prod', envName: 'WHATSAPP_TOKEN', folder: 'Nemulo/Meta', expiresAt: 1_900_000_000_000, tags: ['prod'] });
  const note = await m.ops.add('WABA 3000', { kind: 'note', label: 'IDs de Meta', folder: 'Nemulo/Meta', pinned: true });
  const att = await m.ops.addAttachment(note.id, { name: 'verificacion.txt', mime: 'text/plain', dataBase64: Buffer.from('hola').toString('base64') });

  const res = await m.ops.mergeEntries([tok.id, pwd.id, note.id], { projects: ['Nemulo'] });
  assert.equal(res.merged, 2);
  const f = res.entry;
  assert.equal(f.kind, 'service');
  assert.equal(f.label, 'Meta Business');
  assert.equal(f.secret, 'Pass-Meta-Ficticia-1', 'la contraseña sigue siendo el acceso');
  assert.equal(f.email, 'dev@ejemplo.test');
  assert.equal(f.twoFactorEnabled, true);
  assert.equal(f.previousId, pwd.id, 'conserva el historial de la contraseña');
  assert.equal(f.customFields!.length, 2);
  const token = f.customFields!.find(x => x.role === 'apiKey')!;
  assert.equal(token.value, 'EAAGprod');
  assert.equal(token.env, 'WHATSAPP_TOKEN');
  assert.equal(token.expiresAt, 1_900_000_000_000);
  assert.equal(f.customFields!.find(x => x.name === 'IDs de Meta')!.value, 'WABA 3000');
  assert.deepEqual(f.attachments!.map(a => a.id), [att.id]);
  assert.deepEqual(f.tags, ['meta', 'prod']);
  assert.deepEqual(f.projects, ['Nemulo']);
  assert.equal(f.pinned, true);

  const active = m.data.entries.filter(e => e.active !== false);
  assert.equal(active.length, 1, 'las entradas juntadas quedan borradas');
  assert.ok(m.data.attachments![att.id], 'el contenido del adjunto sigue en la bóveda');
  const data = await m.ops.attachmentData(f.id, att.id);
  assert.equal(Buffer.from(data!.dataBase64, 'base64').toString(), 'hola');

  await assert.rejects(m.ops.mergeEntries([f.id]), /merge-needs-two/);
});

test('juntar sin contraseña crea una ficha nueva', async () => {
  const m = memoryOps();
  const a = await m.ops.add('k1', { kind: 'apiKey', label: 'Clave A', envName: 'A_KEY' });
  const b = await m.ops.add('k2', { kind: 'apiKey', label: 'Clave B', envName: 'B_KEY' });
  const res = await m.ops.mergeEntries([a.id, b.id], { label: 'Deepgram' });
  assert.equal(res.entry.label, 'Deepgram');
  assert.equal(res.entry.secret, '');
  assert.deepEqual(res.entry.customFields!.map(x => x.env), ['A_KEY', 'B_KEY']);
});

test('lectura de .env: export, comentarios, comillas y varias líneas', () => {
  const pairs = parseEnvText([
    '# comentario',
    'export TWILIO_ACCOUNT_SID=' + FAKE_SID + '',
    'TWILIO_AUTH_TOKEN="abc#def" # nota',
    "GOOGLE_PRIVATE_KEY='-----BEGIN KEY-----",
    'linea2',
    "-----END KEY-----'",
    'VACIA=',
    'SIN_IGUAL',
    'DQ="a\\nb"',
    'URL=https://x.test/#ancla',
    'PLANO=valor # comentario'
  ].join('\r\n'));
  const map = Object.fromEntries(pairs.map(p => [p.name, p.value]));
  assert.equal(map['TWILIO_ACCOUNT_SID'], '' + FAKE_SID + '');
  assert.equal(map['TWILIO_AUTH_TOKEN'], 'abc#def');
  assert.equal(map['GOOGLE_PRIVATE_KEY'], '-----BEGIN KEY-----\nlinea2\n-----END KEY-----');
  assert.equal(map['VACIA'], '');
  assert.equal(map['DQ'], 'a\nb');
  assert.equal(map['URL'], 'https://x.test/#ancla');
  assert.equal(map['PLANO'], 'valor');
  assert.equal('SIN_IGUAL' in map, false);
});

test('clasificación local por nombre y por forma del valor', () => {
  const c1 = classifyEnvVar('WHATSAPP_PHONE_NUMBER_ID', '2000000000000002');
  assert.equal(c1.serviceId, 'meta');
  assert.equal(c1.fieldName, 'Phone number ID');
  assert.equal(c1.role, 'id');
  assert.equal(c1.type, 'text');
  const c2 = classifyEnvVar('TWILIO_AUTH_TOKEN', 'x');
  assert.equal(c2.serviceId, 'twilio');
  assert.equal(c2.type, 'hidden');
  assert.equal(c2.role, 'token');
  assert.equal(classifyEnvVar('CLAVE_RARA', 'sk-ant-api03-ficticia').serviceId, 'anthropic');
  assert.equal(classifyEnvVar('DATABASE_URL', 'postgresql://u:p@db.ficticio.supabase.co:5432/postgres').serviceId, 'supabase');
  assert.equal(classifyEnvVar('DATABASE_URL', 'postgresql://u:p@db.ficticio.supabase.co:5432/postgres').type, 'hidden', 'URL con contraseña: oculta');
  assert.equal(classifyEnvVar('NEXT_PUBLIC_SUPABASE_URL', 'https://ficticio.supabase.co').type, 'text');
  assert.equal(classifyEnvVar('STRIPE_SECRET_KEY', 'sk_test_ficticio').environmentHint, 'pruebas');
  assert.equal(classifyEnvVar('NADA_CONOCIDO', 'valor').serviceId, null);
  assert.equal(humanizeEnvName('META_APP_SECRET', 'META_'), 'App secret');
});

test('importar .env: reparte en fichas existentes y nuevas, actualiza con historial y no repite', async () => {
  const m = memoryOps();
  const meta = await m.ops.add('', { kind: 'service', label: 'Meta', projects: ['Nemulo'], customFields: [
    { name: 'Token permanente', type: 'hidden', value: 'viejo', env: 'WHATSAPP_TOKEN', environment: 'producción' }
  ] });
  const text = [
    'WHATSAPP_TOKEN=nuevo',
    'WHATSAPP_PHONE_NUMBER_ID=2000000000000002',
    'TWILIO_ACCOUNT_SID=' + FAKE_SID + '',
    'TWILIO_AUTH_TOKEN=tok',
    'RARO=1',
    'RARO=2',
    'VACIA='
  ].join('\n');
  const plan = await m.ops.envImportPlan(text, { project: 'Nemulo', environment: 'producción' });
  assert.equal(JSON.stringify(plan).includes('nuevo'), false, 'el plan no lleva valores');
  assert.equal(plan.empty, 1);
  const byName = (n: string) => plan.items.find(i => i.name === n)!;
  assert.equal(byName('WHATSAPP_TOKEN').action, 'update');
  assert.equal(byName('WHATSAPP_TOKEN').target, meta.id);
  assert.equal(byName('WHATSAPP_PHONE_NUMBER_ID').action, 'add');
  assert.equal(byName('TWILIO_AUTH_TOKEN').target, 'new:twilio');
  assert.equal(byName('RARO').target, 'new:other');
  assert.equal(plan.items.filter(i => i.name === 'RARO')[1].action, 'skip', 'repetida: gana la primera');
  assert.deepEqual(plan.newFichas.sort(), ['new:other', 'new:twilio']);

  const res = await m.ops.envImport(text, { project: 'Nemulo', environment: 'producción' });
  assert.equal(res.updated, 1);
  assert.equal(res.added, 4);
  assert.equal(res.created.length, 2);
  const active = m.data.entries.filter(e => e.active !== false);
  const metaNow = active.find(e => e.label === 'Meta')!;
  assert.equal(metaNow.customFields!.find(f => f.env === 'WHATSAPP_TOKEN')!.value, 'nuevo');
  assert.equal((await m.ops.history(metaNow.id)).length, 2, 'el valor anterior queda en el historial');
  const twilio = active.find(e => e.label === 'Twilio')!;
  assert.equal(twilio.kind, 'service');
  assert.deepEqual(twilio.projects, ['Nemulo']);
  assert.equal(twilio.templateId, 'builtin:svc-twilio');
  assert.equal(twilio.customFields!.find(f => f.env === 'TWILIO_ACCOUNT_SID')!.type, 'text');

  // Segunda vez: nada cambia ni se crean versiones.
  const before = m.data.entries.length;
  const again = await m.ops.envImport(text, { project: 'Nemulo', environment: 'producción' });
  assert.equal(again.added + again.updated, 0);
  assert.equal(m.data.entries.length, before);

  // Elegir destino y saltar líneas.
  const plan2 = await m.ops.envImportPlan('X_TOKEN=1\nY=2', { targets: { 1: metaNow.id, 2: 'skip' } });
  assert.equal(plan2.items[0].target, metaNow.id);
  assert.equal(plan2.items[1].action, 'skip');
});

test('compatibilidad: bóvedas y campos 2.0 quedan idénticos; los datos 2.1 sobreviven a la lectura', () => {
  const v20 = { entries: [{ id: 'a', createdAt: 1, length: 3, classMask: 1, hash: 'h', kind: 'apiKey', envName: 'X', customFields: [{ id: 'f', name: 'N', type: 'hidden', value: 'v' }] }], schemaVersion: 2 };
  const read = parseVaultJson(JSON.stringify(v20), () => 'u');
  assert.deepEqual(read.entries[0].customFields, [{ id: 'f', name: 'N', type: 'hidden', value: 'v' }]);
  const fields = sanitizeCustomFields([{ id: 'f', name: 'N', type: 'hidden', value: 'v' }], () => 'u');
  assert.deepEqual(fields, [{ id: 'f', name: 'N', type: 'hidden', value: 'v' }], 'sin claves nuevas vacías');
  const v21 = sanitizeCustomFields([{ name: 'T', type: 'hidden', value: 'v', role: 'nada', env: 'BAD NAME', environment: '  Pruebas ', expiresAt: 5 }], () => 'u', false);
  assert.deepEqual(v21, [{ id: 'u', name: 'T', type: 'hidden', value: 'v', environment: 'pruebas' }], 'en importaciones lo no válido se descarta sin fallar');
});

test('plantillas de servicio: una por servicio del catálogo, con variables válidas', () => {
  assert.ok(SERVICE_TEMPLATES.length >= 12);
  for (const t of SERVICE_TEMPLATES) {
    assert.equal(t.kind, 'service');
    for (const f of t.fields) {
      assert.ok(f.name || f.nameKey, `${t.id}: campo sin nombre`);
      if (f.env) assert.match(f.env, /^[A-Z_][A-Z0-9_]*$/);
    }
  }
  assert.ok(SERVICE_TEMPLATES.some(t => t.id === 'builtin:svc-meta'));
  void DAY;
});

test('migración 2.0 → 2.1: copia .bak-2 idéntica antes de escribir; la .bak-1 de la 1.x no se toca', async () => {
  const { withDesktopVault } = await import('./helpers');
  const { readFileSync, existsSync, writeFileSync } = await import('fs');
  await withDesktopVault(async ({ vault, file }) => {
    await file.saveVault({ entries: [{ id: 'a', createdAt: Date.now(), length: 3, classMask: 1, hash: 'x', secret: 'abc', kind: 'apiKey' }], hashVersion: 'hmac-sha256-v1', schemaVersion: 2 });
    writeFileSync(file.legacyBackupPath(1), 'copia-1x-anterior');
    const before = readFileSync(file.vaultPath());
    const r1 = await vault.runStartupMigrations();
    assert.equal(r1.backedUp, true);
    assert.ok(readFileSync(file.legacyBackupPath(2)).equals(before), 'la copia es el archivo 2.0 byte a byte');
    assert.equal(readFileSync(file.legacyBackupPath(1), 'utf8'), 'copia-1x-anterior');
    assert.equal((await file.loadVault()).schemaVersion, SCHEMA_VERSION);
    assert.equal((await vault.runStartupMigrations()).backedUp, false);
    assert.ok(existsSync(file.legacyBackupPath(2)));
  });
});

test('importar .env: \\t literal, proyecto en fichas sin cambios y paso a oculto (revisión del PR)', async () => {
  // \t dentro de comillas dobles se queda tal cual, como en dotenv y util.parseEnv.
  const [p] = parseEnvText('TOKEN="abc\\tdef"');
  assert.equal(p.value, 'abc\\tdef');

  const m = memoryOps();
  await m.ops.envImport('WHATSAPP_TOKEN=EAAGficticio000\nDATABASE_URL=postgres://localhost/db', { project: 'A' });
  const before = (await m.ops.entries()).length;

  // Mismo valor importado para otro proyecto: la ficha entra en B sin versión nueva y su .env la incluye.
  const r = await m.ops.envImport('WHATSAPP_TOKEN=EAAGficticio000', { project: 'B' });
  assert.equal(r.same, 1);
  assert.equal(r.linked, 1);
  assert.equal((await m.ops.entries()).length, before, 'sin versión nueva');
  const metaB = (await m.ops.entries()).find(e => e.active !== false && e.label === 'Meta')!;
  assert.deepEqual(metaB.projects, ['A', 'B']);
  assert.deepEqual(collectEnvLines(await m.ops.entries(), { project: 'B' }).map(l => l.name), ['WHATSAPP_TOKEN']);

  // Una URL visible que pasa a llevar contraseña se guarda oculta y no sale hacia la interfaz.
  const db0 = (await m.ops.entries()).find(e => e.active !== false && (e.customFields || []).some(f => f.env === 'DATABASE_URL'))!;
  assert.equal(db0.customFields!.find(f => f.env === 'DATABASE_URL')!.type, 'text');
  await m.ops.envImport('DATABASE_URL=postgres://u:ficticia@localhost/db', { project: 'A' });
  const db1 = (await m.ops.entries()).find(e => e.active !== false && (e.customFields || []).some(f => f.env === 'DATABASE_URL'))!;
  assert.equal(db1.customFields!.find(f => f.env === 'DATABASE_URL')!.type, 'hidden');
  assert.equal(JSON.stringify(toPublic(db1)).includes('ficticia@'), false);
});
