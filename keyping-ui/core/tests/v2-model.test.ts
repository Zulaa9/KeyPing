// KeyPing 2.0: carpetas anidadas, tipos, campos personalizados, adjuntos, .env, exportación v3 y
// migración desde 1.x con copia previa. Todo con bóvedas temporales y datos ficticios.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'fs';
import * as path from 'path';
import {
  allFolders,
  deleteFolderInVault,
  folderLineage,
  moveFolderInVault,
  normalizeFolderPath
} from '../folders';
import { classifyImport, usesV2Features } from '../export-format';
import { envQuote, formatEnv, collectEnvLines } from '../env-export';
import type { VaultData } from '../types';
import { withDesktopVault } from './helpers';
import { SCHEMA_VERSION } from '../vault-model';

test('folder paths: normalización y linaje', () => {
  assert.equal(normalizeFolderPath('  Empresa /  Tienda//Facturación '), 'Empresa/Tienda/Facturación');
  assert.equal(normalizeFolderPath(''), '');
  assert.equal(normalizeFolderPath(undefined), '');
  assert.equal(normalizeFolderPath('Juegos'), 'Juegos');
  assert.deepEqual(folderLineage('a/b/c'), ['a', 'a/b', 'a/b/c']);
  assert.ok(normalizeFolderPath('x/'.repeat(800)).length <= 1024);
});

test('folders: mover, fusionar, borrar sin perder entradas', () => {
  const v: VaultData = {
    entries: [
      { id: '1', createdAt: 1, length: 1, classMask: 1, hash: 'h', folder: 'Empresa/Tienda' },
      { id: '2', createdAt: 1, length: 1, classMask: 1, hash: 'h', folder: 'Empresa/Tienda/Correo', active: false },
      { id: '3', createdAt: 1, length: 1, classMask: 1, hash: 'h', folder: 'Empresa' },
      { id: '4', createdAt: 1, length: 1, classMask: 1, hash: 'h', folder: 'Empresan' }
    ],
    folders: ['Empresa/Tienda/Vacía', 'Otra']
  };
  assert.deepEqual(allFolders(v), ['Empresa', 'Empresa/Tienda', 'Empresa/Tienda/Vacía', 'Empresan', 'Otra']);
  assert.throws(() => moveFolderInVault(v, 'Empresa', 'Empresa/Tienda/X'), /folder-into-itself/);
  const r = moveFolderInVault(v, 'Empresa/Tienda', 'Clientes/Tienda');
  assert.equal(r.entries, 2); // también la versión antigua del historial
  assert.equal(v.entries[0].folder, 'Clientes/Tienda');
  assert.equal(v.entries[1].folder, 'Clientes/Tienda/Correo');
  assert.equal(v.entries[3].folder, 'Empresan', '«Empresan» no está dentro de «Empresa»');
  assert.ok(v.folders!.includes('Clientes/Tienda/Vacía'));
  const d = deleteFolderInVault(v, 'Clientes');
  assert.equal(d.entries, 2);
  assert.equal(v.entries[0].folder, 'Tienda');
  assert.equal(v.entries[1].folder, 'Tienda/Correo');
  const d2 = deleteFolderInVault(v, 'Tienda');
  assert.equal(d2.entries, 2);
  assert.equal(v.entries[0].folder, undefined, 'raíz = sin carpeta');
  assert.equal(v.entries[1].folder, 'Correo');
});

