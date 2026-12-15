---
schema_version: 1
name: Deliver global update check reports over MCP
status: done
template: feature-impl
created_at: 2026-12-15T06:20:32.610Z
updated_at: "2026-12-15T21:34:52.183Z"
feature_id: H24
priority: P2
estimate_hours: 4

done_forced: "false"
done_reason: unforced close
---

## 0171. Deliver global update check reports over MCP

### Background

Update already serializes a report with an exit code (`apps/cli/src/commands/update.ts:509`). The gateway rejected earlier root calls while project-prefix verification had evidence (`docs/tasks/0167_register-the-12-read-only-cc-mcp-tools-in-plugins-cc-mcp-too.md:98`).

### Requirements

- [x] R1. Prove authenticated H22 invocation through an isolated gateway root and capture a sanitized baseline receipt.
- [x] R2. Provide --report-only with global --check --json; deliver complete reports for 0, 1 and 2 including scope-level unavailability diagnostics.
- [x] R3. Register the argument-free cc_update_check manifest entry and preserve the ordinary CLI process exit contracts.

### Acceptance Criteria

- [x] AC1 — Global update check delivers complete reports for all domain outcomes (req: R1, R2, R3)

### Q&A

<!-- CLOSED decisions from refinement: what was chosen and why, what was deferred and on what
     condition. Not a parking lot for open questions — an unanswered question here means the task
     is not ready to hand off. Keep empty if none. -->

### Design

Implement the global update slice in [the H24 design](../design/mcp-read-only-follow-ups.md#h24-update-check-and-grok-bot-doctor). Accept ADR-044 before diverging from ADR-042, reuse the update report builder, and expose only the fixed report argv. Keep report-mode failure diagnostics on stderr. Update the owning CLI and manifest docs.

### Plan

- [ ] Capture authenticated gateway-root H22 evidence in a disposable local configuration, with the installed Superskill binary and bearer omitted from artifacts.
- [ ] Prepare a deterministic fixture matrix for current, stale, unavailable upstream and unavailable scope with no live upstream dependency.
- [ ] Implement CLI report mode and fixed manifest registration. Verify default CLI exits and full tool reports for the same fixtures.
- [ ] Record sanitized native gateway receipts, update owning docs and run repository verification gates.

### Solution

Shipped the read-only update report mode, the argument-free `cc_update_check` MCP tool, and the authenticated gateway verification for all four domain outcomes.

- `apps/cli/src/commands/update.ts:64,89` — `UpdateOptions.reportOnly` and `UpdateJsonEnvelope.diagnostics`; `:106` registers `--report-only`; `:138,143` forwards it and routes report-mode errors to stderr (`echoError`) while non-report invocations keep the stdout error output.
- `apps/cli/src/commands/update.ts:163` — rejects `--report-only` unless `--check --json` and global scope are all present, before any scope read; `:358-365` builds a scope-inventory diagnostic (`Scope inventory unavailable (<lock path>): <error>`) for the envelope; `:373` returns process success 0 after emitting the complete report, so the `exitCode` field carries 0/1/2 and no plugin/skill apply is ever dispatched; `:535-543` includes `diagnostics` only in report mode when present (ordinary envelope shape unchanged).
- `plugins/cc/mcp-tools.yaml:324` — adds `update_check` (exposed as `cc_update_check`) with the fixed argument-free argv `[superskill, update, --check, --json, --report-only]`, read-only annotations and the shared timeout; no params or args, so callers cannot change scope, targets, marketplace or paths.
- `plugins/cc/tests/mcp-tools.test.ts:30,98,151,423` — name set grows to 15, the generic guard permits exactly the fixed update command only for `update_check`, a static test asserts the argument-free argv, and an argv execution test runs the report against an empty isolated home (exit 0, complete global envelope).
- `apps/cli/tests/commands/update.test.ts:1730` — covers `--report-only` registration/help, invalid combinations, current/stale/unavailable/scope-unavailable domains (process 0 with report exitCode 0/1/2, diagnostics on the scope fixture, zero install/apply calls), and unchanged ordinary exit contracts.
- `docs/00_ADR.md:898` — ADR-044 Proposed → Accepted. `docs/04_DESIGN.md:92,225,657,659` — update signature/report-mode semantics and the MCP manifest row/paragraph.

Verification receipts: `.spur/run/0171-gateway-h22-baseline.json` (authenticated root `/mcp` `cc_skill_validate` baseline, Spur 0.4.64, compiled superskill 0.4.2), `.spur/run/0171-gateway-update-check.json` (typed `cc_update_check` schema and root calls for current/stale/unavailable/scope fixtures with `exitCode` 0/1/2 and scope diagnostics), `.spur/run/0171-cli-exit-contract.json` (ordinary CLI exits 0/1/2 vs report-only process 0 with matching report `exitCode`), plus the replay script and fixture generator under `.spur/run/0171-*`.

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | .spur/run/0171-gateway-h22-baseline.json:1, .spur/run/0171-gateway-update-check.json:1 |
| R2 | MET | apps/cli/src/commands/update.ts:163, apps/cli/src/commands/update.ts:358, apps/cli/src/commands/update.ts:373, apps/cli/src/commands/update.ts:535, apps/cli/tests/commands/update.test.ts:1730 |
| R3 | MET | plugins/cc/mcp-tools.yaml:324, plugins/cc/tests/mcp-tools.test.ts:151, plugins/cc/tests/mcp-tools.test.ts:423, .spur/run/0171-cli-exit-contract.json:1 |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/update.test.ts (PASS) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

**SECU findings** (pipeline review step — verdict: PASS)

| Priority | Dimension | Location | Finding |
|----------|-----------|----------|---------|
| P4 | Scope | `apps/cli/src/commands/update.ts:106` | `--report-only` is registered on `update` for the manifest's fixed argv; callers cannot pass params through `cc_update_check`, but direct CLI users can still combine it with `[name]` (a valid subset report). No action. |

No P1–P3 findings. R1–R3 and AC1 certified MET in `.spur/run/d313df9d-ab0d-4594-af06-58c6376ccef7-review-cert.json`; gateway and CLI exit receipts live under `.spur/run/0171-*`.

### References

<!-- Links to the parent feature, design docs, related tasks, or external references. -->

### History

- 2026-12-15T21:34:20.840Z todo → wip (system)
- 2026-12-15T21:34:51.044Z wip → testing (system)
- 2026-12-15T21:34:52.180Z testing → done (system)

