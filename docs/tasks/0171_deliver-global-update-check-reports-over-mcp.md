---
schema_version: 1
name: Deliver global update check reports over MCP
status: todo
template: feature-impl
created_at: 2026-12-15T06:20:32.610Z
updated_at: "2026-12-15T06:20:32.629Z"
feature_id: H24
priority: P2
estimate_hours: 4

---

## 0171. Deliver global update check reports over MCP

### Background

Update already serializes a report with an exit code (`apps/cli/src/commands/update.ts:509`). The gateway rejected earlier root calls while project-prefix verification had evidence (`docs/tasks/0167_register-the-12-read-only-cc-mcp-tools-in-plugins-cc-mcp-too.md:98`).

### Requirements

- [ ] R1. Prove authenticated H22 invocation through an isolated gateway root and capture a sanitized baseline receipt.
- [ ] R2. Provide --report-only with global --check --json; deliver complete reports for 0, 1 and 2 including scope-level unavailability diagnostics.
- [ ] R3. Register the argument-free cc_update_check manifest entry and preserve the ordinary CLI process exit contracts.

### Acceptance Criteria

- [ ] AC1 — Global update check delivers complete reports for all domain outcomes (req: R1, R2, R3)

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

<!-- Filled during implementation: file:line change map and concise rationale. -->

### Testing

<!-- Filled during verification: commands run, outcomes, coverage claim or N/A. -->

### Review

<!-- Filled during review: P1-P4 findings, residual risk, and final disposition. -->

### References

<!-- Links to the parent feature, design docs, related tasks, or external references. -->

### History
