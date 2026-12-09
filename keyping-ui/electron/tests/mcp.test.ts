// Conexión con Claude (2.1): socket local con token, puente stdio y respuestas sin valores. Datos ficticios.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { promises as fs } from 'fs';
import { PassThrough } from 'stream';
import { McpHost } from '../mcp/host';
import { runBridge } from '../mcp/bridge';
import { mcpSocketPath, mcpTokenPath } from '../mcp/paths';
import type { StructureApi } from '../../core/structure-mcp';
import type { VaultEntry } from '../../core/types';

const ENTRY: VaultEntry = {
  id: 'e1', createdAt: 1, secret: 'Pass-Ficticia-1', hash: 'h', label: 'Meta', kind: 'service', projects: ['Nemulo'],
  customFields: [{ id: 'f1', name: 'Token', type: 'hidden', value: 'EAAGficticio', env: 'WHATSAPP_TOKEN' }]
} as VaultEntry;

function fakeApi(): StructureApi & { renamed: string[] } {
  const renamed: string[] = [];
  return {
    renamed,
    isUnlocked: () => true,
    entries: async () => [ENTRY],
    folders: async () => [],
    confirm: async () => true,
    moveToFolder: async () => {},
    setProjects: async () => {},
    rename: async (_id, label) => { renamed.push(label); },
    merge: async () => ({ id: 'x', merged: 0 }),
    updateCredential: async () => {},
    createCards: async cards => cards.map((_, i) => `new-${i}`)
  };
}

async function tmpDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'kp-mcp-'));
}

function bridgeClient(dir: string) {
  const input = new PassThrough();
  const output = new PassThrough();
  const lines: any[] = [];
  let buf = '';
  output.setEncoding('utf8');
  output.on('data', (c: string) => {
    buf += c;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); }
  });
  runBridge(dir, input, output);
  const send = (m: unknown) => input.write(JSON.stringify(m) + '\n');
  const waitFor = async (id: number) => {
    for (let i = 0; i < 200; i++) {
      const hit = lines.find(l => l.id === id);
      if (hit) return hit;
      await new Promise(r => setTimeout(r, 10));
    }
    throw new Error(`no response ${id}`);
  };
  return { send, waitFor, close: () => input.end() };
}

test('MCP: el puente responde sin la app y avisa de que KeyPing no está abierto', async () => {
  const dir = await tmpDir();
  const c = bridgeClient(dir);
  c.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.equal((await c.waitFor(1)).result.serverInfo.name, 'keyping');
  c.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  c.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.ok((await c.waitFor(2)).result.tools.length >= 5);
  c.send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'keyping_get_structure', arguments: {} } });
  const r = await c.waitFor(3);
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /not open/);
  c.close();
});

test('MCP: con la app escuchando, el puente reenvía y nada lleva valores; sin token no hay acceso', async () => {
  const dir = await tmpDir();
  const api = fakeApi();
  const host = new McpHost({ dataDir: dir, version: '2.1.0', api });
  await host.start();
  try {
    if (process.platform !== 'win32') {
      assert.equal((await fs.stat(mcpTokenPath(dir))).mode & 0o777, 0o600, 'token solo para el usuario');
      assert.equal((await fs.stat(mcpSocketPath(dir))).mode & 0o077, 0, 'socket solo para el usuario');
    }
    const c = bridgeClient(dir);
    c.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'keyping_get_structure', arguments: {} } });
    const r = await c.waitFor(1);
    const out = r.result.content[0].text as string;
    assert.equal(r.result.isError, undefined, out);
    assert.match(out, /WHATSAPP_TOKEN/);
    assert.equal(out.includes('EAAGficticio') || out.includes('Pass-Ficticia-1'), false);
    c.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'keyping_rename', arguments: { id: 'e1', label: 'Meta (Nemulo)' } } });
    assert.equal((await c.waitFor(2)).result.isError, undefined);
    assert.deepEqual(api.renamed, ['Meta (Nemulo)']);
    c.close();

    // Un cliente sin el token correcto no puede llamar a nada.
    const answer = await new Promise<string>(resolve => {
      const s = net.createConnection(mcpSocketPath(dir));
      let got = '';
      s.setEncoding('utf8');
      s.on('connect', () => {
        s.write(JSON.stringify({ type: 'auth', token: 'f'.repeat(64) }) + '\n');
        s.write(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'keyping_get_structure' } }) + '\n');
      });
      s.on('data', (d: string) => { got += d; });
      s.on('close', () => resolve(got));
    });
    assert.match(answer, /"ok":false/);
    assert.equal(answer.includes('Meta'), false);

    // Con el saludo correcto pero sin conocer el token, la prueba no vale y tampoco hay acceso.
    const forged = await new Promise<string>(resolve => {
      const s = net.createConnection(mcpSocketPath(dir));
      let got = '';
      let sent = false;
      s.setEncoding('utf8');
      s.on('connect', () => s.write(JSON.stringify({ type: 'hello', nonce: 'a'.repeat(64) }) + '\n'));
      s.on('data', (d: string) => {
        got += d;
        if (!sent && got.includes('challenge')) {
          sent = true;
          s.write(JSON.stringify({ type: 'auth', proof: 'b'.repeat(64) }) + '\n');
          s.write(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'keyping_get_structure' } }) + '\n');
        }
      });
      s.on('close', () => resolve(got));
    });
    assert.match(forged, /"type":"challenge"/);
    assert.match(forged, /"ok":false/);
    assert.equal(forged.includes('Meta'), false);
    assert.equal(forged.includes(await fs.readFile(mcpTokenPath(dir), 'utf8')), false, 'el token nunca viaja');
  } finally {
    await host.stop();
  }
  await assert.rejects(fs.stat(mcpTokenPath(dir)), 'al apagar se borra el token');
});

test('MCP: el puente no entrega nada a un servidor que ocupa la tubería sin conocer el token', async () => {
  const dir = await tmpDir();
  const token = 'c'.repeat(64);
  await fs.writeFile(mcpTokenPath(dir), token);
  const seen: string[] = [];
  const fake = net.createServer(s => {
    s.setEncoding('utf8');
    s.on('data', (d: string) => {
      seen.push(d);
      // Servidor falso: responde al saludo con una prueba inventada y espera recibir algo aprovechable.
      if (d.includes('hello')) s.write(JSON.stringify({ type: 'challenge', nonce: 'd'.repeat(64), proof: 'e'.repeat(64) }) + '\n');
    });
    s.on('error', () => {});
  });
  await new Promise<void>(resolve => fake.listen(mcpSocketPath(dir), () => resolve()));
  try {
    const c = bridgeClient(dir);
    c.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'keyping_get_structure', arguments: {} } });
    const r = await c.waitFor(1);
    assert.equal(r.result.isError, true);
    const all = seen.join('');
    assert.equal(all.includes(token), false, 'el token no se envía');
    assert.equal(all.includes('"type":"auth"'), false, 'sin prueba válida del servidor no hay respuesta del puente');
    assert.equal(all.includes('tools/call'), false, 'la petición no llega al servidor falso');
    c.close();
  } finally {
    await new Promise<void>(resolve => fake.close(() => resolve()));
  }
});
