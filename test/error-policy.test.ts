import { selectIntegrationEngines } from "./integration-engine.js";
import { describe, it, expect } from "vitest";
import { runPowerShell } from "../src/powershell.js";
import { fromProcess } from "../src/result.js";
import { EOL, tmpdir } from "node:os";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

const nativeExe = `'${process.execPath.replace(/'/g, "''")}'`;
const engines = selectIntegrationEngines().map(engine => engine.exe);
for (const exe of engines) describe(`error policy (${exe})`, () => {
  const run = (script: string, strict = true) => runPowerShell(script, { exe, errorPolicy: strict ? "strict" : "legacy" });
  it("preserves default raw semantics and detects opt-in Write-Error with following output", async () => {
    const script = "Write-Error 'ordinary failure'; Write-Output 'after failure'";
    const legacy = await run(script, false);
    expect(legacy.exitCode).toBe(0);
    const strict = await run(script);
    expect(strict.stdout).not.toContain("after failure");
    expect(fromProcess(strict, "powershell", "local").terminationStatus).toBe("script_error");
    expect(strict.errorRecords?.[0]).toMatchObject({ category: "NotSpecified" });
  }, 20000);
  it("detects throw and parser failures, without printing the source in metadata", async () => {
    for (const script of ["Write-Output 'before'; throw 'secret-ish failure'", "function broken( {"]) {
      const result = await run(script);
      expect(fromProcess(result, "powershell", "local").terminationStatus).toBe("script_error");
      expect(result.errorRecords?.length).toBeGreaterThan(0);
      expect(JSON.stringify(result.errorRecords)).not.toContain("function broken(");
    }
  }, 20000);
  // Each case starts a supervisor and a real host that compiles the producer.
  // Give each invocation the existing test budget instead of sharing it across three hosts.
  it.each([
    ["handled errors", "try { throw 'handled' } catch { Write-Output 'recovered' }", "recovered"],
    ["console stderr", "[Console]::Error.WriteLine('diagnostic'); Write-Output 'ok'", "ok"],
  ])("does not confuse %s with strict failure", async (_kind, script, output) => {
    const result = await run(script);
    expect(result.stdout).toContain(output);
    expect(result.scriptError).toBe(false);
    expect(result.errorRecords).toEqual([]);
  }, 20000);
  it("does not confuse an earlier native exit with strict failure", async () => {
    const native = await run(`& ${nativeExe} -e 'process.exit(7)'; Write-Output 'later cmdlet'`);
    expect(native.stdout).toContain("later cmdlet");
    expect(native.errorRecords).toEqual([]);
  }, 20000);
  it.each(["Write-Error boom", "throw 'boom'"])("keeps prior output but never formats source-only literals (%s)", async failure => {
    const result = await run(`Write-Output 'BEFORE_ERROR'; ${failure}; $unused='SECRET_NOT_EMITTED_62091'; Write-Output AFTER_ERROR`);
    expect(result.protocolError).not.toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.treeTerminated).toBe(true);
    expect(result.scriptError).toBe(true);
    expect(result.stdout).toContain("BEFORE_ERROR");
    expect(result.stdout).not.toContain("AFTER_ERROR");
    expect(JSON.stringify(result)).not.toContain("SECRET_NOT_EMITTED_62091");
  });
  it("honors deliberate per-command ErrorAction Continue", async () => {
    const continued = await run("Write-Error deliberate -ErrorAction Continue; Write-Output AFTER_CONTINUE");
    expect(continued.stdout).toContain("AFTER_CONTINUE");
    expect(continued.scriptError).toBe(true);
  }, 15000);
  it("honors deliberate per-command ErrorAction SilentlyContinue", async () => {
    const silent = await run("Write-Error deliberate -ErrorAction SilentlyContinue; Write-Output AFTER_SILENT");
    expect(silent.stdout).toContain("AFTER_SILENT");
    expect(silent.scriptError).toBe(false);
  }, 15000);
  it("does not fail on successful native stderr", async () => {
    const result = await run(`& ${nativeExe} -e 'process.stderr.write(String(123))'; Write-Output AFTER_NATIVE`);
    expect(result.stdout + result.stderr).toContain("123");
    expect(result.stdout).toContain("AFTER_NATIVE");
    expect(result.scriptError).toBe(false);
  });
  it("does not fail on successful multiline native stderr", async () => {
    const result = await run(`& ${nativeExe} -e 'process.stderr.write([111,222,333].join(String.fromCharCode(10)))'; Write-Output AFTER_NATIVE`);
    expect(result.protocolError).not.toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.treeTerminated).toBe(true);
    expect(result.stdout + result.stderr).toContain("222");
    expect(result.stdout).toContain("AFTER_NATIVE");
    expect(result.scriptError).toBe(false);
    expect(result.errorRecords).toEqual([]);
  });
  it("keeps a cmdlet error using the native continuation ErrorId as a script failure", async () => {
    const result = await run("Write-Error deliberate -ErrorId NativeCommandErrorMessage -ErrorAction Continue; Write-Output AFTER_CONTINUE");
    expect(result.protocolError).not.toBe(true);
    expect(result.stdout).toContain("AFTER_CONTINUE");
    expect(result.scriptError).toBe(true);
    expect(result.errorRecords?.[0]).toMatchObject({
      fullyQualifiedErrorId: "NativeCommandErrorMessage",
      exceptionType: "Microsoft.PowerShell.Commands.WriteErrorException",
    });
  });
  it("keeps a genuine job throw matching the native continuation ErrorId as a script failure", async () => {
    const phaseDirectory = mkdtempSync(join(tmpdir(), 'job-throw-phases-'));
    try {
      const script = "[IO.File]::WriteAllText([IO.Path]::Combine($env:MCP_TEST_JOB_PHASES,'script-entered'),'1'); Start-Job { throw 'NativeCommandErrorMessage' } | Receive-Job -Wait -AutoRemoveJob -ErrorAction Continue; [IO.File]::WriteAllText([IO.Path]::Combine($env:MCP_TEST_JOB_PHASES,'receive-returned'),'1'); 'AFTER'";
      const pending = runPowerShell(script, { exe, errorPolicy: 'strict', env: { MCP_TEST_JOB_PHASES: phaseDirectory } });
      // Fixed stage labels only: no command, output, exception or private path in CI.
      const watchdog = setTimeout(() => console.log('JOB_THROW_PHASES', JSON.stringify({ scriptEntered: existsSync(join(phaseDirectory, 'script-entered')), receiveReturned: existsSync(join(phaseDirectory, 'receive-returned')), resultSettled: false })), 15_000);
      let result;
      try { result = await pending; } finally { clearTimeout(watchdog); }
      expect(existsSync(join(phaseDirectory, 'script-entered'))).toBe(true);
      expect(existsSync(join(phaseDirectory, 'receive-returned'))).toBe(true);
      expect(result.protocolError).not.toBe(true);
      expect(result.exitCode).toBe(0);
      expect(result.treeTerminated).toBe(true);
      expect(result.stdout).toBe(`NativeCommandErrorMessage${EOL}AFTER${EOL}`);
      expect(result.scriptError).toBe(true);
      expect(result.errorRecords).toEqual([{
        category: "OperationStopped",
        fullyQualifiedErrorId: "NativeCommandErrorMessage",
        exceptionType: "System.Management.Automation.RemoteException",
        message: "NativeCommandErrorMessage",
      }]);
      expect(fromProcess(result, "powershell", "local").terminationStatus).toBe("script_error");
    } finally { rmSync(phaseDirectory, { recursive: true, force: true }); }
  }, 20_000);
  it("still stops on an explicit native exit check after multiline stderr", async () => {
    const result = await run(`& ${nativeExe} -e 'process.stderr.write([111,222,333].join(String.fromCharCode(10)));process.exitCode=7'; if ($LASTEXITCODE -ne 0) { throw 'NATIVE_EXIT_CHECK' }; Write-Output AFTER_ERROR`);
    expect(result.protocolError).not.toBe(true);
    expect(result.stdout).toContain("222");
    expect(result.stdout).not.toContain("AFTER_ERROR");
    expect(result.scriptError).toBe(true);
    expect(result.errorRecords).toHaveLength(1);
    expect(result.errorRecords?.[0].message).toBe("NATIVE_EXIT_CHECK");
  });
  it("bounds metadata and flags truncation", async () => {
    const result = await run("1..30 | ForEach-Object { Write-Error ('x' * 3000) }");
    expect(result.errorRecords?.length).toBeLessThanOrEqual(8);
    expect(result.errorRecordsTruncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(result.errorRecords), "utf8")).toBeLessThan(12000);
  });
});
