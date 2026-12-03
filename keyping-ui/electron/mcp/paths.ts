// Dónde se encuentran la app y el puente MCP: un socket local (Unix) o una tubería con nombre (Windows),
// nunca un puerto de red. La usan el proceso principal y el puente (sin Electron), así que no importa `electron`.
import * as path from 'path';
import { createHash } from 'crypto';

export const MCP_TOKEN_FILE = 'keyping-mcp-token';
const SOCKET_FILE = 'keyping-mcp.sock';

export function mcpSocketPath(dataDir: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    const id = createHash('sha256').update(path.resolve(dataDir).toLowerCase()).digest('hex').slice(0, 24);
    return `\\\\.\\pipe\\keyping-mcp-${id}`;
  }
  return path.join(dataDir, SOCKET_FILE);
}

export function mcpTokenPath(dataDir: string): string {
  return path.join(dataDir, MCP_TOKEN_FILE);
}
