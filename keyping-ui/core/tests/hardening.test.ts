// Pruebas de las protecciones añadidas tras la revisión de seguridad.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'crypto';
import { AttemptGuard, cooldownFor, DEFAULT_POLICY } from '../attempt-policy';
import { fromBase64, toBase64 } from '../bytes';
import { parseEnvText } from '../service-catalog';
import { isSafeId, safeFileName } from '../vault-model';

test('ids importados: solo caracteres seguros y nunca una propiedad de Object.prototype', () => {
  for (const ok of ['a', 'f3b1c2d4-0000-4000-8000-000000000000', 'campo_1', 'a.b:c-d']) assert.equal(isSafeId(ok), true, ok);
  for (const bad of ['', '__proto__', 'constructor', 'toString', 'hasOwnProperty', '../x', 'a b', 'a\nb', '<img>', 'x'.repeat(129), 7, null, {}]) {
    assert.equal(isSafeId(bad), false, String(bad));
  }
});

test('nombre de adjunto: sin rutas, caracteres reservados, de control ni de dirección de texto', () => {
  assert.equal(safeFileName('informe.pdf'), 'informe.pdf');
  assert.equal(safeFileName('..\\..\\Inicio\\x.bat'), '_.._Inicio_x.bat');
  assert.equal(safeFileName('../../etc/passwd'), '_.._etc_passwd');
  assert.equal(safeFileName('C:\\a<b>|c?.txt'), 'C__a_b__c_.txt');
  assert.equal(safeFileName('foto\u202Egpj.exe'), 'fotogpj.exe');
  assert.equal(safeFileName('a\u0000b\r\n.txt. '), 'ab.txt');
  assert.equal(safeFileName('...'), '');
  assert.equal(safeFileName(42), '');
  assert.equal(safeFileName('x'.repeat(400)).length, 255);
});

test('base64: ida y vuelta, y lo que no es base64 no revienta', () => {
  for (let n = 0; n < 70; n++) {
    const data = new Uint8Array(randomBytes(n));
    assert.deepEqual(Array.from(fromBase64(toBase64(data))), Array.from(data), `len ${n}`);
    assert.equal(toBase64(data), Buffer.from(data).toString('base64'));
  }
  const big = new Uint8Array(randomBytes(300_000));
  assert.deepEqual(Buffer.from(fromBase64(toBase64(big))).equals(Buffer.from(big)), true);
});

test('.env: nombres de variable estrictos y comentarios finales en tiempo lineal', () => {
  const parsed = parseEnvText('BUENA=1\nmal.nombre=2\nmal-nombre=3\nOTRA=valor # comentario\n');
  assert.deepEqual(parsed.map(v => v.name), ['BUENA', 'OTRA']);
  assert.equal(parsed[1].value, 'valor');
  const started = Date.now();
  parseEnvText('A=' + ' '.repeat(200_000) + 'x');
  assert.ok(Date.now() - started < 2_000, 'una línea con muchos espacios no bloquea el análisis');
});

test('espera tras fallos: adelantar la hora del sistema no la acorta si hay reloj monótono', async () => {
  let saved: string | null = null;
  const store = { read: async () => saved, write: async (d: string) => { saved = d; } };
  let wall = 1_000_000;
  let clock = { t: 5_000, boot: 111 };
  const guard = new AttemptGuard(store, () => wall, () => clock);
  await guard.load();
  const fails = DEFAULT_POLICY.freeAttempts + 1;
  for (let i = 0; i < fails; i++) guard.recordFailure();
  const delay = cooldownFor(fails, DEFAULT_POLICY);
  assert.ok(delay > 0);
  assert.equal(guard.remainingMs(), delay);

  // Reloj del sistema adelantado un día: con el monótono la espera sigue entera.
  wall += 24 * 60 * 60 * 1000;
  assert.equal(guard.remainingMs(), delay);
  clock = { t: clock.t + 1_000, boot: 111 };
  assert.equal(guard.remainingMs(), delay - 1_000);
  await guard.flush();

  // Mismo arranque, proceso nuevo: la espera continúa donde estaba.
  const again = new AttemptGuard(store, () => wall, () => clock);
  await again.load();
  assert.equal(again.remainingMs(), delay - 1_000);

  // Reinicio del teléfono: no se sabe cuánto ha pasado, así que la espera empieza de nuevo.
  clock = { t: 50, boot: 222 };
  const rebooted = new AttemptGuard(store, () => wall, () => clock);
  await rebooted.load();
  assert.equal(rebooted.remainingMs(), delay);
  await rebooted.flush();

  // Sin reloj monótono (escritorio, iOS) se sigue usando la hora del sistema, como antes.
  const plain = new AttemptGuard({ read: async () => null, write: async () => {} }, () => wall);
  await plain.load();
  for (let i = 0; i < fails; i++) plain.recordFailure();
  assert.equal(plain.remainingMs(), delay);
  wall += delay;
  assert.equal(plain.remainingMs(), 0);

  await rebooted.reset();
  assert.equal(rebooted.remainingMs(), 0);
});

