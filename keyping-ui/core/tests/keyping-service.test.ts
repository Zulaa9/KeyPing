// Comportamiento del servicio móvil (mismo contrato que el preload del escritorio).
import test from 'node:test';
import assert from 'node:assert/strict';
import { KeypingService, AUTH_FILE, VAULT_FILE, PENDING_VAULT_FILE } from '../keyping-service';
import { webCrypto } from '../web-crypto';
import { FakeNative, MemoryStore } from './helpers';

function service(now = () => Date.now()) {
  const store = new MemoryStore();
  const native = new FakeNative();
  return { store, native, svc: new KeypingService('android', store, webCrypto, native, now) };
}

test('setup, lock, unlock and progressive delays', async () => {
  let t = 1_800_000_000_000;
  const { svc, store } = service(() => t);
  assert.equal(await svc.hasVault(), false);
  await assert.rejects(svc.authSetup('corta'));
  assert.deepEqual(await svc.authSetup('Maestra-Movil-123'), { ok: true });
  const auth = JSON.parse((await store.read(AUTH_FILE))!);
  assert.equal(auth.iterations, 600000);
  assert.equal(auth.salt.length, 64);
  await svc.savePassword('Secreto-Uno-1', 'Uno');
  assert.ok(!(await store.read(VAULT_FILE))!.includes('Secreto'));
  await svc.sessionLock();
  assert.deepEqual(await svc.listPasswords(), []);
  await assert.rejects(svc.savePassword('x', 'y'), /Session locked/);
  for (let i = 0; i < 3; i++) assert.deepEqual(await svc.authUnlock('mala'), { ok: false, reason: 'invalid' });
  const fourth = await svc.authUnlock('mala');
  assert.equal(fourth.ok, false);
  assert.equal((fourth as any).reason, 'cooldown');
  assert.equal((fourth as any).remainingMs, 5000);
  assert.equal(((await svc.authUnlock('Maestra-Movil-123')) as any).reason, 'cooldown');
  t += 5001;
  assert.deepEqual(await svc.authUnlock('Maestra-Movil-123'), { ok: true });
  assert.equal((await svc.listPasswords()).length, 1);
  assert.equal((await svc.getMainCooldown()).failedAttempts, 0);
});

test('attempt counter survives a restart', async () => {
  const { svc, store, native } = service();
  await svc.authSetup('Maestra-Movil-123');
  await svc.sessionLock();
  for (let i = 0; i < 4; i++) await svc.authUnlock('mala');
  await new Promise(r => setTimeout(r, 10));
  const again = new KeypingService('android', store, webCrypto, native);
  assert.equal(((await again.authUnlock('Maestra-Movil-123')) as any).reason, 'cooldown');
});

test('change master password re-encrypts the vault', async () => {
  const { svc } = service();
  await svc.authSetup('Maestra-Movil-123');
  await svc.savePassword('Secreto-Uno-1', 'Uno');
  assert.deepEqual(await svc.authChange('Maestra-Movil-123', 'Nueva-Maestra-456'), { ok: true });
  await svc.sessionLock();
  assert.equal((await svc.authUnlock('Maestra-Movil-123') as any).ok, false);
  assert.deepEqual(await svc.authUnlock('Nueva-Maestra-456'), { ok: true });
  const [e] = await svc.listPasswords();
  assert.equal(await svc.getPassword(e.id), 'Secreto-Uno-1');
});

test('entries, history, folders, check, clipboard, links and lock notification', async () => {
  const { svc, native } = service();
  await svc.authSetup('Maestra-Movil-123');
  const a = await svc.savePassword('Gato-Azul-77!', 'Correo', 'mail.example.com', 'https://mail.example.com/pw', 'u', 'u@e.com', 'Trabajo');
  assert.equal(a.loginUrl, 'https://mail.example.com');
  assert.ok(!('secret' in a));
  await assert.rejects(svc.savePassword('x1', 'mal', 'javascript:alert(1)'), /invalid-url/);
  const a2 = await svc.updatePassword(a.id, 'Gato-Azul-78!');
  const moved = await svc.updateMeta(a2.id, 'Correo', a2.loginUrl, a2.passwordChangeUrl, 'u', 'u@e.com', 'Personal');
  assert.equal(moved.folder, 'Personal');
  const hist = await svc.getPasswordHistory(a2.id);
  assert.equal(hist.length, 2);
  await svc.restorePasswordVersion(hist[1].id);
  assert.equal((await svc.getPasswordHistory(a2.id)).length, 3);
  const check = await svc.checkCandidate('Gato-Azul-79!');
  assert.ok(check.codes.some((c: any) => c.code === 'similarHigh'));
  assert.equal((await svc.checkCandidate('password1')).level, 'danger');
  assert.equal(await svc.copyPassword(a2.id), true);
  assert.equal(native.copies.at(-1)!.ttlMs, 20000);
  assert.equal(await svc.openExternal('https://mail.example.com/pw'), true);
  assert.equal(await svc.openExternal('javascript:alert(1)'), false);
  assert.equal(await svc.openExternal('file:///etc/passwd'), false);
  assert.deepEqual(native.opened, ['https://mail.example.com/pw']);
  let locked = 0;
  svc.onSessionLocked(() => locked++);
  svc.lockNow();
  assert.equal(locked, 1);
  assert.equal(native.clipboard, null);
  const integrityLocked = svc.checkVaultIntegrity();
  await assert.rejects(integrityLocked, /Session locked/);
});

