---
schema_version: 1
name: Expose project-scoped skill trends through the gateway
status: todo
template: feature-impl
created_at: 2026-12-15T06:20:31.563Z
updated_at: "2026-12-15T06:31:11.295Z"
feature_id: H23
priority: P2
estimate_hours: 2

dependencies: ["0169"]
---

## 0170. Expose project-scoped skill trends through the gateway

### Background

The existing manifest distinguishes schema checks from argv execution (`plugins/cc/tests/mcp-tools.test.ts:48`, `plugins/cc/tests/mcp-tools.test.ts:86`). Its global read-verb check currently accepts only list, verify, validate and evaluate (`plugins/cc/tests/mcp-tools.test.ts:93`). The H22 gateway-root verification requires matched authentication, as shown by the saved 401 receipt (`.spur/run/0167-reverify-gateway-root-call-valid.json:1`).

**Refine corrections (2026-12-14)**

- A broad evolve allowlist would permit other modes in future catalog edits. Require the complete fixed analysis argv and exact argument mappings.
- The gateway replay consumes snapshots published by 0169. It uses the isolated authenticated gateway pattern from 0168 and exercises both tools without taking ownership of either CLI mode.

### Requirements

- [ ] R1. Register cc_skill_analyze with the exact fixed project-history invocation and only required projectRoot/path plus optional TARGETS argument.
- [ ] R2. Verify project, path and target attribution and denied out-of-scope requests for both H23 tools over an authenticated gateway root using the installed CLI.

This task owns manifest registration, end-to-end evidence and feature close-out documentation.

### Acceptance Criteria

- [ ] AC1 — Skill trend calls are isolated to permitted projects (req: R1, R2)

### Q&A

<!-- CLOSED decisions from refinement: what was chosen and why, what was deferred and on what
     condition. Not a parking lot for open questions — an unanswered question here means the task
     is not ready to hand off. Keep empty if none. -->

### Design

Use 0169's verified snapshot reader and 0168's permit list and authenticated gateway fixture. In `plugins/cc/mcp-tools.yaml`, declare `[superskill, skill, evolve, --analyze, --json, --mcp-project-history]`. Map `projectRoot` to `[--project-root, "{value}"]`, `path` to `["{value}"]` and optional `target` to `[--target, "{value}"]`. Retain existing JSON output, timeout and read-only annotations. In `plugins/cc/tests/mcp-tools.test.ts`, permit exactly this evolve command and assert the new tool's argument mappings and absence of write flags. Link [the H23 design](../design/mcp-read-only-follow-ups.md#h23-skill-work-orders-and-trends) from the owning CLI surface, and sync feature status at shipment.

### Plan

- [ ] R1: Add the exact manifest and argv assertions before registration, then register the trend tool and update the owning docs.
- [ ] R2: Seed and publish fixture history through 0169's local CLI in two projects with the same skill name and distinct score data. Include differing target records, an unlisted project and an escaping symlink.
- [ ] R2: Call tools/list and both tools through the authenticated gateway root with the installed CLI. Assert typed schema and expected history while relative/unlisted/escaping paths return tool errors. Compare fixture hashes and capture sanitized replay evidence.
- [ ] R1–R2: Run repository gates and link the gateway receipts for feature completion.

### Solution

<!-- Filled during implementation: file:line change map and concise rationale. -->

### Testing

<!-- Filled during verification: commands run, outcomes, coverage claim or N/A. -->

### Review

<!-- Filled during review: P1-P4 findings, residual risk, and final disposition. -->

### References

<!-- Links to the parent feature, design docs, related tasks, or external references. -->

### History
