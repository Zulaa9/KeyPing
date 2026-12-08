// E2E 2.1 con Electron real, userData temporal y datos ficticios.
const { _electron: electron } = require('playwright');
const path = require('path');
const fs = require('fs');
// Uso: npm run build:angular && npm run electron:build && node e2e/desktop/v21-flow.cjs (en Linux sin pantalla, con xvfb-run).
// Bóveda en una carpeta temporal y solo datos ficticios: nunca abre la bóveda real.
const os = require('os');
const appDir = path.resolve(__dirname, '..', '..');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-e2e-'));
const shots = path.join(__dirname, 'output');
fs.mkdirSync(shots, { recursive: true });
// SID ficticio construido en tiempo de ejecución: el escáner de secretos de GitHub toma el literal por real.
const FAKE_SID = 'AC' + '0123456789abcdef'.repeat(2);
const MASTER = 'Ficticia-Maestra-2026';
const results = [];
const step = (n, ok, d = '') => { results.push({ n, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${d ? ' — ' + d : ''}`); };

// La copia pasa por un proceso auxiliar (Windows) y, en el .env, por verificar la contraseña maestra: se espera
// a que el portapapeles tenga lo esperado en lugar de un tiempo fijo.
async function clipboardText(app, wanted) {
  let text = '';
  for (let i = 0; i < 40; i++) {
    text = await app.evaluate(({ clipboard }) => clipboard.readText());
    if (wanted(text)) break;
    await new Promise(r => setTimeout(r, 250));
  }
  return text;
}

(async () => {
  const app = await electron.launch({
    executablePath: require('electron'),
    args: [appDir, ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])], cwd: appDir,
    env: { ...process.env, KEYPING_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0', LANG: 'es_ES.UTF-8' }
  });
  const win = await app.firstWindow();
  await win.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setSize(1440, 900); });
  await win.waitForLoadState('domcontentloaded');
  await win.evaluate(() => { localStorage.setItem('keyping.onboarding.v1', 'done'); localStorage.setItem('keyping.demo.disabled', '1'); localStorage.setItem('keyping.lang', 'es'); });
  await win.locator('.lock-screen').waitFor();
  await win.locator('.lock-screen button.btn.primary.full-width').first().click();
  const pw = win.locator('.lock-screen input[type="password"]');
  await pw.nth(0).fill(MASTER); await pw.nth(1).fill(MASTER); await pw.nth(1).press('Enter');
  await win.locator('.lock-screen').waitFor({ state: 'detached', timeout: 20000 });
  step('bóveda creada', true);

  // Datos ficticios «a la antigua» (como los tiene ahora la persona): carpeta Nemulo/Meta con elementos sueltos.
  await win.evaluate(async () => {
    const k = window.keyping;
    await k.createEntry('Pass-Meta-Ficticia-1', { label: 'Meta Business', email: 'dev@ejemplo.test', folder: 'Nemulo/Meta', twoFactorEnabled: true, loginUrl: 'https://business.facebook.com/' });
    await k.createEntry('EAAGficticioProd0000000000000000', { kind: 'apiKey', label: 'Token WhatsApp prod', envName: 'WHATSAPP_TOKEN', folder: 'Nemulo/Meta' });
    await k.createEntry('EAAGficticioPruebas000000000000', { kind: 'apiKey', label: 'Token WhatsApp pruebas', envName: 'WHATSAPP_TOKEN', folder: 'Nemulo/Meta', expiresAt: Date.now() - 2 * 86400000 });
    await k.createEntry('appsecret-ficticio', { kind: 'apiKey', label: 'App secret', envName: 'META_APP_SECRET', folder: 'Nemulo/Meta' });
    await k.createEntry('Discord-Ficticia-7!', { label: 'Discord', email: 'jugador@ejemplo.test', folder: 'Personal', loginUrl: 'https://discord.com/login' });
  });
    await win.locator('a[href*="dashboard"], [routerlink="/dashboard"]').first().click().catch(e => console.log('nodash', e.message));
  await win.waitForTimeout(500);
  await win.locator('a[href*="passwords"], [routerlink="/passwords"]').first().click().catch(() => {});
  await win.waitForTimeout(800);

  await win.locator('.tree .node[title="Nemulo"] .twisty').click();
  await win.waitForTimeout(200);
  // Juntar la carpeta Meta
  await win.locator('.tree .node', { hasText: 'Meta' }).first().click({ timeout: 8000 });
  await win.waitForTimeout(300);
  await win.locator('button', { hasText: 'Juntar en una ficha' }).first().click();
  await win.locator('.merge-modal').waitFor();
  await win.locator('.merge-modal input[name="mlabel"]').fill('Meta');
  await win.locator('.merge-modal input[name="mproject"]').fill('Nemulo');
  await win.screenshot({ path: path.join(shots, '05-juntar.png') });
  await win.locator('.merge-modal button[type="submit"]').click();
  await win.locator('.merge-modal').waitFor({ state: 'detached' });
  await win.waitForTimeout(600);
  const backup = fs.existsSync(path.join(userData, 'keyping-vault.kp.bak-juntar'));
  step('juntar: copia previa de la bóveda', backup);
  const credCount = await win.locator('.detail .cred').count();
  step('juntar: ficha con 3 credenciales', credCount === 3, String(credCount));

  // Importar .env
  await win.locator('button', { hasText: 'Importar .env' }).click();
  await win.locator('.import-modal').waitFor();
  await win.locator('.import-modal input[name="iproject"]').fill('Nemulo');
  await win.locator('.import-modal input[name="ienv"]').fill('producción');
  await win.locator('.import-modal textarea').fill([
    'WHATSAPP_PHONE_NUMBER_ID=2000000000000002',
    'META_APP_ID=1000000000000001',
    'TWILIO_ACCOUNT_SID=' + FAKE_SID + '',
    'TWILIO_AUTH_TOKEN=ficticio-auth-token',
    'SUPABASE_URL=https://ficticio.supabase.co',
    'SUPABASE_SERVICE_ROLE_KEY=sb_secret_ficticio',
    'DATABASE_URL=postgresql://u:p@db.ficticio.supabase.co:5432/postgres',
    'ANTHROPIC_API_KEY=sk-ant-ficticia-000',
    'VERCEL_TOKEN=ficticio-vercel'
  ].join('\n'));
  await win.locator('.import-modal button', { hasText: 'Ver reparto' }).click();
  await win.locator('.import-table .it-row').nth(1).waitFor();
  await win.screenshot({ path: path.join(shots, '04-importar-env.png') });
  await win.locator('.import-modal .actions .btn.primary').click();
  await win.locator('.import-modal .inline-ok').waitFor();
  step('importar: guardado', true, await win.locator('.import-modal .inline-ok').innerText());
  await win.locator('.import-modal .actions .btn.primary').click();

  // Caducidad en el token de pruebas ya venía del elemento suelto. Ficha de Meta con filtro por entorno.
  await win.locator('.projects .node', { hasText: 'Nemulo' }).first().click();
  await win.waitForTimeout(300);
  await win.locator('.row-item', { hasText: 'Meta' }).first().click();
  await win.waitForTimeout(500);
  await win.screenshot({ path: path.join(shots, '01-ficha-meta.png') });
  const metaCreds = await win.locator('.detail .cred').count();
  step('ficha de Meta con 5 credenciales', metaCreds === 5, String(metaCreds));

  // Buscar «meta token»
  await win.locator('.search-bar input').fill('meta token');
  await win.waitForTimeout(400);
  const hits = await win.locator('.cred-hits .hit').count();
  step('búsqueda por credencial', hits >= 2, String(hits));
  await win.locator('.cred-hits .hit button').first().click();
  const clip = await clipboardText(app, t => t.startsWith('EAAG'));
  step('copiar credencial desde la búsqueda', clip.startsWith('EAAG'), clip.slice(0, 4) + '…');
  await win.screenshot({ path: path.join(shots, '02-buscar-meta-token.png') });
  await win.locator('.search-bar input').fill('');

  // .env del proyecto Nemulo en producción
  await win.locator('.projects .node', { hasText: 'Nemulo' }).first().click();
  await win.locator('.list-title button', { hasText: 'Copiar .env' }).click();
  await win.locator('.kp-modal select[name="envenv"]').selectOption('producción');
  await win.waitForTimeout(400);
  const names = await win.locator('.env-names li').allInnerTexts();
  step('.env de Nemulo · producción', names.includes('WHATSAPP_TOKEN') && names.includes('ANTHROPIC_API_KEY') && names.includes('TWILIO_AUTH_TOKEN'), names.join(','));
  await win.locator('.kp-modal input[name="envpwd"]').fill(MASTER);
  await win.screenshot({ path: path.join(shots, '03-env-nemulo-produccion.png') });
  await win.locator('.kp-modal button[type="submit"]').click();
  const env = await clipboardText(app, t => t.includes('WHATSAPP_TOKEN='));
  step('.env copiado sin el token de pruebas', env.includes('WHATSAPP_TOKEN=EAAGficticioProd') && !env.includes('Pruebas000'), '');
  await win.keyboard.press('Escape');

  // Nueva ficha desde plantilla
  await win.locator('.add-btn').click();
  await win.waitForTimeout(600);
  await win.locator('.tpl', { hasText: 'Twilio' }).first().click().catch(() => {});
  await win.locator('.tpl', { hasText: 'Fly.io' }).first().click();
  await win.waitForTimeout(300);
  await win.locator('.cf-item').first().locator('button[title*="Variable"]').click().catch(() => {});
  await win.screenshot({ path: path.join(shots, '06-nueva-ficha-plantilla.png'), fullPage: true });
  const tplFields = await win.locator('.cf-item').count();
  step('plantilla Fly.io con sus credenciales', tplFields === 2, String(tplFields));

  await app.close();
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} OK`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
