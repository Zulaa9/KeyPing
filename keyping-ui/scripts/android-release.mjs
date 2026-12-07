// APK de publicación firmado con TU clave de subida (nunca la de depuración) → dist/build/KeyPing-<versión>.apk.
// Requiere KEYPING_ANDROID_KEYSTORE, KEYPING_ANDROID_STORE_PASSWORD, KEYPING_ANDROID_KEY_ALIAS y
// KEYPING_ANDROID_KEY_PASSWORD. Después: scripts/generate-checksums.(sh|ps1) para añadirlo a SHA256SUMS.txt.
import { execSync, execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const vars = ['KEYPING_ANDROID_KEYSTORE', 'KEYPING_ANDROID_STORE_PASSWORD', 'KEYPING_ANDROID_KEY_ALIAS', 'KEYPING_ANDROID_KEY_PASSWORD'];
const missing = vars.filter(v => !process.env[v]);
if (missing.length) {
  console.error(`Faltan variables de firma: ${missing.join(', ')}. Sin ellas el APK saldría sin firmar.`);
  process.exit(1);
}
if (!existsSync(process.env.KEYPING_ANDROID_KEYSTORE)) {
  console.error(`No existe el keystore: ${process.env.KEYPING_ANDROID_KEYSTORE}`);
  process.exit(1);
}

const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const win = process.platform === 'win32';
// Órdenes fijas, sin datos externos: se pasan como una sola línea al shell (en Windows hace falta para .bat/.cmd).
const run = (cmd, cwd) => execSync(cmd, { cwd, stdio: 'inherit' });

run('npm run build:mobile', root);
run(win ? 'gradlew.bat assembleRelease' : './gradlew assembleRelease', join(root, 'android'));

const src = join(root, 'android/app/build/outputs/apk/release/app-release.apk');
if (!existsSync(src)) {
  console.error(`No se generó ${src} (¿salió app-release-unsigned.apk? revisa la firma).`);
  process.exit(1);
}
// El APK tiene que ir firmado con la clave de subida de siempre: con otra, Android se niega a instalarlo
// encima de la versión anterior y quien actualiza tendría que desinstalar (y perder los datos del teléfono).
// La huella esperada es la del certificado publicado en docs/MOVIL.md; se puede cambiar a propósito (rotación)
// con KEYPING_ANDROID_CERT_SHA256.
const EXPECTED_CERT = (process.env.KEYPING_ANDROID_CERT_SHA256 || 'd0ab38d4405fbd4e4cffea89a3ab3790322fc21f89f0a52495a5198405bffa0b')
  .toLowerCase().replace(/[^0-9a-f]/g, '');
function apksigner() {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT ||
    (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Android', 'Sdk') : '');
  const tools = sdk ? join(sdk, 'build-tools') : '';
  if (!tools || !existsSync(tools)) return null;
  const versions = readdirSync(tools).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).reverse();
  for (const v of versions) {
    const jar = join(tools, v, 'lib', 'apksigner.jar');
    if (existsSync(jar)) return jar;
  }
  return null;
}
const jar = apksigner();
if (!jar) {
  console.error('No se encuentra apksigner (Android SDK build-tools): no se puede comprobar con qué clave va firmado el APK.');
  process.exit(1);
}
const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', win ? 'java.exe' : 'java') : 'java';
const report = execFileSync(java, ['-jar', jar, 'verify', '--print-certs', src], { encoding: 'utf8' });
const cert = (report.match(/certificate SHA-256 digest: ([0-9a-f]{64})/i) || [])[1]?.toLowerCase();
if (cert !== EXPECTED_CERT) {
  console.error(`El APK va firmado con otro certificado.
  esperado: ${EXPECTED_CERT}
  este APK: ${cert || 'sin firma reconocible'}`);
  console.error('No se copia a dist/build. Revisa KEYPING_ANDROID_KEYSTORE y KEYPING_ANDROID_KEY_ALIAS.');
  process.exit(1);
}
console.log(`Certificado correcto: ${cert}`);

const outDir = join(root, 'dist/build');
mkdirSync(outDir, { recursive: true });
const out = join(outDir, `KeyPing-${version}.apk`);
copyFileSync(src, out);
console.log(`APK firmado: ${out}`);
