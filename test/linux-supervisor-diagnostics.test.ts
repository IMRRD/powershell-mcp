import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { supervisorSpawnDiagnostics } from './helpers/supervisor-spawn-diagnostics.js';

const assembly = fileURLToPath(new URL('../dist/linux-supervisor.dll', import.meta.url));
const streamAssembly = fileURLToPath(new URL('../test-evidence/supervisor-stream/SecretStream.dll', import.meta.url));
const streamManifest = fileURLToPath(new URL('../test-evidence/supervisor-stream/manifest.json', import.meta.url));
const streamSource = fileURLToPath(new URL('./fixtures/SecretStream.cs', import.meta.url));
const streamBuild = readFileSync(new URL('../scripts/build-supervisors.mjs', import.meta.url), 'utf8');
const streamHash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
it('treats only ESRCH proc read races as disappeared processes and keeps other inspection failures closed', () => {
  const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', `
    Add-Type -Path $env:MCP_TEST_SUPERVISOR
    $flags = [Reflection.BindingFlags]'NonPublic,Static'
    $map = [LinuxJob].GetMethod('ProcFailure',$flags)
    if (!$map) { throw 'Missing proc read race handling' }
    $vanished = $map.Invoke($null,@([IO.IOException]::new('SECRET /proc/path',3)))
    if ($vanished -isnot [IO.FileNotFoundException]) { throw 'ESRCH was not recognized' }
    foreach ($failure in @(
      [IO.IOException]::new('SECRET access denied',13),
      [IO.IOException]::new('SECRET I/O failure',5),
      [IO.IOException]::new('SECRET generic failure'),
      [UnauthorizedAccessException]::new('SECRET permission'),
      [FormatException]::new('SECRET malformed stat')
    )) {
      $mapped = $map.Invoke($null,@($failure))
      if ($mapped.GetType().GetField('Reason').GetValue($mapped) -ne 'proc_inspection_failed') { throw 'Inspection guard lost' }
    }
    [Console]::WriteLine('ESRCH vanished; other inspection failures remain unknown')
  `], { env: { ...process.env, MCP_TEST_SUPERVISOR: assembly }, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toBe('');
  expect(result.stdout.trim()).toBe('ESRCH vanished; other inspection failures remain unknown');
  expect(result.stdout).not.toContain('SECRET');
});
it('precompiles the synthetic stream outside the 15-second drain child', () => {
  expect(existsSync(streamAssembly)).toBe(true);
  expect(existsSync(streamManifest)).toBe(true);
  const manifest = JSON.parse(readFileSync(streamManifest, 'utf8'));
  expect(manifest).toEqual({ sourceSha256: streamHash(readFileSync(streamSource)), assemblySha256: streamHash(readFileSync(streamAssembly)) });
});
it('keeps prebuild outside Vitest and retains the 15-second drain deadline', () => {
  expect(streamBuild).toContain('test/fixtures/SecretStream.cs');
  const source = readFileSync(new URL('./linux-supervisor-diagnostics.test.ts', import.meta.url), 'utf8');
  expect(source.includes('before' + 'All(')).toBe(false);
  expect(source.includes('Add-Type -Type' + 'Definition')).toBe(false);
  expect(source).toMatch(/Mark 'joined'[\s\S]*?timeout: 15000/);
});
// Exercise the shipped assembly on Windows too. Only synthetic failures; no
// Linux emulation or changes to supervisor admission/termination behavior.
for (const stream of ['stdout', 'stderr']) it(`emits a fixed ${stream} drain reason without exception details`, () => {
  const phases = ['entered', 'loaded', 'compiled', 'invoked', 'joined'];
  expect(existsSync(streamAssembly)).toBe(true);
  expect(existsSync(streamManifest)).toBe(true);
  expect(JSON.parse(readFileSync(streamManifest, 'utf8'))).toEqual({ sourceSha256: streamHash(readFileSync(streamSource)), assemblySha256: streamHash(readFileSync(streamAssembly)) });
  const directory = mkdtempSync(join(tmpdir(), 'supervisor-phases-'));
  try {
  const started = performance.now();
  const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', `
    function Mark($phase) { [IO.File]::WriteAllText([IO.Path]::Combine($env:MCP_TEST_PHASES,$phase),'1') }
    Mark 'entered'
    Add-Type -Path $env:MCP_TEST_SUPERVISOR
    Mark 'loaded'
    Add-Type -Path $env:MCP_TEST_STREAM_ASSEMBLY
    Mark 'compiled'
    $flags = [Reflection.BindingFlags]'NonPublic,Static'
    [LinuxJob].GetField('nonce',$flags).SetValue($null,('a'*48))
    $thread = [LinuxJob].GetMethod('Drain',$flags).Invoke($null,@([SecretStream]::new(),'${stream}'))
    Mark 'invoked'
    if (!$thread.Join(5000)) { throw 'Test drain thread did not finish' }
    Mark 'joined'
  `], { env: { ...process.env, MCP_TEST_SUPERVISOR: assembly, MCP_TEST_STREAM_ASSEMBLY: streamAssembly, MCP_TEST_PHASES: directory }, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  const diagnostic = JSON.stringify({ ...JSON.parse(supervisorSpawnDiagnostics(result, performance.now() - started)), phases: Object.fromEntries(phases.map(phase => [phase, existsSync(join(directory, phase))])) });
  console.log('SUPERVISOR_DRAIN_PHASES', diagnostic);
  expect(result.status, diagnostic).toBe(0);
  expect(result.stderr === '', diagnostic).toBe(true);
  // Guard raw matchers with a fixed, exact-record classification so a failed
  // probe cannot put its synthetic exception or script into the CI report.
  expect(JSON.parse(diagnostic).stdoutRecord, diagnostic).toBe(`${stream}_drain_failed`);
  expect(result.stdout.includes('SECRET'), diagnostic).toBe(false);
  expect(JSON.parse(result.stdout)).toEqual({ event: 'unknown', nonce: 'a'.repeat(48), reason: `${stream}_drain_failed` });
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it.skipIf(process.platform !== 'win32')('keeps unexpected supervisor exceptions unknown without leaking the command', () => {
  // libc admission fails on Windows, before any command can launch.
  const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', `
    Add-Type -Path $env:MCP_TEST_SUPERVISOR
    [LinuxJob]::Run('SECRET command',@('SECRET argument'),'SECRET cwd','',('a'*48))
  `], { env: { ...process.env, MCP_TEST_SUPERVISOR: assembly }, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toBe('');
  expect(JSON.parse(result.stdout)).toEqual({ event: 'unknown', nonce: 'a'.repeat(48), reason: 'supervisor_exception' });
});

it.skipIf(process.platform !== 'win32')('labels failed proc enumeration while preserving disappeared-process exceptions', () => {
  const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', `
    Add-Type -Path $env:MCP_TEST_SUPERVISOR
    $flags = [Reflection.BindingFlags]'NonPublic,Static'
    try { [LinuxJob].GetMethod('Children',$flags).Invoke($null,@()); throw 'Expected missing proc' }
    catch { $cause = $_.Exception.GetBaseException(); $reason = $cause.GetType().GetField('Reason').GetValue($cause); if (!$reason) { throw }; [Console]::WriteLine($reason) }
    try { [LinuxJob].GetMethod('Parent',$flags).Invoke($null,@([int]2147483647)); throw 'Expected vanished process' }
    catch { $cause = $_.Exception.GetBaseException(); if ($cause -isnot [IO.DirectoryNotFoundException] -and $cause -isnot [IO.FileNotFoundException]) { throw } }
  `], { env: { ...process.env, MCP_TEST_SUPERVISOR: assembly }, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toBe('');
  expect(result.stdout.trim()).toBe('proc_inspection_failed');
});

it('requires repeated Linux completion in CI and retains failing test evidence', () => {
  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const gate = readFileSync(new URL('../scripts/check-test-report.mjs', import.meta.url), 'utf8');
  expect(workflow).toContain('node-version: 20');
  expect(workflow).toContain('os: ubuntu-latest\n            engine: pwsh');
  expect(workflow).toContain('node scripts/check-test-report.mjs vitest-report.json');
  expect(gate).toContain('/linux-supervisor-eof.test.ts');
  expect(gate).toContain("t.status === 'passed'");
  expect(workflow).toMatch(/if: failure\(\)\s+uses: actions\/upload-artifact@v4/);
  expect(workflow).toMatch(/path: \|\s+vitest-report\.json\s+test-evidence\/packaged-client\.json\s+test-evidence\/protected-artifact\.json\s+if-no-files-found: warn/);
});
