// E2E: espera de la contraseña maestra (indicador de carga, ventana que responde) y botón de ojo.
// Uso: npm run build:angular && npm run electron:build && node e2e/desktop/unlock-busy-flow.cjs (sin pantalla: xvfb-run).
// Bóveda en una carpeta temporal y solo datos ficticios: nunca abre la bóveda real.
const { _electron: electron } = require('playwright');
const path = require('path');
const fs = require('fs');
const os = require('os');
const appDir = path.resolve(__dirname, '..', '..');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-e2e-busy-'));
const shots = path.join(__dirname, 'output');
fs.mkdirSync(shots, { recursive: true });
const MASTER = 'Ficticia-Maestra-2026';
const results = [];
const step = (n, ok, d = '') => { results.push({ n, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${d ? ' — ' + d : ''}`); };

// Lo que tarda el proceso principal en contestar mientras se deriva la clave. Antes, con Argon2id en ese hilo,
// se quedaba sin contestar hasta terminar (uno o varios segundos).
async function mainLatency(app) {
  const t0 = Date.now();
  await app.evaluate(() => 1);
  return Date.now() - t0;
}

(async () => {
  const app = await electron.launch({
    executablePath: require('electron'),
    args: [appDir, ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])], cwd: appDir,
    env: { ...process.env, KEYPING_USER_DATA_DIR: userData, ELECTRON_ENABLE_LOGGING: '0', LANG: 'es_ES.UTF-8' }
  });
  try {
    const win = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setSize(1200, 820); });
    await win.waitForLoadState('domcontentloaded');
    await win.evaluate(() => { localStorage.setItem('keyping.onboarding.v1', 'done'); localStorage.setItem('keyping.demo.disabled', '1'); localStorage.setItem('keyping.lang', 'es'); });
    await win.locator('.lock-screen').waitFor();
    await win.locator('.lock-screen button.btn.primary.full-width').first().click();

    // Crear: ojo en los dos campos.
    const pw = win.locator('.lock-screen .kp-reveal input');
    await pw.nth(0).fill(MASTER);
    await pw.nth(1).fill(MASTER);
    await win.locator('.lock-screen .kp-reveal kp-reveal button').first().click();
    step('ojo muestra la contraseña al crear', (await pw.nth(0).getAttribute('type')) === 'text');
    await win.screenshot({ path: path.join(shots, 'busy-01-crear-ojo.png') });
    await win.locator('.lock-screen .kp-reveal kp-reveal button').first().click();
    step('ojo vuelve a ocultarla', (await pw.nth(0).getAttribute('type')) === 'password');
    await pw.nth(1).press('Enter');
    await win.locator('.lock-screen').waitFor({ state: 'detached', timeout: 30000 });
    step('bóveda creada', true);

    // Bloquear y desbloquear.
    await win.locator('button.lock-button').click();
    await win.locator('.lock-screen input[name="masterPassword"]').waitFor();
    const unlock = win.locator('.lock-screen input[name="masterPassword"]');
    await unlock.fill(MASTER);
    await win.locator('.lock-screen .unlock-eye button').click();
    step('ojo en el desbloqueo', (await unlock.getAttribute('type')) === 'text');
    await win.screenshot({ path: path.join(shots, 'busy-02-desbloqueo-ojo.png') });
    await win.locator('.lock-screen .unlock-eye button').click();
    await unlock.press('Enter');
    await win.locator('.lock-screen .kp-busy-note').waitFor({ timeout: 2000 });
    await win.screenshot({ path: path.join(shots, 'busy-03-desbloqueando.png') });
    step('indicador visible mientras desbloquea', await win.locator('.lock-screen .arrow-btn .kp-spinner').isVisible());
    const lat = await mainLatency(app);
    step('el proceso principal responde durante el desbloqueo', lat < 400, `${lat} ms`);
    await win.locator('.lock-screen').waitFor({ state: 'detached', timeout: 30000 });
    step('desbloqueada', true);

    // Exportar desde Ajustes.
    await win.locator('[routerlink="/settings"], a[href*="settings"]').first().click();
    await win.getByRole('button', { name: /Exportar/ }).first().click();
    const exp = win.locator('.confirm-modal .kp-reveal input');
    await exp.fill(MASTER);
    await win.locator('.confirm-modal kp-reveal button').click();
    step('ojo en la exportación', (await exp.getAttribute('type')) === 'text');
    await win.locator('.confirm-modal kp-reveal button').click();
    await win.locator('.confirm-modal .btn.primary').click();
    await win.locator('.confirm-modal .btn.primary .kp-spinner').waitFor({ timeout: 2000 });
    await win.screenshot({ path: path.join(shots, 'busy-04-exportando.png') });
    step('indicador visible mientras exporta', true);
    const lat2 = await mainLatency(app);
    step('el proceso principal responde durante la exportación', lat2 < 400, `${lat2} ms`);
    await win.locator('.confirm-modal').waitFor({ state: 'detached', timeout: 30000 });
    step('exportación terminada', true);
  } catch (err) {
    step('flujo', false, err.message);
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(userData, { recursive: true, force: true });
  }
  const ok = results.filter(r => r.ok).length;
  console.log(`\n${ok}/${results.length} ${ok === results.length ? 'OK' : 'FALLOS'}`);
  process.exit(ok === results.length ? 0 : 1);
})();
