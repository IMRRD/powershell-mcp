import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
