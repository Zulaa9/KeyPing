// Dónde se encuentran la app y el puente MCP: un socket local (Unix) o una tubería con nombre (Windows),
// nunca un puerto de red. La usan el proceso principal y el puente (sin Electron), así que no importa `electron`.
import * as path from 'path';
import { createHash, createHmac, timingSafeEqual } from 'crypto';

export const MCP_TOKEN_FILE = 'keyping-mcp-token';
const SOCKET_FILE = 'keyping-mcp.sock';

export function mcpSocketPath(dataDir: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    const id = createHash('sha256').update(path.resolve(dataDir).toLowerCase()).digest('hex').slice(0, 24);
    return `\\\\.\\pipe\\keyping-mcp-${id}`;
  }
  return path.join(dataDir, SOCKET_FILE);
}

/**
 * Prueba de que se conoce el token sin enviarlo: HMAC-SHA256(token, papel | nonce del cliente | nonce de la app).
 * El puente y la app se autentican mutuamente con ella; quien ocupe el nombre de la tubería no recibe nada
 * que le sirva para hacerse pasar por ninguno de los dos.
 */
export function mcpProof(token: string, role: 'host' | 'client', clientNonce: string, hostNonce: string): string {
  return createHmac('sha256', token).update(`keyping-mcp-v2|${role}|${clientNonce}|${hostNonce}`).digest('hex');
}

export function sameProof(a: unknown, b: string): boolean {
  if (typeof a !== 'string') return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const NONCE_RE = /^[0-9a-f]{64}$/;

export function mcpTokenPath(dataDir: string): string {
  return path.join(dataDir, MCP_TOKEN_FILE);
}
