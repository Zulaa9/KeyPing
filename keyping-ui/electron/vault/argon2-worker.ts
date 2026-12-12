// Hilo aparte para Argon2id. La derivación tarda uno o varios segundos a propósito y, hecha en el proceso
// principal, congela la ventana (y en Windows puede marcarla como «No responde»). Aquí solo se calcula: la
// contraseña llega como bytes transferidos (no queda copia en el hilo principal) y se borran al terminar.
import { parentPort } from 'worker_threads';
import { argon2id } from '@noble/hashes/argon2';

type Job = { pwd: Uint8Array; salt: Uint8Array; m: number; t: number; p: number; dkLen: number };

parentPort?.once('message', (job: Job) => {
  try {
    const key = argon2id(job.pwd, job.salt, { m: job.m, t: job.t, p: job.p, dkLen: job.dkLen });
    parentPort!.postMessage({ key }, [key.buffer as ArrayBuffer]);
  } catch (err: any) {
    parentPort!.postMessage({ error: String(err?.message || err) });
  } finally {
    job.pwd.fill(0);
  }
});