test('.env: un valor de varias líneas bajo un nombre no válido se descarta entero', () => {
  const parsed = parseEnvText('MI-VAR="linea1\nFALSA=inyectada\nfin"\nBUENA=1\n');
  assert.deepEqual(parsed.map(v => v.name), ['BUENA']);
});

test('nombre de adjunto: los nombres de dispositivo de Windows no se usan tal cual', () => {
  assert.equal(safeFileName('CON'), '_CON');
  assert.equal(safeFileName('nul.txt'), '_nul.txt');
  assert.equal(safeFileName('consola.txt'), 'consola.txt');
  assert.equal(safeFileName('x'.repeat(254) + '. '), 'x'.repeat(254));
});

test('exportación v4: Argon2id, y un KDF desconocido o rebajado no se acepta', async () => {
  const { encryptMasterExport, decryptMasterExport, classifyImport, serializeMasterExport } = await import('../export-format');
  const { webCrypto } = await import('../web-crypto');
  const payload = await encryptMasterExport('{"entries":[]}', 'Clave-Exporta-1', webCrypto);
  assert.equal(payload.format, 'keyping-export-v4');
  assert.deepEqual(payload.argon2, { m: 65536, t: 2, p: 1 });
  const text = serializeMasterExport(payload);
  const back = classifyImport(text);
  assert.equal(back.kind, 'master');
  assert.equal(await decryptMasterExport((back as any).payload, 'Clave-Exporta-1', webCrypto), '{"entries":[]}');
  await assert.rejects(decryptMasterExport((back as any).payload, 'Clave-Exporta-2', webCrypto));
  const raw = JSON.parse(text);
  for (const bad of [
    { ...raw, kdf: 'scrypt' },
    { ...raw, argon2: { m: 8, t: 1, p: 1 } },
    { ...raw, argon2: undefined },
    { ...raw, format: 'keyping-export-v2' },
    { ...raw, kdf: undefined, iterations: 100000 }
  ]) assert.throws(() => classifyImport(JSON.stringify(bad)), /invalid-import-file/);
});

test('Argon2id según el equipo: nunca menos de 64 MiB ni más del tope, en pasos de 32 MiB', async () => {
  const { argon2ParamsFor, newVaultArgon2, enableArgon2Calibration, ARGON2_DEFAULT, ARGON2_MAX, parseArgon2Params } = await import('../kdf');
  assert.deepEqual(argon2ParamsFor(15.6), ARGON2_DEFAULT, 'equipo normal (1 s con 64 MiB)');
  assert.deepEqual(argon2ParamsFor(40), ARGON2_DEFAULT, 'equipo lento: no baja del mínimo');
  assert.equal(argon2ParamsFor(7).m, 128 * 1024);
  assert.equal(argon2ParamsFor(0.1).m, ARGON2_MAX.m);
  for (const bad of [0, -1, NaN, Infinity]) assert.deepEqual(argon2ParamsFor(bad), ARGON2_DEFAULT);
  assert.deepEqual(newVaultArgon2(), ARGON2_DEFAULT, 'apagada: valor por defecto');
  enableArgon2Calibration();
  try {
    let clock = 0;
    const fast = newVaultArgon2(() => (clock += 20)); // 20 ms por medida de 8 MiB -> 2,5 ms/MiB
    assert.equal(fast.m, 256 * 1024);
    assert.ok(parseArgon2Params(fast), 'lo elegido siempre se puede volver a leer');
    assert.deepEqual(newVaultArgon2(() => (clock += 9999)), fast, 'se mide una sola vez');
  } finally {
    enableArgon2Calibration(false);
  }
});
