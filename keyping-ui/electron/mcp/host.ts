// Lado de la app de la conexión con Claude (MCP de estructura). Escucha en un socket local (Unix) o una
// tubería con nombre (Windows), sin red. Solo atiende a quien presenta el token del archivo de la carpeta
// de datos (permisos 0600), que lee el puente que lanza Claude. Sin Electron: se prueba con Node.
import * as net from 'net';
import { promises as fs } from 'fs';
import { randomBytes, timingSafeEqual } from 'crypto';
import { handleMcpMessage, type StructureApi } from '../../core/structure-mcp';
import { mcpSocketPath, mcpTokenPath } from './paths';

const MAX_LINE = 1024 * 1024;
const MAX_CLIENTS = 4;

export type McpHostDeps = { dataDir: string; version: string; api: StructureApi; platform?: NodeJS.Platform };

/** Reparte un flujo en líneas JSON; corta la conexión si una línea es demasiado larga. */
export function lineReader(socket: net.Socket, onLine: (line: string) => void): void {
  let buf = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    buf += chunk;
    if (buf.length > MAX_LINE && !buf.includes('\n')) { socket.destroy(); return; }
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onLine(line);
    }
  });
}

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export class McpHost {
  private server: net.Server | null = null;
  private token = '';
  private readonly clients = new Set<net.Socket>();

  constructor(private readonly deps: McpHostDeps) {}

  get running(): boolean {
    return !!this.server;
  }

  get socketPath(): string {
    return mcpSocketPath(this.deps.dataDir, this.deps.platform);
  }

  async start(): Promise<void> {
    if (this.server) return;
    this.token = randomBytes(32).toString('hex');
    const tokenFile = mcpTokenPath(this.deps.dataDir);
    await fs.writeFile(tokenFile, this.token, { mode: 0o600 });
    await fs.chmod(tokenFile, 0o600).catch(() => {});
    const sock = this.socketPath;
    if ((this.deps.platform ?? process.platform) !== 'win32') {
      // Un socket que quedó de una sesión anterior impide escuchar; solo se borra si es un socket.
      const st = await fs.lstat(sock).catch(() => null);
      if (st?.isSocket()) await fs.unlink(sock);
      else if (st) throw new Error('mcp-socket-path-in-use');
    }
    const server = net.createServer(socket => this.accept(socket));
    server.maxConnections = MAX_CLIENTS;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(sock, () => { server.off('error', reject); resolve(); });
    });
    if ((this.deps.platform ?? process.platform) !== 'win32') await fs.chmod(sock, 0o600).catch(() => {});
    this.server = server;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    for (const c of this.clients) c.destroy();
    this.clients.clear();
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    this.token = '';
    await fs.unlink(mcpTokenPath(this.deps.dataDir)).catch(() => {});
  }

  private accept(socket: net.Socket): void {
    this.clients.add(socket);
    socket.on('close', () => this.clients.delete(socket));
    socket.on('error', () => socket.destroy());
    let authed = false;
    const authTimer = setTimeout(() => { if (!authed) socket.destroy(); }, 5000);
    const send = (obj: unknown) => { if (!socket.destroyed) socket.write(JSON.stringify(obj) + '\n'); };
    lineReader(socket, line => {
      let msg: any;
      try { msg = JSON.parse(line); } catch { socket.destroy(); return; }
      if (!authed) {
        clearTimeout(authTimer);
        if (msg?.type === 'auth' && typeof msg.token === 'string' && this.token && sameToken(msg.token, this.token)) {
          authed = true;
          send({ type: 'auth', ok: true });
        } else {
          send({ type: 'auth', ok: false });
          socket.end();
        }
        return;
      }
      void handleMcpMessage(this.deps.api, msg, this.deps.version)
        .then(res => { if (res) send(res); })
        .catch(() => send({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32603, message: 'Internal error' } }));
    });
  }
}
