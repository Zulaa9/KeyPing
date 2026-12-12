// Argon2id fuera del hilo principal (ver argon2-worker.ts). Si el hilo no se puede crear, se calcula aquí
// mismo como antes: más incómodo, pero nunca deja la bóveda sin abrir.
import { Worker } from 'worker_threads';
import * as path from 'path';
import { argon2idKey, type Argon2Params } from '../../core/kdf';
import { utf8Encode } from '../../core/bytes';

const WORKER_FILE = path.join(__dirname, 'argon2-worker.js');

function inWorker(password: string, salt: Uint8Array, params: Argon2Params, length: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(WORKER_FILE);
    } catch (err) {
      reject(err);
      return;
    }
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      void worker.terminate();
      fn();
    };
    worker.once('message', (msg: { key?: Uint8Array; error?: string }) => {
      if (msg?.key instanceof Uint8Array) finish(() => resolve(msg.key!));
      else finish(() => reject(new Error(msg?.error || 'argon2-worker-failed')));
    });
    worker.once('error', err => finish(() => reject(err)));
    worker.once('exit', code => finish(() => reject(new Error(`argon2-worker-exit-${code}`))));
    const pwd = utf8Encode(password);
    worker.postMessage(
      { pwd, salt: new Uint8Array(salt), m: params.m, t: params.t, p: params.p, dkLen: length },
      [pwd.buffer as ArrayBuffer]
    );
  });
}

/** Misma clave que argon2idKey, calculada en otro hilo para que la ventana siga respondiendo. */
export async function argon2idKeyOffThread(password: string, salt: Uint8Array, params: Argon2Params, length = 32): Promise<Uint8Array> {
  try {
    return await inWorker(password, salt, params, length);
  } catch (err: any) {
    console.error('[kdf] worker unavailable, deriving on main thread', err?.message);
    return argon2idKey(password, salt, params, length);
  }
}
