---
schema_version: 1
name: Verify the MCP report error boundary
status: done
template: feature-impl
created_at: 2026-12-15T06:20:32.614Z
updated_at: "2026-12-15T22:43:24.287Z"
feature_id: H24
priority: P2
estimate_hours: 2

dependencies: ["0172"]
done_forced: "false"
done_reason: unforced close
---

## 0173. Verify the MCP report error boundary

### Background

Update and doctor separately expose typed evidence paths. The manifest tests already assert declared output types and fixed argv (`plugins/cc/tests/mcp-tools.test.ts:85`).

### Requirements

- [x] R1. Verify CLI report-only misuse exits nonzero with stderr diagnostics and cannot dispatch update apply.
- [x] R2. Verify the gateway reports timeout and malformed child stdout as tool errors using an isolated synthetic fixture. Persist a repeatable replay and sanitized native receipts.

### Acceptance Criteria

- [x] AC1 — Report delivery preserves execution errors (req: R1, R2)

### Q&A

<!-- CLOSED decisions from refinement: what was chosen and why, what was deferred and on what
     condition. Not a parking lot for open questions — an unanswered question here means the task
     is not ready to hand off. Keep empty if none. -->

### Design

Use the installed Superskill report commands and a temporary test manifest registered only with the isolated gateway, per [the H24 verification contract](../design/mcp-read-only-follow-ups.md#h24-update-check-and-grok-bot-doctor). Keep the genuine process-failure path in the existing Spur executor. Keep the temporary fixture outside the shipped cc catalog.

### Plan

- [x] Prepare isolated fixtures with an invalid report invocation, a timed-out child and a child emitting malformed JSON.
- [x] Replay through the CLI or authenticated gateway root as applicable, asserting error shape and unchanged fixtures.
- [x] Save sanitized verification receipts with replay commands and versions. Run repository verification gates and link the final report.

### Solution

Verified the H24 report error boundary with in-process CLI tests and isolated gateway fixtures; no production code change was needed.

- `apps/cli/tests/commands/update.test.ts:1865,1895` — adds a Commander/stream-capturing CLI harness and two error-boundary tests: report-only misuse (`--report-only` alone, missing `--json`, `--no-global`, missing `--check`) exits nonzero with an `Error:` diagnostic on stderr naming `--report-only`; a valid report-only run over a stale fixture exits 0 with `exitCode: 1` in the envelope and leaves the install manifest and plugin files byte-identical (no update apply dispatched). Existing doctor misuse/report tests at `apps/cli/tests/commands/doctor.test.ts:264` cover the doctor side.
- Gateway error-boundary replay: `.spur/run/0173-gateway-replay.py` builds an isolated gateway HOME whose only registered project is a temporary synthetic fixture (`plugins/testfix/plugin.json` + `plugins/testfix/mcp-tools.yaml`, outside the shipped cc catalog) exposing `testfix_slow_call` (`timeoutMs: 1000`, sleeps 5 s) and `testfix_bad_json` (prints `not-json`, `output: json`). Through authenticated root `/mcp`, `tools/list` exposes both and each `tools/call` returns a JSON-RPC tool error: timeout in ~1.2 s naming `timed out after 1000` and malformed stdout naming `returned invalid JSON`; fixture plugin files stay hash-identical.
- Receipts: `.spur/run/0173-gateway-error-boundary.json` (Spur 0.4.64, compiled superskill 0.4.2, bearer omitted; fixture manifest content, typed tool entries, both error responses with timing, unchanged hashes) and `.spur/run/0173-cli-report-misuse.json` (seven update/doctor report-only misuse invocations with exit codes and stderr diagnostics from the compiled artifact).

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | apps/cli/tests/commands/update.test.ts:1896 and apps/cli/tests/commands/update.test.ts:1912 verify rejection diagnostics and zero apply dispatch. The installed CLI replay verified misuse with empty stdout and unchanged fixtures. |
| R2 | MET | .spur/run/H24-force-gateway.py:1 and .spur/run/H24-force-gateway.json:1 record timeout and malformed output tool errors and unchanged fixture hashes. |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| Report delivery preserves execution errors | MET | command | python3 .spur/run/H24-force-gateway.py PASS. Ten authenticated requests and unchanged fixtures. The 67 focused command tests also passed. |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

**SECU findings** (pipeline review step — verdict: PASS)

| Priority | Dimension | Location | Finding |
|----------|-----------|----------|---------|
| P4 | Verification | `.spur/run/0173-gateway-error-boundary.json` | Timeout/malformed-stdout errors are verified against a synthetic fixture manifest rather than the shipped report tools, exactly as task 0173's design directs (`output: json` decoding is shared by Spur's manifest executor). No action. |

No P1–P3 findings. R1–R2 and AC1 certified MET in `.spur/run/e9296914-b984-48b8-9e27-82527eac04d9-review-cert.json`; replay script and sanitized receipts live under `.spur/run/0173-*`.

**Forced verification (2026-12-15)**

The disposable gateway replay uses fresh ports and only stops its own processes. It verified misuse, timeout, invalid JSON and unchanged fixtures. Replay and receipts are in `.spur/run/H24-force-gateway.py` and `.spur/run/H24-force-gateway.json`.

### References

<!-- Links to the parent feature, design docs, related tasks, or external references. -->

### History

- 2026-12-15T22:18:45.076Z todo → wip (system)
- 2026-12-15T22:19:15.185Z wip → testing (system)
- 2026-12-15T22:19:17.355Z testing → done (system)

