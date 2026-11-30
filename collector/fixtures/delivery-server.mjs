import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function start(port, file, unhealthy = false, fault = '', server = fileURLToPath(new URL('../server.js', import.meta.url))) {
  const env = { ...process.env, PORT: String(port), TELEMETRY_FILE: file };
  if (fault) { env.FAULT_TELEMETRY_FILE = file; env.FAULT_MODE = fault; env.NODE_OPTIONS = `--require=${fileURLToPath(new URL('../storage-fault.cjs', import.meta.url))}`; }
  const child = spawn(process.execPath, [server], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  const deadline = Date.now() + 2000;
  const controller = new AbortController();
  let listening = false;
  let exited = false;
  let stderrTail = '';
  const onData = chunk => {
    stderrTail = (stderrTail + chunk.toString()).slice(-256);
    if (stderrTail.includes(`[telemetry] collector listening on :${port}\n`)) listening = true;
  };
  const onExit = () => { exited = true; controller.abort(); };
  child.stderr.on('data', onData);
  child.on('error', onExit);
  child.on('exit', onExit);
  try {
    while (Date.now() < deadline) {
      if (exited) throw Error('collector exited before ready');
      if (listening) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        const timer = setTimeout(() => controller.abort(), remaining);
        try {
          const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: controller.signal });
          if (!exited && response.status === (unhealthy ? 503 : 200)) return child;
        } catch { if (exited) throw Error('collector exited before ready'); }
        finally { clearTimeout(timer); }
      }
      await delay(Math.min(25, Math.max(0, deadline - Date.now())));
    }
    if (exited) throw Error('collector exited before ready');
    throw Error('collector not ready');
  } catch (error) {
    controller.abort();
    await stop(child);
    throw error;
  } finally {
    child.stderr.off('data', onData);
    child.stderr.resume();
    child.off('error', onExit);
    child.off('exit', onExit);
  }
}
export async function stop(child) { if (child.exitCode === null && child.signalCode === null && child.pid) { const ended = once(child, 'exit'); child.kill(); await ended; } }
