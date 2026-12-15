---
schema_version: 1
name: Deliver Grok Bot doctor reports over MCP
status: todo
template: feature-impl
created_at: 2026-12-15T06:20:32.613Z
updated_at: "2026-12-15T06:21:05.013Z"
feature_id: H24
priority: P2
estimate_hours: 2

dependencies: ["0171"]
---

## 0172. Deliver Grok Bot doctor reports over MCP

### Background

Doctor is scoped to Grok Bot (`apps/cli/src/commands/doctor.ts:57`), and it writes the JSON health report before exiting based on availability (`apps/cli/src/commands/doctor.ts:87`).

### Requirements

- [ ] R1. Provide --report-only with --targets grok-bot --json and keep normal doctor availability and usage exit codes.
- [ ] R2. Register the argument-free cc_grok_bot_doctor manifest tool using the default probe receipt. Verify available and unavailable reports through authenticated gateway root.

### Acceptance Criteria

- [ ] AC1 — Grok Bot doctor delivers available and unavailable reports (req: R1, R2)

### Q&A

<!-- CLOSED decisions from refinement: what was chosen and why, what was deferred and on what
     condition. Not a parking lot for open questions — an unanswered question here means the task
     is not ready to hand off. Keep empty if none. -->

### Design

Apply [H24 report semantics](../design/mcp-read-only-follow-ups.md#h24-update-check-and-grok-bot-doctor) to the existing doctor handler. Reuse the report printer. Give the manifest no receipt or target override. Update the owning CLI, manifest and feature status docs with this increment.

### Plan

- [ ] Prepare isolated Sand fixtures for available and unavailable installations, including a synthetic default probe receipt.
- [ ] Add the JSON report-only mode, fixed manifest entry and docs.
- [ ] Replay default CLI exits and authenticated tool calls for both states. Record sanitized receipts and run verification gates.

### Solution

<!-- Filled during implementation: file:line change map and concise rationale. -->

### Testing

<!-- Filled during verification: commands run, outcomes, coverage claim or N/A. -->

### Review

<!-- Filled during review: P1-P4 findings, residual risk, and final disposition. -->

### References

<!-- Links to the parent feature, design docs, related tasks, or external references. -->

### History
