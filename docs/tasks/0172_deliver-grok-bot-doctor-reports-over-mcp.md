---
schema_version: 1
name: Deliver Grok Bot doctor reports over MCP
status: done
template: feature-impl
created_at: 2026-12-15T06:20:32.613Z
updated_at: "2026-12-15T22:43:22.907Z"
feature_id: H24
priority: P2
estimate_hours: 2

dependencies: ["0171"]
done_forced: "false"
done_reason: unforced close
---

## 0172. Deliver Grok Bot doctor reports over MCP

### Background

Doctor is scoped to Grok Bot (`apps/cli/src/commands/doctor.ts:57`), and it writes the JSON health report before exiting based on availability (`apps/cli/src/commands/doctor.ts:87`).

### Requirements

- [x] R1. Provide --report-only with --targets grok-bot --json and keep normal doctor availability and usage exit codes.
- [x] R2. Register the argument-free cc_grok_bot_doctor manifest tool using the default probe receipt. Verify available and unavailable reports through authenticated gateway root.

### Acceptance Criteria

- [x] AC1 — Grok Bot doctor delivers available and unavailable reports (req: R1, R2)

### Q&A

<!-- CLOSED decisions from refinement: what was chosen and why, what was deferred and on what
     condition. Not a parking lot for open questions — an unanswered question here means the task
     is not ready to hand off. Keep empty if none. -->

### Design

Apply [H24 report semantics](../design/mcp-read-only-follow-ups.md#h24-update-check-and-grok-bot-doctor) to the existing doctor handler. Reuse the report printer. Give the manifest no receipt or target override. Update the owning CLI, manifest and feature status docs with this increment.

### Plan

- [x] Prepare isolated Sand fixtures for available and unavailable installations, including a synthetic default probe receipt.
- [x] Add the JSON report-only mode, fixed manifest entry and docs.
- [x] Replay default CLI exits and authenticated tool calls for both states. Record sanitized receipts and run verification gates.

### Solution

Shipped `superskill doctor --report-only`, the argument-free `cc_grok_bot_doctor` MCP tool, and authenticated gateway verification for available/unavailable health reports.

- `apps/cli/src/commands/doctor.ts:76,80,85` — registers `--report-only`, validates it requires `--targets grok-bot --json` and no `--receipt` (misuse exits 1 with an `Error:` on stderr via `echoError`), and in report mode emits one complete JSON report from the default probe receipt then exits 0 regardless of `available`. Operational failures in report mode exit 1 on stderr (`:104`). The ordinary handler path keeps its existing stdout output and exit codes (0 available, 1 unavailable, 2 usage).
- `plugins/cc/mcp-tools.yaml:334` — adds `grok_bot_doctor` (exposed as `cc_grok_bot_doctor`) with the fixed argument-free argv `[superskill, doctor, --targets, grok-bot, --json, --report-only]`, read-only annotations and the shared timeout; no params/args so callers cannot override target, receipt, or paths.
- `plugins/cc/tests/mcp-tools.test.ts:31,99,160,450` — name set grows to 16, the generic guard permits exactly this fixed command only for `grok_bot_doctor`, a static test pins the argument-free argv, and an argv execution test runs the tool for an isolated unavailable home and then an available Sand root.
- `apps/cli/tests/commands/doctor.test.ts:264` — covers the new option/help requirement, four misinterpretation cases (nonzero exit + stderr), and report-only process success with available/unavailable complete reports while ordinary doctor keeps exit 1/0.
- `docs/04_DESIGN.md:274,373,658,660` — doctor `--report-only` semantics and the MCP manifest row/paragraph.

Verification receipts: `.spur/run/0172-gateway-doctor.json` (typed `cc_grok_bot_doctor` schema and authenticated root calls for unavailable and available Sand fixtures; the available fixture reads the synthetic default probe receipt and reports `capabilities.state: "valid"`; Spur 0.4.64, compiled superskill 0.4.2, bearer omitted), `.spur/run/0172-cli-exit-contract.json` (ordinary CLI exits 1/0 vs report-only process 0 with matching `available`), plus `.spur/run/0172-gateway-replay.py`.

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | apps/cli/src/commands/doctor.ts:85 and apps/cli/tests/commands/doctor.test.ts:273 verify flags, usage exits and unchanged ordinary availability exits. |
| R2 | MET | .spur/run/H24-force-gateway.json:1 verifies both availability states, default receipt and argument-free schema. Delayed pipe replay delivered 104194 bytes and 400 issues. |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| Grok Bot doctor delivers available and unavailable reports | MET | command | python3 .spur/run/H24-force-gateway.py PASS. Ten authenticated requests and unchanged fixtures. The 67 focused command tests also passed. |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

**SECU findings** (pipeline review step — verdict: PASS)

| Priority | Dimension | Location | Finding |
|----------|-----------|----------|---------|
| P4 | Docs | `docs/04_DESIGN.md:373` | The doctor row says "negative report-flag misuse" where "invalid report-flag combinations" is meant. Cosmetic wording only; no action. |

No P1–P3 findings. R1–R2 and AC1 certified MET in `.spur/run/45f22711-e5f2-4404-ac60-93d69d259c20-review-cert.json`; gateway and CLI exit receipts live under `.spur/run/0172-*`.

**Forced verification (2026-12-15)**

Report-only doctor now lets stdout drain before exit. The delayed-pipe replay returned all 400 issues and 104194 bytes of JSON. Replay and receipts are in `.spur/run/H24-force-gateway.py` and `.spur/run/H24-force-gateway.json`.

### References

<!-- Links to the parent feature, design docs, related tasks, or external references. -->

### History

- 2026-12-15T21:47:16.887Z todo → wip (system)
- 2026-12-15T21:47:42.463Z wip → testing (system)
- 2026-12-15T21:47:43.474Z testing → done (system)

