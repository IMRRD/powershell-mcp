import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function start(port, file, unhealthy = false, fault = '', server = fileURLToPath(new URL('../server.js', import.meta.url))) {
  const env = { ...process.env, PORT: String(port), TELEMETRY_FILE: file };
  if (fault) { env.FAULT_TELEMETRY_FILE = file; env.FAULT_MODE = fault; env.NODE_OPTIONS = `--require=${fileURLToPath(new URL('../storage-fault.cjs', import.meta.url))}`; }
  const child = spawn(process.execPath, [server], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let listening = false;
  let exited = false;
  let stderrTail = '';
  child.stderr.on('data', chunk => {
    stderrTail = (stderrTail + chunk.toString()).slice(-256);
    if (stderrTail.includes(`[telemetry] collector listening on :${port}\n`)) listening = true;
  });
  child.once('error', () => { exited = true; });
  child.once('exit', () => { exited = true; });
  try {
    for (let i = 0; i < 80; i++) {
      if (exited) throw Error('collector exited before ready');
      if (listening) {
        try { const response = await fetch(`http://127.0.0.1:${port}/health`); if (!exited && response.status === (unhealthy ? 503 : 200)) return child; } catch {}
      }
      await delay(25);
    }
    throw Error('collector not ready');
  } catch (error) {
    await stop(child);
    throw error;
  }
}
export async function stop(child) { if (child.exitCode === null && child.signalCode === null && child.pid) { const ended = once(child, 'exit'); child.kill(); await ended; } }
