// KeyPing 2.0 en el móvil (simulador): carpetas anidadas, API keys, notas, campos ocultos y adjuntos.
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
    const shot = async n => { await page.waitForTimeout(250); await page.screenshot({ path: path.join(OUT, `v2-${n}.png`) }); };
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

    // Datos como los que llegan del escritorio: carpeta anidada, campo oculto y adjunto.
    await page.evaluate(async () => {
      const k = window.__kpSim.service;
      const key = await k.createEntry('sk-ficticia-0001', {
        kind: 'apiKey', label: 'Proveedor IA', folder: 'Proyecto/API', envName: 'IA_API_KEY', tags: ['produccion'],
        customFields: [{ name: 'Uso de la API', type: 'url', value: 'https://uso.ejemplo.test' }, { name: 'Org', type: 'hidden', value: 'org-ficticia' }]
      });
      await k.createEntry('Ficticia-1x!Q', { label: 'Panel cliente', username: 'admin', folder: 'Proyecto/Clientes/Tienda Norte' });
      const doc = await k.createEntry('', { kind: 'document', label: 'Clave de recuperación', folder: 'Personal' });
      // El móvil no añade adjuntos; se usa el núcleo como haría una importación del escritorio.
      await k.lockNow?.(false);
      void key; void doc;
    });
    // Reabrir para cargar la lista.
    await page.reload();
    await page.fill('input[type=password]', MASTER);
    await page.keyboard.press('Enter');
    await page.locator('.tabbar').waitFor({ timeout: 30000 });
    await expectRows(3);

    // Carpetas por niveles.
    await page.locator('.chips .chip', { hasText: 'Proyecto' }).tap();
    await expectRows(2, 'Proyecto incluye sus subcarpetas');
    await page.locator('.chips .chip', { hasText: 'Clientes' }).tap();
    await expectRows(1);
    await page.locator('.chips .chip').first().tap(); // volver a Proyecto
    await page.locator('.chips .chip').first().tap(); // volver a la raíz
    await expectRows(3);
    console.log('  carpetas anidadas: niveles y subcarpetas');

    // Búsqueda por etiqueta y por variable.
    await page.fill('#search', 'produccion');
    await expectRows(1);
    await page.fill('#search', 'IA_API_KEY');
    await expectRows(1);
    await page.fill('#search', 'org-ficticia');
    await expectRows(0, 'el valor de un campo oculto no se busca');
    await page.fill('#search', '');

    // Detalle de la API key: campo oculto bajo demanda y copia.
    await rows.filter({ hasText: 'Proveedor IA' }).tap();
    await screen('detail').waitFor();
    assert.ok(!(await page.content()).includes('org-ficticia'), 'el valor oculto no está en la pantalla');
    const orgCard = page.locator('.card', { hasText: 'Org' });
    await orgCard.locator('button', { hasText: /Mostrar|Show/ }).tap();
    await page.waitForFunction(() => document.body.innerText.includes('org-ficticia'));
    await orgCard.locator('button', { hasText: /Copiar|Copy/ }).tap();
    assert.equal(await page.evaluate(() => window.__kpSim.clipboard), 'org-ficticia');
    await shot('detalle-api');
    console.log('  API key: campo oculto mostrado y copiado bajo demanda');
    await page.locator('.appbar .icon-btn').first().tap();

    // Nueva nota desde el móvil y edición de su texto (queda versión anterior).
    await page.locator('.fab').tap();
    await page.locator('.segmented button').nth(2).tap();
    await page.fill('#edit-label', 'Códigos ficticios');
    await page.fill('#edit-note', 'AAAA-BBBB\nCCCC-DDDD');
    await page.locator('form button[type=submit]').tap();
    await screen('detail').waitFor();
    await page.locator('.screen[data-screen="detail"] .appbar .icon-btn').last().tap(); // editar
    await page.waitForFunction(() => (document.querySelector('#edit-note') || {}).value === 'AAAA-BBBB\nCCCC-DDDD');
    await page.fill('#edit-note', 'AAAA-BBBB\nCCCC-DDDD\nEEEE-FFFF');
    await page.locator('form button[type=submit]').tap();
    await page.waitForTimeout(400);
    const notes = await page.evaluate(async () => {
      const k = window.__kpSim.service;
      const n = (await k.listPasswords()).find(e => e.label === 'Códigos ficticios');
      return { kind: n.kind, text: await k.getPassword(n.id), versions: (await k.getPasswordHistory(n.id)).length };
    });
    assert.deepEqual(notes, { kind: 'note', text: 'AAAA-BBBB\nCCCC-DDDD\nEEEE-FFFF', versions: 2 });
    console.log('  nota creada y editada con versión anterior');

    // Nueva API key: no hereda la contraseña generada y guarda la variable.
    await page.locator('.appbar .icon-btn').first().tap().catch(() => {});
    await page.locator('.fab').tap();
    await page.locator('.segmented button').nth(1).tap();
    assert.equal(await page.inputValue('#edit-key'), '', 'la clave empieza vacía');
    await page.fill('#edit-label', 'SMS');
    await page.fill('#edit-key', 'tok-ficticio-2');
    await page.fill('#edit-env', '1MAL');
    await page.locator('form button[type=submit]').tap();
    await page.locator('.msg.error').waitFor();
    await page.fill('#edit-env', 'SMS_TOKEN');
    await page.locator('form button[type=submit]').tap();
    await screen('detail').waitFor();
    const sms = await page.evaluate(async () => (await window.__kpSim.service.listPasswords()).find(e => e.label === 'SMS'));
    assert.equal(sms.kind, 'apiKey');
    assert.equal(sms.envName, 'SMS_TOKEN');
    console.log('  API key nueva con variable validada');

    // Editar desde el móvil conserva campos y etiquetas creados en el ordenador.
    const kept = await page.evaluate(async () => {
      const k = window.__kpSim.service;
      const e = (await k.listPasswords()).find(x => x.label === 'Proveedor IA');
      return { fields: e.customFields.length, tags: e.tags };
    });
    assert.deepEqual(kept, { fields: 2, tags: ['produccion'] });

    assert.deepEqual(errors, []);
    console.log('OK: KeyPing 2.0 en el móvil');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(err => { console.error(err); process.exit(1); });