test('integrity report and compaction', async () => {
  const { svc } = service();
  await svc.authSetup('Maestra-Movil-123');
  const e = await svc.savePassword('Uno-Uno-1', 'x');
  let cur = e;
  for (let i = 0; i < 4; i++) cur = await svc.updatePassword(cur.id, `Uno-Uno-${i + 2}`);
  const rep = await svc.checkVaultIntegrity();
  assert.equal(rep.status, 'ok');
  assert.equal(rep.entries, 5);
  const res = await svc.compactVault(false, 2);
  assert.equal(res.removed, 3);
  assert.equal((await svc.compactVault(true)).removed, 1);
});

test('merge import with selection keeps the selected history chain', async () => {
  const { svc } = service();
  await svc.authSetup('Maestra-Movil-123');
  const e = await svc.savePassword('Uno-Uno-1', 'x');
  await svc.updatePassword(e.id, 'Uno-Uno-2');
  const file = JSON.stringify((await svc.exportVault('master', 'Exporta-1', true)).payload);
  const preview = await svc.parseImport(file, 'Exporta-1');
  const idx = preview.entries.findIndex((p: any) => p.active !== false);
  const r = await svc.importVault('merge', [{ idx, label: 'Copia' }]);
  assert.equal(r.imported, 1);
  assert.equal((await svc.listPasswords()).length, 2);
});

test('a lock during unlock derivation keeps the session closed', async () => {
  const { svc } = service();
  await svc.authSetup('Maestra-Movil-123');
  await svc.savePassword('Secreto-Uno-1', 'Uno');
  await svc.sessionLock();
  const pending = svc.authUnlock('Maestra-Movil-123');
  svc.lockNow(true);
  assert.deepEqual(await pending, { ok: false, reason: 'error' });
  assert.deepEqual(await svc.listPasswords(), []);
  assert.deepEqual(await svc.authUnlock('Maestra-Movil-123'), { ok: true });
  assert.equal((await svc.listPasswords()).length, 1);
});

test('a failed promotion keeps the pending vault for the next unlock', async () => {
  const { svc, store } = service();
  await svc.authSetup('Maestra-Movil-123');
  await svc.savePassword('Secreto-Uno-1', 'Uno');
  // La promoción de la bóveda pendiente falla (almacenamiento lleno) tras guardar el auth nuevo.
  let failVault = false;
  const write = store.write.bind(store);
  store.write = async (name: string, data: string) => {
    if (failVault && name === VAULT_FILE) throw new Error('ENOSPC');
    await write(name, data);
  };
  failVault = true;
  assert.equal((await svc.authChange('Maestra-Movil-123', 'Nueva-Maestra-456')).ok, false);
  await svc.sessionLock();
  await svc.authUnlock('Nueva-Maestra-456');
  assert.ok((await store.read(PENDING_VAULT_FILE)) !== null, 'el pendiente debe conservarse');
  failVault = false;
  await svc.sessionLock();
  assert.deepEqual(await svc.authUnlock('Nueva-Maestra-456'), { ok: true });
  assert.equal(await store.read(PENDING_VAULT_FILE), null);
  const [e] = await svc.listPasswords();
  assert.equal(await svc.getPassword(e.id), 'Secreto-Uno-1');
});

test('exportación: la contraseña del archivo exige la misma longitud mínima que la maestra', async () => {
  const { svc } = service();
  await svc.authSetup('Maestra-Movil-123');
  await svc.savePassword('Uno-Uno-1', 'x');
  await assert.rejects(() => svc.exportVault('master', 'corta-1', true), /Password required/);
  assert.equal((await svc.exportVault('master', 'larga-12', true)).enc, 'master');
});