test('.env: comillas y duplicados', () => {
  assert.equal(envQuote('sk_live_123-abc'), 'sk_live_123-abc');
  assert.equal(envQuote('a b"c'), "'a b\"c'");
  assert.equal(envQuote('l1\nl2'), '"l1\\nl2"');
  // Con barras no cabe entre comillas dobles: comillas simples, salvo que una línea parezca otra variable.
  assert.equal(envQuote('a\\b\nfin'), "'a\\b\nfin'");
  assert.equal(envQuote('a\\b\nPATH=/tmp/x'), null);
  assert.equal(envQuote('x\nPATH=/tmp/x'), '"x\\nPATH=/tmp/x"');
  assert.equal(envQuote("it's"), '"it\'s"');
  // Nunca comillas invertidas: en un shell que haga `source` del archivo ejecutarían órdenes.
  assert.equal(envQuote("a'b$(id)"), null);
  assert.equal(envQuote("a'b`id`"), null);
  assert.equal(envQuote('a\0b'), null);
  assert.equal(envQuote('a\r\nb'), null);
  const out = formatEnv([
    { name: 'A', value: '1', entryId: 'x', source: 'secret' },
    { name: 'A', value: '2', entryId: 'y', source: 'secret' }
  ]);
  assert.equal(out.count, 1);
  assert.deepEqual(out.duplicates, ['A']);
  assert.match(out.text, /^A=1\n# A repetida/);
  const lines = collectEnvLines([
    { id: '1', createdAt: 1, length: 1, classMask: 1, hash: '', folder: 'N/A', envName: 'KEY_ONE', secret: 'v1', kind: 'apiKey' },
    { id: '2', createdAt: 1, length: 1, classMask: 1, hash: '', folder: 'N', secret: 'p', customFields: [
      { id: 'f1', name: 'TWILIO_SID', type: 'text', value: 'AC1' },
      { id: 'f2', name: 'Panel de uso', type: 'url', value: 'https://x.test' },
      { id: 'f3', name: 'TOKEN_URL', type: 'url', value: 'https://y.test' }
    ] },
    { id: '3', createdAt: 1, length: 1, classMask: 1, hash: '', folder: 'Otra', envName: 'NO', secret: 'z' },
    { id: '4', createdAt: 1, length: 1, classMask: 1, hash: '', folder: 'N', envName: 'OLD', secret: 'z', active: false }
  ], 'N');
  assert.deepEqual(lines.map(l => l.name), ['TWILIO_SID', 'KEY_ONE']);
});

test('desktop: tipos, salud solo con contraseñas, campos ocultos con historial', async () => {
  await withDesktopVault(async ({ vault }) => {
    const pwd = await vault.addPasswordToVault('Contraseña-Ficticia-1!', { label: 'Web' });
    const key = await vault.addPasswordToVault('sk_test_Contraseña-Ficticia-1!', {
      label: 'Twilio', kind: 'apiKey', folder: ' Empresa / Barberia ', envName: 'TWILIO_AUTH_TOKEN', tags: ['producción', 'Producción', ' '],
      expiresAt: Date.UTC(2027, 0, 15),
      customFields: [
        { name: 'Panel de uso', type: 'url', value: 'https://console.twilio.example/usage' },
        { name: 'Account SID', type: 'hidden', value: 'AC-ficticio-1' }
      ]
    });
    assert.equal(key.kind, 'apiKey');
    assert.equal(key.folder, 'Empresa/Barberia');
    assert.deepEqual(key.tags, ['producción']);
    assert.equal(key.customFields.length, 2);
    await assert.rejects(vault.addPasswordToVault('', { kind: 'apiKey' }), /invalid-password/);
    await assert.rejects(vault.addPasswordToVault('x', { kind: 'apiKey', customFields: [{ name: 'u', type: 'url', value: 'javascript:alert(1)' }] }), /invalid-url/);
    await assert.rejects(vault.addPasswordToVault('x', { kind: 'apiKey', envName: '1-MAL' }), /invalid-env-name/);
    const note = await vault.addPasswordToVault('código-1\ncódigo-2\n'.repeat(500), { label: 'Recuperación', kind: 'note' });
    assert.equal(note.kind, 'note');
    const doc = await vault.addPasswordToVault('', { label: 'Contrato', kind: 'document' });
    assert.equal(doc.secret, '');

    const hashes = await vault.getPasswordHashes();
    assert.deepEqual(hashes.map((h: any) => h.id), [pwd.id], 'la salud y los duplicados solo ven contraseñas');

    // Cambiar un campo oculto crea versión; cambiar uno visible, no.
    const hidden = key.customFields.find((f: any) => f.type === 'hidden');
    const v2 = await vault.updateEntryMeta(key.id, {
      customFields: key.customFields.map((f: any) => (f.id === hidden.id ? { ...f, value: 'AC-ficticio-2' } : f))
    });
    assert.notEqual(v2.id, key.id);
    assert.equal(v2.previousId, key.id);
    assert.equal(await vault.getCustomFieldValue(v2.id, hidden.id), 'AC-ficticio-2');
    const v3 = await vault.updateEntryMeta(v2.id, { label: 'Twilio prod', pinned: true });
    assert.equal(v3.id, v2.id);
    assert.equal(v3.pinned, true);
    const restored = await vault.restorePasswordVersion(key.id);
    assert.equal(await vault.getCustomFieldValue(restored.id, hidden.id), 'AC-ficticio-1');
    assert.equal(restored.label, 'Twilio prod', 'los metadatos visibles se conservan');
    assert.equal((await vault.getPasswordHistory(restored.id)).length, 3);

    // Quitar la caducidad y el tipo
    const noExp = await vault.updateEntryMeta(restored.id, { expiresAt: null });
    assert.equal(noExp.expiresAt, undefined);
    await assert.rejects(vault.updateEntryMeta(doc.id, { kind: 'password' }), /invalid-password/);
  });
});

test('desktop: adjuntos cifrados, límites, huella y borrado real', async () => {
  await withDesktopVault(async ({ vault, paths }) => {
    const e = await vault.addPasswordToVault('', { label: 'Escaneo', kind: 'document' });
    const content = Buffer.from('CLAVE-DE-RECUPERACION-FICTICIA-0001\n'.repeat(1000));
    const meta = await vault.addAttachment(e.id, { name: 'recuperacion.txt', mime: 'text/plain', dataBase64: content.toString('base64') });
    assert.equal(meta.size, content.length);
    assert.match(meta.sha256, /^[0-9a-f]{64}$/);
    const raw = readFileSync(path.join(paths.dataDir(), 'keyping-vault.kp'));
    assert.ok(!raw.includes(Buffer.from('CLAVE-DE-RECUPERACION')), 'el adjunto no queda en claro en disco');
    assert.ok(!raw.includes(Buffer.from(content.toString('base64').slice(0, 40))), 'ni en base64');
    const got = await vault.getAttachmentData(e.id, meta.id);
    assert.equal(Buffer.from(got.dataBase64, 'base64').toString(), content.toString());
    const integ = await vault.checkVaultIntegrity();
    assert.equal(integ.status, 'ok', 'una bóveda con adjuntos íntegros no da avisos');

    const big = Buffer.alloc(5 * 1024 * 1024 + 1, 1).toString('base64');
    await assert.rejects(vault.addAttachment(e.id, { name: 'grande.bin', dataBase64: big }), /attachment-too-large/);
    const four = Buffer.alloc(4 * 1024 * 1024, 7).toString('base64');
    for (let i = 0; i < 6; i++) await vault.addAttachment(e.id, { name: `p${i}.bin`, dataBase64: four });
    await assert.rejects(vault.addAttachment(e.id, { name: 'p7.bin', dataBase64: four }), /attachment-vault-full/);
    const usage = await vault.getAttachmentUsage();
    assert.ok(usage.used <= usage.limit);

    // El adjunto sigue en versiones anteriores del historial hasta que se quita: entonces desaparece de todas.
    const v2 = await vault.replacePasswordForEntry(e.id, 'nota nueva');
    assert.equal(v2.attachments.length, 7);
    assert.equal(await vault.renameAttachment(v2.id, meta.id, 'recuperación.txt'), true);
    assert.equal(await vault.removeAttachment(v2.id, meta.id), true);
    assert.equal(await vault.getAttachmentData(e.id, meta.id), null);
    const all = await vault.getVaultEntries();
    assert.ok(all.every((x: any) => !(x.attachments || []).some((a: any) => a.id === meta.id)));
  });
});

test('desktop: carpetas persistentes y .env', async () => {
  await withDesktopVault(async ({ vault }) => {
    await vault.createFolder('Empresa/Tienda/Vacía');
    await vault.addPasswordToVault('sk-ficticia-1', { kind: 'apiKey', folder: 'Empresa', envName: 'OPENAI_API_KEY' });
    await vault.addPasswordToVault('tok "raro"', { kind: 'apiKey', folder: 'Empresa/Barberia', envName: 'TWILIO_AUTH_TOKEN' });
    assert.deepEqual(await vault.listFolders(), ['Empresa', 'Empresa/Barberia', 'Empresa/Tienda', 'Empresa/Tienda/Vacía']);
    await vault.moveFolder('Empresa/Tienda', 'Clientes/Tienda');
    assert.deepEqual(await vault.listFolders(), ['Clientes', 'Clientes/Tienda', 'Clientes/Tienda/Vacía', 'Empresa', 'Empresa/Barberia']);
    const env = await vault.getEnvBlock('Empresa', 'prueba');
    assert.equal(env.count, 2);
    assert.equal(env.text, "# prueba\nOPENAI_API_KEY=sk-ficticia-1\nTWILIO_AUTH_TOKEN='tok \"raro\"'\n");
    await vault.deleteFolder('Clientes/Tienda/Vacía');
    assert.ok(!(await vault.listFolders()).includes('Clientes/Tienda/Vacía'));
  });
});

test('export/import 2.0: v3 con adjuntos y carpetas; v2 si no hay nada nuevo', async () => {
  let payload: any;
  await withDesktopVault(async ({ vault }) => {
    await vault.addPasswordToVault('Solo-Contraseña-1!', { label: 'Antigua', folder: 'Juegos' });
    const plain = await vault.exportVaultWithPassword('Export-Ficticio-1');
    assert.equal(plain.format, 'keyping-export-v2', 'sin funciones nuevas sigue siendo compatible con 1.x');

    const e = await vault.addPasswordToVault('', { label: 'Doc', kind: 'document', folder: 'Empresa/Tienda' });
    await vault.addAttachment(e.id, { name: 'a.txt', dataBase64: Buffer.from('hola').toString('base64') });
    await vault.createFolder('Empresa/Vacía');
    payload = await vault.exportVaultWithPassword('Export-Ficticio-1');
    assert.equal(payload.format, 'keyping-export-v3');
    assert.equal(classifyImport(JSON.stringify(payload)).kind, 'master');
  });
  await withDesktopVault(async ({ vault }) => {
    const parsed = await vault.parseImportPayload(JSON.stringify(payload), 'Export-Ficticio-1');
    assert.equal(parsed.entries.length, 2);
    assert.ok(parsed.extras.attachments);
    // Fusionar dos veces: ids de adjunto nuevos, sin choques, contenido intacto.
    await vault.mergeVaultEntries(parsed.entries, parsed.extras);
    await vault.mergeVaultEntries(parsed.entries, parsed.extras);
    const docs = (await vault.getVaultEntries()).filter((x: any) => x.kind === 'document');
    assert.equal(docs.length, 2);
    assert.notEqual(docs[0].attachments[0].id, docs[1].attachments[0].id);
    for (const d of docs) {
      const got = await vault.getAttachmentData(d.id, d.attachments[0].id);
      assert.equal(Buffer.from(got.dataBase64, 'base64').toString(), 'hola');
    }
    assert.ok((await vault.listFolders()).includes('Empresa/Vacía'));
    // Sobrescribir conserva ids
    const n = await vault.overwriteVaultWithEntries(parsed.entries, parsed.extras);
    assert.equal(n, 2);
    const doc = (await vault.getVaultEntries()).find((x: any) => x.kind === 'document');
    assert.ok(await vault.getAttachmentData(doc.id, doc.attachments[0].id));
  });
});

test('versión 1.x rechaza un .kpenc v3 en vez de perder datos', () => {
  // classifyImport de 1.3.1 solo acepta 'keyping-export-v2'; reproducimos su condición.
  const v3 = { format: 'keyping-export-v3', enc: 'master', iterations: 600000, salt: 'AA==', data: 'AA==' };
  const accepted131 = v3.format === 'keyping-export-v2' || Array.isArray((v3 as any).entries);
  assert.equal(accepted131, false);
  assert.equal(usesV2Features({ entries: [{ id: '1', createdAt: 1, length: 1, classMask: 1, hash: '' }] }), false);
  assert.equal(usesV2Features({ entries: [{ id: '1', createdAt: 1, length: 1, classMask: 1, hash: '', tags: ['x'] }] }), true);
});

test('migración 1.x → 2.0: copia cifrada idéntica antes de escribir, idempotente', async () => {
  await withDesktopVault(async ({ vault, file }) => {
    // Bóveda 1.x: sin schemaVersion.
    await file.saveVault({ entries: [{ id: 'a', createdAt: Date.now(), length: 3, classMask: 1, hash: 'x', secret: 'abc', folder: 'Trabajo/Cliente' }], hashVersion: 'hmac-sha256-v1' });
    const before = readFileSync(file.vaultPath());
    const r1 = await vault.runStartupMigrations();
    assert.equal(r1.backedUp, true);
    assert.ok(readFileSync(file.legacyBackupPath()).equals(before), 'la copia es el archivo 1.x byte a byte');
    const after = await file.loadVault();
    assert.equal(after.schemaVersion, SCHEMA_VERSION);
    assert.equal(after.entries[0].folder, 'Trabajo/Cliente', 'un nombre antiguo con «/» pasa a subcarpeta sin cambiar el dato');
    const r2 = await vault.runStartupMigrations();
    assert.equal(r2.backedUp, false);
    assert.ok(existsSync(file.legacyBackupPath()));
    assert.equal((await vault.checkVaultIntegrity()).status, 'ok');
  });
});

test('móvil: alta por tipo, campos ocultos fuera de la lista y .kpenc v3 entre escritorio y móvil', async () => {
  const { KeypingService } = await import('../keyping-service');
  const { webCrypto } = await import('../web-crypto');
  const { MemoryStore, FakeNative } = await import('./helpers');
  const native = new FakeNative();
  const svc = new KeypingService('android', new MemoryStore(), webCrypto, native);
  await svc.authSetup('Maestra-Movil-123');

  // Sin nada de 2.0 se exporta en v2 (lo abre KeyPing 1.3).
  await svc.savePassword('Gato-Azul-77!', 'Correo', undefined, undefined, undefined, undefined, 'Personal');
  assert.equal((await svc.exportVault('master', 'Maestra-Movil-123')).format, 'keyping-export-v2');

  const key = await svc.createEntry('sk-ficticia-1', {
    kind: 'apiKey', label: 'Proveedor', folder: 'Empresa/API', envName: 'PROVEEDOR_KEY', tags: ['produccion'],
    customFields: [{ name: 'Uso', type: 'url', value: 'https://uso.ejemplo.test' }, { name: 'Org', type: 'hidden', value: 'org-secreta' }]
  });
  assert.equal(key.kind, 'apiKey');
  const listed = (await svc.listPasswords()).find((e: any) => e.id === key.id);
  const hidden = listed.customFields.find((f: any) => f.type === 'hidden');
  assert.equal(hidden.value, undefined, 'el valor oculto no sale en la lista');
  assert.equal(hidden.length, 'org-secreta'.length);
  assert.equal(await svc.getFieldValue(key.id, hidden.id), 'org-secreta');
  assert.equal(await svc.copyField(key.id, hidden.id), true);
  assert.equal(native.clipboard, 'org-secreta');
  assert.ok((await svc.listFolders()).includes('Empresa/API'));

  // Editar sin campos conserva los que hay; una nota admite texto largo al cambiarla.
  const moved = await svc.updateEntry(key.id, { folder: 'Empresa/Claves' });
  assert.equal(moved.customFields.length, 2);
  const note = await svc.createEntry('línea 1\nlínea 2', { kind: 'note', label: 'Códigos' });
  const longText = 'x'.repeat(5000);
  const note2 = await svc.updatePassword(note.id, longText);
  assert.equal(await svc.getPassword(note2.id), longText);

  // Del escritorio al móvil: .kpenc v3 con adjunto y carpeta vacía.
  let payload: any;
  await withDesktopVault(async ({ vault }) => {
    const d = await vault.addPasswordToVault('', { label: 'Clave de recuperación', kind: 'document', folder: 'Empresa/Docs' });
    await vault.addAttachment(d.id, { name: 'clave.txt', mime: 'text/plain', dataBase64: Buffer.from('123-456 (ficticia)').toString('base64') });
    await vault.createFolder('Empresa/Vacía');
    payload = await vault.exportVaultWithPassword('Export-Ficticio-1');
  });
  assert.equal(payload.format, 'keyping-export-v3');
  const pre = await svc.parseImport(JSON.stringify(payload), 'Export-Ficticio-1');
  assert.equal(pre.entries.length, 1);
  await svc.importVault('merge', [{ idx: 0 }]);
  const doc = (await svc.listPasswords()).find((e: any) => e.kind === 'document');
  assert.ok(doc, 'documento importado');
  const prev = await svc.previewAttachment(doc.id, doc.attachments[0].id);
  assert.deepEqual(prev, { kind: 'text', text: '123-456 (ficticia)' });
  assert.ok((await svc.listFolders()).includes('Empresa/Vacía'));
  const integ = await svc.checkVaultIntegrity();
  assert.equal(integ.issues.find((i: any) => i.code === 'attachment-missing'), undefined, 'adjunto íntegro: sin aviso');

  // Y del móvil de vuelta: ahora sí v3.
  assert.equal((await svc.exportVault('master', 'Maestra-Movil-123')).format, 'keyping-export-v3');
  svc.lockNow();
  assert.equal(await svc.getFieldValue(key.id, hidden.id), null, 'bloqueado no da valores');
});

// Lo que KeyPing escribe en un .env lo tienen que leer igual dotenv y `util.parseEnv` de Node.
test('.env: el valor se lee igual con util.parseEnv y dotenv', () => {
  const values = [
    'sk_live_123-abc', 'con espacios', 'a"b', 'barra\\final\\', 'barra\\n literal', 'a#b', "it's",
    'mezcla \'"` todo', '-----BEGIN KEY-----\nAAA=\n-----END KEY-----', '  bordes  ', 'x=y', '', 'ñandú €'
  ];
  const lines = values.map((value, i) => ({ name: `V${i}`, value, entryId: String(i), source: 'secret' as const }));
  const out = formatEnv(lines, 'KeyPing · prueba');
  const parsers: Array<[string, (t: string) => Record<string, string>]> = [];
  const util = require('node:util');
  if (typeof util.parseEnv === 'function') parsers.push(['util.parseEnv', util.parseEnv]);
  try { const dotenv = require('dotenv'); parsers.push(['dotenv', (t: string) => dotenv.parse(t)]); } catch { /* sin dotenv */ }
  assert.ok(parsers.length, 'hay al menos un lector de .env');
  for (const [who, parse] of parsers) {
    const parsed = parse(out.text);
    lines.forEach(l => {
      if (out.skipped.includes(l.name)) assert.equal(parsed[l.name], undefined, `${who}: ${l.name} omitida`);
      else assert.equal(parsed[l.name], l.value, `${who}: ${l.name} = ${JSON.stringify(l.value)}`);
    });
  }
  assert.deepEqual(out.skipped, ['V3', 'V7']);
  assert.ok(!out.text.includes('mezcla'), 'una variable omitida no deja su valor en el texto');
  assert.equal(out.count, values.length - 2);
  assert.deepEqual(out.names, lines.map(l => l.name).filter(n => n !== 'V3' && n !== 'V7'));
});
