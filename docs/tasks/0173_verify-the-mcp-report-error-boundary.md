---
schema_version: 1
name: Verify the MCP report error boundary
status: todo
template: feature-impl
created_at: 2026-12-15T06:20:32.614Z
updated_at: "2026-12-15T06:21:05.594Z"
feature_id: H24
priority: P2
estimate_hours: 2

dependencies: ["0172"]
---

## 0173. Verify the MCP report error boundary

### Background

Update and doctor separately expose typed evidence paths. The manifest tests already assert declared output types and fixed argv (`plugins/cc/tests/mcp-tools.test.ts:85`).

### Requirements

- [ ] R1. Verify CLI report-only misuse exits nonzero with stderr diagnostics and cannot dispatch update apply.
- [ ] R2. Verify the gateway reports timeout and malformed child stdout as tool errors using an isolated synthetic fixture. Persist a repeatable replay and sanitized native receipts.

### Acceptance Criteria

- [ ] AC1 — Report delivery preserves execution errors (req: R1, R2)

### Q&A

<!-- CLOSED decisions from refinement: what was chosen and why, what was deferred and on what
     condition. Not a parking lot for open questions — an unanswered question here means the task
     is not ready to hand off. Keep empty if none. -->

### Design

Use the installed Superskill report commands and a temporary test manifest registered only with the isolated gateway, per [the H24 verification contract](../design/mcp-read-only-follow-ups.md#h24-update-check-and-grok-bot-doctor). Keep the genuine process-failure path in the existing Spur executor. Keep the temporary fixture outside the shipped cc catalog.

### Plan

- [ ] Prepare isolated fixtures with an invalid report invocation, a timed-out child and a child emitting malformed JSON.
- [ ] Replay through the CLI or authenticated gateway root as applicable, asserting error shape and unchanged fixtures.
- [ ] Save sanitized verification receipts with replay commands and versions. Run repository verification gates and link the final report.

### Solution

<!-- Filled during implementation: file:line change map and concise rationale. -->

### Testing

<!-- Filled during verification: commands run, outcomes, coverage claim or N/A. -->

### Review

<!-- Filled during review: P1-P4 findings, residual risk, and final disposition. -->

### References

<!-- Links to the parent feature, design docs, related tasks, or external references. -->

### History
