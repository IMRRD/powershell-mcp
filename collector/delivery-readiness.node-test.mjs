import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from './fixtures/delivery-server.mjs';

test('startup rejects an exited child even if another listener reports healthy', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'delivery-readiness-'));
  const script = join(dir, 'exit.cjs');
  writeFileSync(script, 'process.exit(7)');
  const listener = createServer((_request, response) => { response.writeHead(200); response.end('ok'); });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  try {
    await assert.rejects(start(listener.address().port, join(dir, 'events.jsonl'), false, '', script), /collector exited before ready/i);
  } finally {
    listener.close(); await once(listener, 'close');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('failed startup settles promptly and releases its child before caller removes fixture', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'delivery-readiness-'));
  const script = join(dir, 'exit.cjs');
  writeFileSync(script, 'process.exit(7)');
  try {
    const started = Date.now();
    await assert.rejects(start(0, join(dir, 'events.jsonl'), false, '', script), /collector exited before ready/i);
    assert.ok(Date.now() - started < 1500, 'early exit must not exhaust readiness polling');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('held health headers cannot outlive readiness or its owned child', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'delivery-held-health-'));
  const script = join(dir, 'listen.cjs');
  const pidFile = join(dir, 'pid');
  const listener = createServer(() => {});
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  writeFileSync(script, `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); process.stderr.write('[telemetry] collector listening on :${port}\\n'); setInterval(() => {}, 1000);`);
  try {
    const started = Date.now();
    await assert.rejects(start(port, join(dir, 'events.jsonl'), false, '', script), /collector not ready/);
    assert.ok(Date.now() - started < 3500, 'readiness has an overall bound even with held headers');
    const pid = Number(readFileSync(pidFile, 'utf8'));
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'failed startup must reap its owned child');
  } finally {
    listener.closeAllConnections();
    listener.close(); await once(listener, 'close');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('child exit aborts an in-flight held health request', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'delivery-exit-health-'));
  const script = join(dir, 'exit-after-listen.cjs');
  const listener = createServer(() => {});
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  writeFileSync(script, `process.stderr.write('[telemetry] collector listening on :${port}\\n'); setTimeout(() => process.exit(7), 200);`);
  try {
    const started = Date.now();
    await assert.rejects(start(port, join(dir, 'events.jsonl'), false, '', script), /collector exited before ready/);
    assert.ok(Date.now() - started < 1500, 'child exit aborts pending headers immediately');
  } finally {
    listener.closeAllConnections();
    listener.close(); await once(listener, 'close');
    rmSync(dir, { recursive: true, force: true });
  }
});
