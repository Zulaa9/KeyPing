// KeyPing 2.1 en el móvil (simulador): fichas de servicio con credenciales (entorno, variable, caducidad).
// Solo datos ficticios y almacenamiento del navegador de prueba. Uso: npm run test:mobile-e2e
'use strict';
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..', '..');
const WEB = path.join(ROOT, 'dist', 'keyping-ui-mobile-sim', 'browser');
const OUT = path.join(__dirname, 'output');
const MASTER = 'Maestra-Movil-123';

function serve() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html';
      const file = path.join(WEB, path.normalize(rel));
      if (!file.startsWith(WEB) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
      const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(file)] || 'application/octet-stream';
      res.writeHead(200, { 'content-type': type });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

(async () => {
  if (!fs.existsSync(path.join(WEB, 'index.html'))) throw new Error('Falta la build: npm run build:mobile-sim');
  fs.mkdirSync(OUT, { recursive: true });
  const server = await serve();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const shot = async n => { await page.waitForTimeout(250); await page.screenshot({ path: path.join(OUT, `v21-${n}.png`) }); };
    const rows = page.locator('.rows .row');
    const screen = name => page.locator(`.screen[data-screen="${name}"]`);
    // La lista se repinta tras cada toque: se espera al número de filas en vez de leerlo al instante.
    const expectRows = async (n, msg) => {
      try {
        await page.waitForFunction(x => document.querySelectorAll('.screen:last-child .rows .row, .rows .row').length === x, n, { timeout: 3000 });
      } catch { /* el assert de abajo da el detalle */ }
      assert.equal(await rows.count(), n, msg);
    };

    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.fill('#setup-pwd', MASTER);
    await page.fill('#setup-confirm', MASTER);
    await page.locator('.auth button[type=submit]').tap();
    await page.locator('.tabbar').waitFor({ timeout: 30000 });

    // Ficha de servicio como la crea el escritorio 2.1: sin contraseña de acceso y con tres credenciales.
    await page.evaluate(async () => {
      const k = window.__kpSim.service;
      await k.createEntry('', {
        kind: 'service', label: 'Meta', folder: 'Nemulo', projects: ['Nemulo'], loginUrl: 'https://business.facebook.com/',
        customFields: [
          { name: 'Token WhatsApp', type: 'hidden', value: 'EAAGficticio000', role: 'token', env: 'WHATSAPP_TOKEN', environment: 'producción' },
          { name: 'Token pruebas', type: 'hidden', value: 'EAAGpruebas000', role: 'token', env: 'WHATSAPP_TOKEN', environment: 'pruebas', expiresAt: Date.now() - 3 * 86400000 },
          { name: 'App ID', type: 'text', value: '1000000000000001', role: 'id', env: 'META_APP_ID' }
        ]
      });
    });
    await page.reload();
    await page.fill('input[type=password]', MASTER);
    await page.keyboard.press('Enter');
    await page.locator('.tabbar').waitFor({ timeout: 30000 });
    await expectRows(1);
    await page.fill('#search', 'WHATSAPP_TOKEN');
    await expectRows(1, 'búsqueda por variable de una credencial');
    await page.fill('#search', 'pruebas');
    await expectRows(1, 'búsqueda por entorno de una credencial');
    await page.fill('#search', '');
    await rows.filter({ hasText: 'Meta' }).first().tap();
    await screen('detail').waitFor();
    const d = screen('detail');
    assert.equal(await d.locator('.secret').first().count() >= 1, true);
    assert.equal(await d.getByText('Contraseña de acceso').count() + await d.getByText('Sign-in password').count(), 0, 'sin contraseña de acceso no se muestra la tarjeta');
    const prod = d.locator('section.card', { hasText: 'Token WhatsApp' });
    await prod.locator('button', { hasText: /Copiar|Copy/ }).tap();
    assert.equal(await page.evaluate(() => window.__kpSim.clipboard), 'EAAGficticio000');
    assert.equal(await d.locator('section.card.cred-expired').count(), 1, 'credencial caducada marcada');
    assert.equal(await d.locator('.hero .tag.kind[data-kind="expired"]').count(), 1, 'la ficha avisa de la credencial caducada');
    await shot('ficha-servicio');

    // Editar la ficha en el móvil conserva los datos de cada credencial.
    await page.locator('.screen[data-screen="detail"] .appbar .icon-btn').last().tap();
    await page.fill('#edit-username', 'dev-ficticio');
    await page.locator('form button[type=submit]').tap();
    await screen('detail').waitFor();
    const kept = await page.evaluate(async () => {
      const e = (await window.__kpSim.service.listPasswords()).find(x => x.label === 'Meta');
      return { kind: e.kind, user: e.username, projects: e.projects, fields: e.customFields.map(f => [f.env, f.environment || '', f.role]) };
    });
    assert.deepEqual(kept, {
      kind: 'service', user: 'dev-ficticio', projects: ['Nemulo'],
      fields: [['WHATSAPP_TOKEN', 'producción', 'token'], ['WHATSAPP_TOKEN', 'pruebas', 'token'], ['META_APP_ID', '', 'id']]
    });

    assert.deepEqual(errors, []);
    console.log('OK: KeyPing 2.1 en el móvil');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(err => { console.error(err); process.exit(1); });
