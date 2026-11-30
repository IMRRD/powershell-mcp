# Exact-main Windows pwsh diagnosis (#95)

Source: `c9753204145633dd36ab23d2011d349cebb5c547`; run `46448387495`, job `141951844147`. The retained job log, Vitest JSON report and protected artifact are in `operations/evidence/issue-95-main-pwsh/` (local evidence, not publication). The report reconciles 1032 discovered assertions: 1021 passed, 5 failed, 6 skipped. Do not treat this run as green.

| Failure | Exact evidence | First unresolved boundary |
| --- | --- | --- |
| Native and legacy timeout prefix | Both `stdout=''` at the unchanged 5000ms timeout, despite expected `prefix` | Whether the child reached its first write or the pipe lost it; existing log does not distinguish these |
| Telemetry submission | `spawnSync.status=null` after approximately 30s | Child timeout versus other termination; prior assertion printed only stderr |
| Protected direct WinRM | `timedOut=true`, duration 15572ms, exit 82; script, loader, invoke and producer entered; producer-compiled and all later phases absent | Real producer `Add-Type` compilation inside bootstrap, not the synthetic prebuilt fixture |
| Protected batch WinRM | `status=timeout`, `invocationStatus=transport_error` | Same path suspected, but batch had no phase record in retained log |

The three affected test blobs are identical between the previous green main `0ec3488` and failing main `c975320`; #94 changed only synthetic supervisor fixture prebuild and its tests. Previous green PR run `46446121348` was head `a40c7d44...`; previous green main run `46447866506` was head `0ec3488...`. A passing predecessor does not prove the failure's scheduling cause. The direct phase identifies compilation as the first observed stalled interval, not why it exceeded its deadline. Concurrent runtime/scheduling contention remains a hypothesis, not a demonstrated root cause. No production timeout, error, output, security or bootstrap behavior has been changed.

Local preparation used Node `v20.20.2` with matching npm `10.8.2`, locked `npm ci --ignore-scripts`, and successful `npm run build` and `npm run typecheck`. The local PowerShell is 7.7.0, whereas the hosted failure was 7.6.10. A native-PowerShell-launched default-pool three-file run returned exit 1 with 36 passed and an unhandled `AssignProcessToJobObject: (87)` worker exit; the protected direct phase completed compilation in 3234ms and both prefix cases and telemetry submission passed. A single-worker control also exited 1 with two worker errors; telemetry submission status was 0. These runs are **not** default-pool or hosted acceptance and do not resolve the five hosted failures.

This diff adds allowlisted fixed-metadata measurements immediately before existing assertions for the three previously unobservable failure boundaries. It retains every existing assertion, timeout and real bootstrap. A future exact-head Windows pwsh job must preserve all five outcomes and distinguish child-not-started from output loss, telemetry child timeout from nonzero exit, and batch compilation from later invocation. No push, publication or deployment is authorized by this diagnosis.
