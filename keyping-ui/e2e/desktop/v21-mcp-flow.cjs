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
  step('herramientas', list.result.tools.length === 8, list.result.tools.map(t => t.name).join(','));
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

  // Fichas vacías: Claude las prepara (sin ningún valor) y la persona pega los valores al editar.
  const cards = [
    { label: 'Twilio', folder: 'Nemulo/Servicios', projects: ['Nemulo'], site: 'https://console.twilio.com/',
      credentials: [{ name: 'Account SID', role: 'id', env: 'TWILIO_ACCOUNT_SID', visible: true },
        { name: 'Auth token', role: 'token', env: 'TWILIO_AUTH_TOKEN', environment: 'producción', expires: '2027-06-30' }] },
    { label: 'Anthropic', folder: 'Nemulo/Servicios', projects: ['Nemulo'], credentials: [{ name: 'API key', role: 'apiKey', env: 'ANTHROPIC_API_KEY' }] }
  ];
  const created = await b.call('tools/call', { name: 'keyping_create_cards', arguments: { cards } });
  step('fichas vacías creadas', !created.result.isError, created.result.content[0].text.replace(/\s+/g, ' ').slice(0, 160));
  const asked2 = await app.evaluate(() => global.__asked);
  step('un solo cuadro para crear, en español', asked2.length === 3 && /^Crear 2 ficha\(s\) vacías con 3 credencial\(es\) sin valor/.test(asked2[2]), asked2[2]);
  const st2 = JSON.parse((await b.call('tools/call', { name: 'keyping_get_structure', arguments: { folder: 'Nemulo/Servicios' } })).result.content[0].text);
  const tw = st2.cards.find(c => c.label === 'Twilio');
  step('Claude ve qué valores faltan', tw && tw.credentials.every(c => c.missingValue === true));
  // La ficha vacía se abre y se edita en la app como cualquier otra.
  await win.locator('a[href*="passwords"], [routerlink="/passwords"]').first().click();
  await win.getByText('Twilio', { exact: true }).first().click();
  await win.getByRole('button', { name: 'Editar' }).first().click();
  await win.waitForTimeout(500);
  await win.screenshot({ path: path.join(shots, '09-ficha-vacia-editar.png') });
  const twId = tw.id;
  await win.evaluate(async id => {
    const k = window.keyping;
    const e = (await k.listPasswords()).find(x => x.id === id);
    const fields = e.customFields.map(f => ({ ...f, value: f.name === 'Account SID' ? 'ACficticio0000' : 'tokenficticio0000' }));
    await k.updateEntry(id, { customFields: fields });
  }, twId);
  const st3 = JSON.parse((await b.call('tools/call', { name: 'keyping_get_structure', arguments: { folder: 'Nemulo/Servicios' } })).result.content[0].text);
  const tw3 = st3.cards.find(c => c.label === 'Twilio');
  step('al rellenar, deja de faltar y el valor no sale', tw3.credentials.every(c => !c.missingValue) && !/ficticio0000/.test(JSON.stringify(st3)));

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
