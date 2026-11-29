// Utilidades de adjuntos en el renderer (lectura de archivos y formato de tamaños).
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const MAX_VAULT_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Lee un archivo y devuelve su contenido en base64 (sin el prefijo data:). */
export function fileToBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || new Error('read-failed'));
    reader.onload = () => {
      const res = String(reader.result || '');
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.readAsDataURL(file);
  });
}

export function attachmentErrorKey(err: unknown): string {
  const msg = String((err as any)?.message || err || '');
  if (msg.includes('attachment-too-large')) return 'att.error.tooLarge';
  if (msg.includes('attachment-vault-full')) return 'att.error.vaultFull';
  if (msg.includes('attachment-corrupt')) return 'att.error.corrupt';
  return 'att.error.generic';
}
