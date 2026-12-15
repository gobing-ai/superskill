---
schema_version: 1
name: Expose a scoped skill rubric work order over MCP
status: todo
template: feature-impl
created_at: 2026-12-15T06:20:31.559Z
updated_at: "2026-12-15T06:31:06.009Z"
feature_id: H23
priority: P2
estimate_hours: 4

---

## 0168. Expose a scoped skill rubric work order over MCP

### Background

The existing scorer envelope contains source text, rubric and a heuristic baseline (`apps/cli/src/operations/evaluate.ts:234`). The rubric loader checks the user's override ahead of its package fallback (`packages/core/src/quality/rubric.ts:96`). The manifest starts the installed binary (`plugins/cc/mcp-tools.yaml:71`). The saved gateway-root catalog listed the H22 tools, but the saved validate call returned HTTP 401 (`.spur/run/0167-reverify-gateway-root-call-valid.json:1`).

**Refine corrections (2026-12-14)**

- Package selection was implicit. The current resolver permits home overrides, so the work order now pins embedded rubric bytes for both its envelope and baseline.
- The manifest test mirrors argv and launches the source CLI. The updated plan verifies the executable separately through a disposable gateway with matched authentication.

### Requirements

- [ ] R1. Return one JSON skill work order over `cc_skill_rubric_work_order`, using packaged rubric bytes for both the emitted rubric and its weighted baseline.
- [ ] R2. Authorize an absolute projectRoot and absolute regular SKILL.md path against the canonical operator allowlist before reading source. The command rejects incompatible evaluate modes.
- [ ] R3. Verify the installed CLI through authenticated gateway root and observe the full work order, denied calls, and unchanged project files and store.

Scope is skill work orders. Local rubric overrides, heuristic CLI behavior and other content types retain their existing behavior.

### Acceptance Criteria

- [ ] AC1 — A skill rubric work order reaches the gateway without changing the store (req: R1, R2, R3)

### Q&A

<!-- CLOSED decisions from refinement: what was chosen and why, what was deferred and on what
     condition. Not a parking lot for open questions — an unanswered question here means the task
     is not ready to hand off. Keep empty if none. -->

### Design

Use [ADR-043](../00_ADR.md#adr-043-project-roots-bound-mcp-skill-work-orders-and-history) and [the H23 design](../design/mcp-read-only-follow-ups.md#h23-skill-work-orders-and-trends). Register the fixed JSON mode in `apps/cli/src/commands/skill.ts`. Own shared root and skill-path validation in `apps/cli/src/commands/mcp-project-scope.ts` and export `resolveMcpSkillScope(projectRoot, path)` returning canonical `root`, `skillPath` and root-relative `relativePath`. Use the process environment's `SUPERSKILL_MCP_PROJECT_ROOTS` and `pathIsOrUnder`. This is the scope contract consumed by 0169.

Embed the existing rubric through Bun's text import in `packages/core/src/quality/rubric.ts`. Reuse validation and pass the parsed object to envelope construction and baseline weighting in `apps/cli/src/operations/evaluate.ts`. Reject conflicting flags before calling the existing history, ingest or save branches. Register fixed tool argv in `plugins/cc/mcp-tools.yaml` and keep the existing heuristic entry intact.

### Plan

- [ ] R3: Replay H22 validate through an isolated gateway root, with one registered cc namespace and a matching token configuration for serving and routing. Record versions and redacted tool list and call results.
- [ ] R1–R3: Extend `plugins/cc/tests/mcp-tools.test.ts` before code. Assert exact manifest args plus observed source-CLI JSON, same rubric for baseline and envelope despite a home override, denied relative and unlisted paths, in-root symlink handling, escaping symlinks and rejected evaluate modes.
- [ ] R1–R2: Implement shared scope validation, packaged rubric selection and fixed work-order mode. Update the manifest, ADR and owning surface docs.
- [ ] R3: Replay with the installed artifact on the disposable gateway. Compare file inventory and hashes across allowed and denied calls. Save sanitized request/response receipts and run repository gates.

### Solution

<!-- Filled during implementation: file:line change map and concise rationale. -->

### Testing

<!-- Filled during verification: commands run, outcomes, coverage claim or N/A. -->

### Review

<!-- Filled during review: P1-P4 findings, residual risk, and final disposition. -->

### References

<!-- Links to the parent feature, design docs, related tasks, or external references. -->

### History