// Bóveda tal como la dejaba KeyPing 2.0: clave con PBKDF2-HMAC-SHA512 y kp-auth.json sin el campo kdf.
async function legacyPbkdf2Store(store: MemoryStore, password: string, vaultJson: string): Promise<void> {
  const enc = async (key: Uint8Array, text: string) => {
    const iv = webCrypto.randomBytes(12);
    const { ciphertext, tag } = await webCrypto.aesGcmEncrypt(key, iv, new TextEncoder().encode(text));
    return Buffer.concat([iv, tag, ciphertext]);
  };
  const salt = webCrypto.randomBytes(32);
  const key = await webCrypto.pbkdf2(password, salt, 600_000, 32, 'sha512');
  const check = (await enc(key, 'keyping-master-check')).toString('hex');
  await store.write(AUTH_FILE, JSON.stringify({ salt: Buffer.from(salt).toString('hex'), iterations: 600_000, check }));
  await store.write(VAULT_FILE, (await enc(key, vaultJson)).toString('base64'));
}

test('Argon2id: las bóvedas nuevas lo usan y las de PBKDF2 se migran al desbloquear sin perder nada', async () => {
  const fresh = service();
  await fresh.svc.authSetup('Maestra-Movil-123');
  const created = JSON.parse((await fresh.store.read(AUTH_FILE))!);
  assert.equal(created.kdf, 'argon2id');
  assert.deepEqual(created.argon2, { m: 65536, t: 2, p: 1 });

  const { svc, store } = service();
  await fresh.svc.savePassword('Secreto-Antiguo-1', 'Antigua');
  const vaultJson = await (fresh.svc as any).ops.exportJson(true);
  await legacyPbkdf2Store(store, 'Maestra-Vieja-123', vaultJson);
  const before = (await store.read(VAULT_FILE))!;
  assert.equal(JSON.parse((await store.read(AUTH_FILE))!).kdf, undefined);

  assert.deepEqual(await svc.authUnlock('mala-mala'), { ok: false, reason: 'invalid' });
  assert.equal(JSON.parse((await store.read(AUTH_FILE))!).kdf, undefined, 'una contraseña incorrecta no migra nada');
  assert.deepEqual(await svc.authUnlock('Maestra-Vieja-123'), { ok: true });
  const after = JSON.parse((await store.read(AUTH_FILE))!);
  assert.equal(after.kdf, 'argon2id');
  assert.notEqual(await store.read(VAULT_FILE), before, 'la bóveda queda cifrada con la clave nueva');
  assert.equal(await store.read(PENDING_VAULT_FILE), null);
  assert.deepEqual((await svc.listPasswords()).map((e: any) => e.label), ['Antigua']);

  // Tras bloquear, la misma contraseña abre con Argon2id y los datos siguen ahí.
  await svc.sessionLock();
  assert.deepEqual(await svc.authUnlock('Maestra-Vieja-123'), { ok: true });
  assert.deepEqual((await svc.listPasswords()).map((e: any) => e.label), ['Antigua']);
  assert.equal(await svc.authVerify('Maestra-Vieja-123'), true);
});

test('Argon2id: una migración interrumpida se completa en el siguiente desbloqueo', async () => {
  const fresh = service();
  await fresh.svc.authSetup('Maestra-Movil-123');
  await fresh.svc.savePassword('Secreto-Antiguo-1', 'Antigua');
  const { svc, store } = service();
  await legacyPbkdf2Store(store, 'Maestra-Vieja-123', await (fresh.svc as any).ops.exportJson(true));
  // La app se cierra justo después de guardar el kp-auth.json nuevo: queda la bóveda pendiente sin promover.
  const write = store.write.bind(store);
  let authWritten = false;
  store.write = async (name: string, data: string) => {
    if (authWritten && name === VAULT_FILE) throw new Error('corte');
    await write(name, data);
    if (name === AUTH_FILE) authWritten = true;
  };
  await svc.authUnlock('Maestra-Vieja-123');
  store.write = write;
  assert.notEqual(await store.read(PENDING_VAULT_FILE), null);
  const again = new KeypingService('android', store, webCrypto, new FakeNative());
  assert.equal((await again.authUnlock('Maestra-Vieja-123')).ok, true);
  assert.equal(await store.read(PENDING_VAULT_FILE), null);
  assert.deepEqual((await again.listPasswords()).map((e: any) => e.label), ['Antigua']);
});

