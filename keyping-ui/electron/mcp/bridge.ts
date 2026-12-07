// Puente MCP por stdio que lanza Claude (Claude Desktop, Claude Code...). Lo ejecuta el propio KeyPing con
// --keyping-mcp-bridge (ver main.ts), sin red: habla con la app abierta por el socket local o la tubería con nombre. Contesta solo lo que no necesita la bóveda (initialize, tools/list) y
// reenvía las llamadas a herramientas. Por stdout solo sale JSON-RPC; los avisos van a stderr.
import * as net from 'net';
import { promises as fs } from 'fs';
import { randomBytes } from 'crypto';
import { staticMcpResponse, type JsonRpcMessage } from '../../core/structure-mcp';
import { mcpProof, mcpSocketPath, mcpTokenPath, NONCE_RE, sameProof } from './paths';

// Tope de una línea sin terminar (respuesta de la app o petición de Claude): no se acumula memoria sin fin.
const MAX_BUFFER = 8 * 1024 * 1024;

const NOT_RUNNING = 'KeyPing is not open, or "Claude connection" is off in KeyPing Settings. Ask the user to open KeyPing, '
  + 'unlock it and turn the connection on.';

export function runBridge(dataDir: string, input: NodeJS.ReadableStream, output: NodeJS.WritableStream, version = '0.0.0'): void {
  const write = (obj: unknown) => output.write(JSON.stringify(obj) + '\n');
  let conn: { socket: net.Socket; ready: Promise<boolean> } | null = null;
  const pending = new Map<string, (res: any) => void>();

  const connect = (): { socket: net.Socket; ready: Promise<boolean> } => {
    const socket = net.createConnection(mcpSocketPath(dataDir));
    let buf = '';
    let authed = false;
    let resolveReady!: (ok: boolean) => void;
    const ready = new Promise<boolean>(r => (resolveReady = r));
    socket.setEncoding('utf8');
    // El token no se envía nunca: primero la app demuestra que lo conoce (quien haya ocupado el nombre de la
    // tubería no puede), y solo entonces el puente responde con su propia prueba.
    let token = '';
    let challenged = false;
    const clientNonce = randomBytes(32).toString('hex');
    socket.on('connect', async () => {
      try {
        token = (await fs.readFile(mcpTokenPath(dataDir), 'utf8')).trim();
        if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('bad token');
        socket.write(JSON.stringify({ type: 'hello', nonce: clientNonce }) + '\n');
      } catch {
        socket.destroy();
      }
    });
    socket.on('data', (chunk: string) => {
      buf += chunk;
      if (buf.length > MAX_BUFFER && !buf.includes('\n')) { socket.destroy(); return; }
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let msg: any;
        try { msg = JSON.parse(line); } catch { continue; }
        if (!authed && !challenged) {
          challenged = true;
          const ok = msg?.type === 'challenge' && typeof msg.nonce === 'string' && NONCE_RE.test(msg.nonce)
            && sameProof(msg.proof, mcpProof(token, 'host', clientNonce, msg.nonce));
          if (!ok) { resolveReady(false); socket.destroy(); continue; }
          socket.write(JSON.stringify({ type: 'auth', proof: mcpProof(token, 'client', clientNonce, msg.nonce) }) + '\n');
          continue;
        }
        if (!authed) {
          authed = msg?.type === 'auth' && msg.ok === true;
          resolveReady(authed);
          if (!authed) socket.destroy();
          continue;
        }
        const cb = pending.get(JSON.stringify(msg?.id));
        if (cb) { pending.delete(JSON.stringify(msg.id)); cb(msg); }
      }
    });
    const drop = () => {
      resolveReady(false);
      if (conn?.socket === socket) conn = null;
      for (const [key, cb] of pending) { pending.delete(key); cb(null); }
    };
    socket.on('error', drop);
    socket.on('close', drop);
    return { socket, ready };
  };

  const forward = async (msg: JsonRpcMessage) => {
    if (!conn) conn = connect();
    const c = conn;
    const ok = await c.ready;
    const res = ok ? await new Promise<any>(resolve => {
      pending.set(JSON.stringify(msg.id), resolve);
      c.socket.write(JSON.stringify(msg) + '\n');
    }) : null;
    write(res ?? { jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: NOT_RUNNING }], isError: true } });
  };

  let buf = '';
  input.setEncoding?.('utf8');
  input.on('data', (chunk: string | Buffer) => {
    buf += chunk.toString();
    if (buf.length > MAX_BUFFER && !buf.includes('\n')) { buf = ''; return; }
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg: JsonRpcMessage;
      try { msg = JSON.parse(line); } catch {
        write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        continue;
      }
      const fixed = staticMcpResponse(msg, version);
      if (fixed === 'notification') continue;
      if (fixed) { write(fixed); continue; }
      void forward(msg);
    }
  });
  input.on('end', () => { conn?.socket.destroy(); });
}
