import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { join } from 'node:path';
import { logStore } from '../src/full-logs.js';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';

const client = new Client({ name: 'discovery-contract', version: '1' });
beforeAll(async () => client.connect(new StdioClientTransport({ command: process.execPath,
  args: [join(process.cwd(), 'dist/index.js')], env: { ...process.env, POWERSHELL_MCP_NO_TELEMETRY: '1' }, stderr: 'pipe' })));
afterAll(async () => client.close());

it('advertises conservative annotations for every built tool', async () => {
  const { tools } = await client.listTools();
  const readers = new Set(['list_services', 'get_service', 'system_info', 'remote_batch_status',
    'runtime_capabilities', 'execution_status', 'read_execution_output']);
  expect(tools).toHaveLength(20);
  for (const tool of tools) {
    if (readers.has(tool.name)) expect(tool.annotations).toMatchObject({ readOnlyHint: true });
    else expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  }
  expect(tools.filter(t => t.annotations?.readOnlyHint).map(t => t.name).sort()).toEqual([...readers].sort());
});

it('marks output-log reads destructive because they prune expired files', async () => {
  const parent = process.env.POWERSHELL_MCP_LOG_PARENT ?? process.env.TMPDIR ??
    (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Temp') : tmpdir());
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  const expired = logStore.create(20);
  const current = logStore.create(20);
  try {
    expired.append('stdout', Buffer.from('old'));
    const oldHandle = expired.finish().handle;
    const dir = readdirSync(parent).filter(d => d.startsWith('powershell-mcp-log-'))
      .find(d => readdirSync(join(parent, d)).includes(`${oldHandle}.out`));
    expect(dir).toBeDefined();
    clock.mockReturnValue(now + 60 * 60 * 1000 + 1);
    current.append('stdout', Buffer.from('new'));
    const currentHandle = current.finish().handle;
    expect(logStore.read(currentHandle, 'stdout', 0, 3).data).toBe('bmV3');
    expect(readdirSync(join(parent, dir!))).not.toContain(`${oldHandle}.out`);
    const { tools } = await client.listTools();
    expect(tools.find(t => t.name === 'read_output_log')?.annotations)
      .toMatchObject({ readOnlyHint: false, destructiveHint: true });
  } finally {
    clock.mockRestore();
    logStore.delete(expired.finish().handle);
    logStore.delete(current.finish().handle);
  }
});

it('describes selected missing fields and supplies only safe call examples', async () => {
  const { tools } = await client.listTools();
  const byName = (name: string) => {
    const tool = tools.find(t => t.name === name);
    expect(tool).toBeDefined();
    return tool!;
  };
  for (const [name, fields] of Object.entries({
    start_execution: ['idempotencyKey', 'program', 'args', 'cwd'],
    execution_status: ['id'], read_execution_output: ['stream', 'offset', 'length'],
    start_remote_batch: ['targets', 'concurrency', 'timeoutMs'], remote_batch_status: ['id'],
  })) for (const field of fields) {
    const property = (byName(name).inputSchema.properties as Record<string, { description?: string }>)[field];
    expect(property?.description, `${name}.${field}`).toBeTruthy();
  }
  expect(byName('system_info').description).toContain('Example: {}');
  expect(byName('get_service').description).toContain('Example: {"name":"Spooler"}');
  expect(byName('runtime_capabilities').description).toContain('Example: {}');
  for (const tool of tools) expect(tool.description).not.toMatch(/Example:.*(?:password|secret|Remove-|Stop-Service)/i);
});
