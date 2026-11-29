// Una bóveda creada por el escritorio 1.3.1 sin modificar se abre igual con el escritorio actual.
// Solo se ejecuta con KP_BASELINE_DIST apuntando a la compilación 1.3.1 (dist-electron de esa versión).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ROOT } from './helpers';

const baseline = process.env.KP_BASELINE_DIST;

function load(dist: string) {
  const base = existsSync(path.join(dist, 'electron', 'vault')) ? path.join(dist, 'electron', 'vault') : path.join(dist, 'vault');
  // Módulos nuevos cada vez (también los internos): cargar la misma versión dos veces no debe
  // reutilizar el estado de la carga anterior (directorio de datos, clave de sesión).
  const root = path.dirname(base);
  for (const k of Object.keys(require.cache)) if (k.startsWith(root + path.sep)) delete require.cache[k];
  const req = (m: string) => require(path.join(base, m));
  return { paths: req('paths.js'), crypto: req('crypto.js'), vault: req('index.js'), file: req('file.js') };
}

test('vault written by desktop 1.3.1 opens unchanged with the current desktop code', { skip: !baseline && 'KP_BASELINE_DIST no definido' }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'keyping-baseline-'));
  try {
    const old = load(baseline!);
    old.paths.setDataDirForTests(dir);
    const { auth, key } = old.crypto.deriveNewAuth('Maestra-1.3.1');
    await old.crypto.commitAuth(auth);
    old.crypto.setSessionKey(key);
    const a = await old.vault.addPasswordToVault('Vieja-Uno-1!', { label: 'Antigua ñ', folder: 'F', passwordChangeUrl: 'https://x.example.com/pw' });
    await old.vault.replacePasswordForEntry(a.id, 'Vieja-Dos-2!');
    await old.vault.runStartupMigrations();
    const before = await old.vault.getVaultEntries();
    old.crypto.clearSessionKey();
    old.paths.setDataDirForTests(null);

    const cur = load(path.join(ROOT, 'dist-electron'));
    cur.paths.setDataDirForTests(dir);
    const k = await cur.crypto.verifyPasswordAndDeriveKey('Maestra-1.3.1');
    assert.ok(k, 'la contraseña maestra sigue abriendo la bóveda');
    cur.crypto.setSessionKey(k);
    await cur.vault.runStartupMigrations();
    const after = await cur.vault.getVaultEntries();
    assert.deepEqual(after, before);
    assert.equal((await cur.vault.getPasswordHistory(after.find((e: any) => e.active !== false).id)).length, 2);
    const report = await cur.vault.checkVaultIntegrity();
    assert.equal(report.status, 'ok');
    // 2.0: copia de la bóveda 1.x antes de escribir el esquema nuevo, idéntica byte a byte.
    assert.ok(existsSync(path.join(dir, 'keyping-vault.kp.bak-1')), 'copia previa a la migración');
    // Sin funciones nuevas, la exportación sigue siendo v2 y la abre 1.3.1.
    const exp = await cur.vault.exportVaultWithPassword('Export-Ficticio-1');
    assert.equal(exp.format, 'keyping-export-v2');
    // Con funciones nuevas, v3: 1.3.1 lo rechaza con error en vez de importar a medias.
    await cur.vault.addPasswordToVault('sk-ficticia-1', { label: 'Clave', kind: 'apiKey', folder: 'Empresa/API', envName: 'CLAVE' });
    const exp3 = await cur.vault.exportVaultWithPassword('Export-Ficticio-1');
    assert.equal(exp3.format, 'keyping-export-v3');
    cur.crypto.clearSessionKey();
    cur.paths.setDataDirForTests(null);

    // Volver a 1.3.1 (desinstalar 2.0): abre la bóveda 2.0 y ve todas las entradas.
    const back = load(baseline!);
    back.paths.setDataDirForTests(dir);
    const k2 = await back.crypto.verifyPasswordAndDeriveKey('Maestra-1.3.1');
    assert.ok(k2);
    back.crypto.setSessionKey(k2);
    const seen = await back.vault.getVaultEntries();
    assert.equal(seen.filter((e: any) => e.active !== false).length, 2, '1.3.1 ve las dos entradas activas');
    const v2 = await back.vault.parseImportPayload(JSON.stringify(exp), 'Export-Ficticio-1');
    assert.equal(v2.entries.length, before.length, '1.3.1 importa la exportación v2 de 2.0');
    await assert.rejects(back.vault.parseImportPayload(JSON.stringify(exp3), 'Export-Ficticio-1'));
    back.crypto.clearSessionKey();
    back.paths.setDataDirForTests(null);

    // Si con 1.3.1 se guarda algo, 1.3.1 reescribe el archivo sin los adjuntos: las entradas conservan
    // sus datos 2.0 y la comprobación de integridad de 2.0 avisa de los adjuntos que faltan.
    const cur2 = load(path.join(ROOT, 'dist-electron'));
    cur2.paths.setDataDirForTests(dir);
    cur2.crypto.setSessionKey(await cur2.crypto.verifyPasswordAndDeriveKey('Maestra-1.3.1'));
    const keyEntry = (await cur2.vault.getVaultEntries()).find((e: any) => e.kind === 'apiKey');
    await cur2.vault.addAttachment(keyEntry.id, { name: 'a.txt', dataBase64: Buffer.from('hola').toString('base64') });
    const intact = await cur2.vault.checkVaultIntegrity();
    assert.equal(intact.issues.find((i: any) => i.code === 'attachment-missing'), undefined, 'antes de 1.3.1 el adjunto está');
    cur2.crypto.clearSessionKey();
    cur2.paths.setDataDirForTests(null);
    const old2 = load(baseline!);
    old2.paths.setDataDirForTests(dir);
    old2.crypto.setSessionKey(await old2.crypto.verifyPasswordAndDeriveKey('Maestra-1.3.1'));
    await old2.vault.addPasswordToVault('Vieja-Tres-3!', { label: 'Guardada en 1.3.1' });
    old2.crypto.clearSessionKey();
    old2.paths.setDataDirForTests(null);
    const cur3 = load(path.join(ROOT, 'dist-electron'));
    cur3.paths.setDataDirForTests(dir);
    cur3.crypto.setSessionKey(await cur3.crypto.verifyPasswordAndDeriveKey('Maestra-1.3.1'));
    const kept = (await cur3.vault.getVaultEntries()).find((e: any) => e.kind === 'apiKey');
    assert.equal(kept.envName, 'CLAVE', '1.3.1 conserva los campos 2.0 de la entrada');
    const rep = await cur3.vault.checkVaultIntegrity();
    assert.deepEqual(rep.issues.find((i: any) => i.code === 'attachment-missing'), { code: 'attachment-missing', count: 1 });
    cur3.crypto.clearSessionKey();
    cur3.paths.setDataDirForTests(null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
