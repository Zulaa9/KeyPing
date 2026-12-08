// E2E de la conexión con Claude: app real (userData temporal), puente real con ELECTRON_RUN_AS_NODE.
const { _electron: electron } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
// Uso: npm run build:angular && npm run electron:build && node e2e/desktop/v21-mcp-flow.cjs (en Linux sin pantalla, con xvfb-run).
// Bóveda en una carpeta temporal y solo datos ficticios: nunca abre la bóveda real.
const os = require('os');
const appDir = path.resolve(__dirname, '..', '..');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kp-e2e-'));
const shots = path.join(__dirname, 'output');
const MASTER = 'Ficticia-Maestra-2026';
const exe = require('electron');
const step = (n, ok, d = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${d ? ' — ' + d : ''}`); if (!ok) process.exitCode = 1; };

function bridge(config) {
  const p = spawn(config.command, [...config.args, ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])], { env: { ...process.env, ...config.env, KEYPING_USER_DATA_DIR: '' }, stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = ''; const waiting = new Map();
  p.stdout.setEncoding('utf8'); p.on('exit', c => { for (const r of waiting.values()) r({ result: { isError: true, content: [{ text: 'bridge exited ' + c }] } }); });
  p.stdout.on('data', c => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue; const m = JSON.parse(line); waiting.get(m.id)?.(m); } });
  let id = 0;
  const call = (method, params) => new Promise(res => { const n = ++id; waiting.set(n, res); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); });
  return { call, close: () => p.stdin.end() };
}

(async () => {
  const app = await electron.launch({ executablePath: exe, args: [appDir, ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])], cwd: appDir,
    env: { ...process.env, KEYPING_USER_DATA_DIR: userData, LANG: 'es_ES.UTF-8' } });
  const win = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
  await win.waitForLoadState('domcontentloaded');
  await win.evaluate(() => { localStorage.setItem('keyping.onboarding.v1', 'done'); localStorage.setItem('keyping.demo.disabled', '1'); localStorage.setItem('keyping.lang', 'es'); });
  await win.locator('.lock-screen').waitFor();
  await win.locator('.lock-screen button.btn.primary.full-width').first().click();
  const pw = win.locator('.lock-screen input[type="password"]');
  await pw.nth(0).fill(MASTER); await pw.nth(1).fill(MASTER); await pw.nth(1).press('Enter');
  await win.locator('.lock-screen').waitFor({ state: 'detached', timeout: 20000 });
  await win.evaluate(async () => {
    const k = window.keyping;
    await k.createEntry('Pass-Meta-Ficticia-1', { label: 'Meta Business', email: 'dev@ejemplo.test', folder: 'Nemulo/Meta' });
    await k.createEntry('EAAGficticioProd0000', { kind: 'apiKey', label: 'Token WhatsApp', envName: 'WHATSAPP_TOKEN', folder: 'Nemulo/Meta' });
  });
  // Los cuadros de confirmación nativos se contestan desde la prueba y se registran.
  await app.evaluate(({ dialog }) => { global.__asked = []; dialog.showMessageBox = async (_w, o) => { global.__asked.push(o.message); return { response: global.__answer ?? 1 }; }; });

  await win.locator('a[href*="settings"], [routerlink="/settings"]').first().click();
  await win.locator('#claude').scrollIntoViewIfNeeded();
  const off = await win.locator('#claude input[type=checkbox]').isChecked();
  step('apagada por defecto', off === false);
  await win.locator('#claude input[type=checkbox]').check();
  await win.locator('#claude pre.mcp-config').waitFor();
  await win.locator('#claude').screenshot({ path: path.join(shots, '07-conexion-claude.png') });
  const status = await win.evaluate(() => window.keyping.mcpStatus('es'));
  step('activada y escuchando', status.enabled && status.running, JSON.stringify(status.config.args.slice(1)));

  const b = bridge(status.config);
  const init = await b.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '0' } });
  step('initialize por el puente real', init.result?.serverInfo?.name === 'keyping');
  const list = await b.call('tools/list', {});
  step('herramientas', list.result.tools.length === 7, list.result.tools.map(t => t.name).join(','));
  const st = await b.call('tools/call', { name: 'keyping_get_structure', arguments: {} });
  const txt = st.result.content[0].text;
  step('estructura sin valores', !/Pass-Meta|EAAG|dev@ejemplo/.test(txt) && /WHATSAPP_TOKEN/.test(txt));
  const ids = JSON.parse(txt).cards.map(c => c.id);
  await app.evaluate(() => { global.__answer = 0; });
  const no = await b.call('tools/call', { name: 'keyping_merge_into_service', arguments: { ids, label: 'Meta', projects: ['Nemulo'] } });
  step('rechazado en KeyPing: no cambia', no.result.isError === true && /declined/.test(no.result.content[0].text));
  await app.evaluate(() => { global.__answer = 1; });
  const yes = await b.call('tools/call', { name: 'keyping_merge_into_service', arguments: { ids, label: 'Meta', projects: ['Nemulo'] } });
  step('aprobado: ficha juntada', !yes.result.isError, yes.result.content[0].text.replace(/\s+/g, ' '));
  step('copia previa al juntar', fs.existsSync(path.join(userData, 'keyping-vault.kp.bak-juntar')));
  const asked = await app.evaluate(() => global.__asked);
  step('cuadro de confirmación en español', asked.length === 2 && /^Juntar 2 elementos en la ficha «Meta»/.test(asked[1]), asked[1]);

  await win.evaluate(() => window.keyping.sessionLock());
  const locked = await b.call('tools/call', { name: 'keyping_get_structure', arguments: {} });
  // Al bloquear, la conexión se cierra del todo: el puente contesta que hay que abrir y desbloquear KeyPing.
  step('bloqueada: Claude no ve nada', locked.result.isError === true && /locked|unlock/.test(locked.result.content[0].text) && !/WHATSAPP_TOKEN|Meta/.test(locked.result.content[0].text));
  b.close();
  await app.close();
  const b2 = bridge(status.config);
  const closed = await b2.call('tools/call', { name: 'keyping_get_structure', arguments: {} });
  step('app cerrada: el puente lo dice', /not open/.test(closed.result.content[0].text));
  b2.close();
})().catch(e => { console.error(e); process.exit(1); });