test('Argon2id: parámetros fuera de rango o un KDF desconocido invalidan el archivo (nunca se baja a PBKDF2)', async () => {
  const { svc, store } = service();
  await svc.authSetup('Maestra-Movil-123');
  await svc.sessionLock();
  const good = JSON.parse((await store.read(AUTH_FILE))!);
  for (const bad of [{ kdf: 'scrypt' }, { argon2: { m: 8, t: 1, p: 1 } }, { argon2: { m: 4_000_000, t: 1, p: 1 } }, { argon2: { m: 65536, t: 99, p: 1 } }, { argon2: null }]) {
    await store.write(AUTH_FILE, JSON.stringify({ ...good, ...bad }));
    const r = await new KeypingService('android', store, webCrypto, new FakeNative()).authUnlock('Maestra-Movil-123');
    assert.equal(r.ok, false, JSON.stringify(bad));
    await store.remove('kp-attempts.json'); // sin esperas entre casos
  }
  await store.write(AUTH_FILE, JSON.stringify(good));
  assert.equal((await new KeypingService('android', store, webCrypto, new FakeNative()).authUnlock('Maestra-Movil-123')).ok, true);
});

test('una exportación nativa hecha antes de migrar o de cambiar la contraseña se sigue pudiendo importar', async () => {
  const fresh = service();
  await fresh.svc.authSetup('Maestra-Movil-123');
  await fresh.svc.savePassword('Secreto-Antiguo-1', 'Antigua');
  const { svc, store } = service();
  await legacyPbkdf2Store(store, 'Maestra-Vieja-123', await (fresh.svc as any).ops.exportJson(true));
  // Exportación nativa «de la 2.0»: cifrada con la clave PBKDF2 de entonces (la misma que cifra la bóveda antigua).
  const nativeBefore = JSON.stringify({ data: (await store.read(VAULT_FILE))! });

  assert.deepEqual(await svc.authUnlock('Maestra-Vieja-123'), { ok: true });
  const auth = JSON.parse((await store.read(AUTH_FILE))!);
  assert.equal(auth.kdf, 'argon2id');
  assert.equal(auth.oldKeys.length, 1, 'la clave anterior queda guardada, cifrada con la nueva');
  const afterMigration = await svc.exportVault('native', undefined, true);
  const wrap = (base64: string) => JSON.stringify({ format: afterMigration.format, enc: 'native', vault: base64 });
  assert.equal((await svc.parseImport(wrap(JSON.parse(nativeBefore).data))).entries.length, 1);

  // Tras cambiar la contraseña siguen abriéndose las dos: la de PBKDF2 y la de la primera clave Argon2id.
  assert.deepEqual(await svc.authChange('Maestra-Vieja-123', 'Maestra-Nueva-456'), { ok: true });
  assert.equal(JSON.parse((await store.read(AUTH_FILE))!).oldKeys.length, 2);
  assert.equal((await svc.parseImport(wrap(JSON.parse(nativeBefore).data))).entries.length, 1);
  assert.equal((await svc.parseImport(wrap(afterMigration.base64!))).entries.length, 1);
  await svc.sessionLock();
  assert.deepEqual(await svc.authUnlock('Maestra-Nueva-456'), { ok: true });
  assert.equal((await svc.parseImport(wrap(afterMigration.base64!))).entries.length, 1);

  // Una exportación nativa de OTRA bóveda sigue sin abrirse.
  const other = await fresh.svc.exportVault('native', undefined, true);
  await assert.rejects(() => svc.parseImport(wrap(other.base64!)), /import-native-key-mismatch/);
});

test('dos desbloqueos a la vez no dejan una clave en memoria distinta de la del disco', async () => {
  const fresh = service();
  await fresh.svc.authSetup('Maestra-Movil-123');
  await fresh.svc.savePassword('Secreto-Antiguo-1', 'Antigua');
  const { svc, store } = service();
  await legacyPbkdf2Store(store, 'Maestra-Vieja-123', await (fresh.svc as any).ops.exportJson(true));
  const [a, b] = await Promise.all([svc.authUnlock('Maestra-Vieja-123'), svc.authUnlock('Maestra-Vieja-123')]);
  assert.equal(a.ok && b.ok, true);
  await svc.savePassword('Otra-Otra-22', 'Nueva');
  await svc.sessionLock();
  assert.deepEqual(await svc.authUnlock('Maestra-Vieja-123'), { ok: true });
  assert.deepEqual((await svc.listPasswords()).map((e: any) => e.label).sort(), ['Antigua', 'Nueva']);
});
