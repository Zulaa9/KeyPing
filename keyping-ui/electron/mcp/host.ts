// Lado de la app de la conexión con Claude (MCP de estructura). Escucha en un socket local (Unix) o una
// tubería con nombre (Windows), sin red. Solo atiende a quien demuestra conocer el token del archivo de la carpeta
// de datos (permisos 0600), que lee el puente que lanza Claude. El token nunca viaja: desafío-respuesta con HMAC. Sin Electron: se prueba con Node.
import * as net from 'net';
import { promises as fs } from 'fs';
import { randomBytes } from 'crypto';
import { handleMcpMessage, type StructureApi } from '../../core/structure-mcp';
import { mcpProof, mcpSocketPath, mcpTokenPath, NONCE_RE, sameProof } from './paths';

const MAX_LINE = 1024 * 1024;
const MAX_CLIENTS = 4;
// Peticiones a la vez por conexión: un cliente no puede encolar trabajo (ni cuadros de confirmación) sin fin.
const MAX_IN_FLIGHT = 8;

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
    const token = randomBytes(32).toString('hex');
    const tokenFile = mcpTokenPath(this.deps.dataDir);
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
    // El token solo se escribe cuando ya se escucha: si otro proceso ocupa el nombre, no queda en disco un
    // token que el puente pudiera usar contra un servidor ajeno. Se crea de cero (wx) con permisos 0600.
    try {
      await fs.unlink(tokenFile).catch(() => {});
      await fs.writeFile(tokenFile, token, { mode: 0o600, flag: 'wx' });
      await fs.chmod(tokenFile, 0o600).catch(() => {});
    } catch (err) {
      await new Promise<void>(resolve => server.close(() => resolve()));
      throw err;
    }
    this.token = token;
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
    let clientNonce = '';
    let hostNonce = '';
    const authTimer = setTimeout(() => { if (!authed) socket.destroy(); }, 5000);
    socket.on('close', () => clearTimeout(authTimer));
    let inFlight = 0;
    const send = (obj: unknown) => { if (!socket.destroyed) socket.write(JSON.stringify(obj) + '\n'); };
    lineReader(socket, line => {
      let msg: any;
      try { msg = JSON.parse(line); } catch { socket.destroy(); return; }
      if (!authed) {
        // 1) hello con el nonce del cliente -> la app responde con su nonce y su prueba (el cliente comprueba
        //    que habla con el KeyPing que escribió el token). 2) auth con la prueba del cliente.
        if (!hostNonce && msg?.type === 'hello' && typeof msg.nonce === 'string' && NONCE_RE.test(msg.nonce) && this.token) {
          clientNonce = msg.nonce;
          hostNonce = randomBytes(32).toString('hex');
          send({ type: 'challenge', nonce: hostNonce, proof: mcpProof(this.token, 'host', clientNonce, hostNonce) });
          return;
        }
        if (hostNonce && msg?.type === 'auth' && this.token && sameProof(msg.proof, mcpProof(this.token, 'client', clientNonce, hostNonce))) {
          clearTimeout(authTimer);
          authed = true;
          send({ type: 'auth', ok: true });
        } else {
          // Se cierra del todo: con end() un cliente que no cerrase su lado seguiría ocupando un hueco.
          socket.end(JSON.stringify({ type: 'auth', ok: false }) + '\n', () => socket.destroy());
          setTimeout(() => socket.destroy(), 500).unref();
        }
        return;
      }
      if (inFlight >= MAX_IN_FLIGHT) {
        send({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32000, message: 'Too many requests in progress' } });
        return;
      }
      inFlight++;
      void handleMcpMessage(this.deps.api, msg, this.deps.version)
        .then(res => { if (res) send(res); })
        .catch(() => send({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32603, message: 'Internal error' } }))
        .finally(() => { inFlight--; });
    });
  }
}
