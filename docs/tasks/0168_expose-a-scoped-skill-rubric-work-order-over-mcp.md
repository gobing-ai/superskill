---
schema_version: 1
name: Expose a scoped skill rubric work order over MCP
status: done
template: feature-impl
created_at: 2026-12-15T06:20:31.559Z
updated_at: "2026-12-15T18:02:52.931Z"
feature_id: H23
priority: P2
estimate_hours: 4

done_forced: "false"
done_reason: unforced close
---

## 0168. Expose a scoped skill rubric work order over MCP

### Background

The existing scorer envelope contains source text, rubric and a heuristic baseline (`apps/cli/src/operations/evaluate.ts:234`). The rubric loader checks the user's override ahead of its package fallback (`packages/core/src/quality/rubric.ts:96`). The manifest starts the installed binary (`plugins/cc/mcp-tools.yaml:71`). The saved gateway-root catalog listed the H22 tools, but the saved validate call returned HTTP 401 (`.spur/run/0167-reverify-gateway-root-call-valid.json:1`).

**Refine corrections (2026-12-14)**

- Package selection was implicit. The current resolver permits home overrides, so the work order now pins embedded rubric bytes for both its envelope and baseline.
- The manifest test mirrors argv and launches the source CLI. The updated plan verifies the executable separately through a disposable gateway with matched authentication.

### Requirements

- [x] R1. Return one JSON skill work order over `cc_skill_rubric_work_order`, using packaged rubric bytes for both the emitted rubric and its weighted baseline.
- [x] R2. Authorize an absolute projectRoot and absolute regular SKILL.md path against the canonical operator allowlist before reading source. The command rejects incompatible evaluate modes.
- [x] R3. Verify the installed CLI through authenticated gateway root and observe the full work order, denied calls, and unchanged project files and store.

Scope is skill work orders. Local rubric overrides, heuristic CLI behavior and other content types retain their existing behavior.

### Acceptance Criteria

- [x] AC1 — A skill rubric work order reaches the gateway without changing the store (req: R1, R2, R3)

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

Shipped the scoped, packaged-rubric skill work order over the existing MCP manifest contract.

- `apps/cli/src/commands/mcp-project-scope.ts:58` — new `resolveMcpSkillScope(projectRoot, path)` scope contract (ADR-043), shared with 0169. Parses `SUPERSKILL_MCP_PROJECT_ROOTS` via the env gateway, canonicalizes existing allowlist roots, requires an exact canonical root match, requires the path to resolve to a regular `SKILL.md` inside the root (`pathIsOrUnder`), and returns `{ root, skillPath, relativePath }`. Relative paths, malformed config, unlisted roots and escaping symlinks throw exit-1 errors; in-root symlinks pass because canonical paths stay inside the root.
- `packages/core/src/quality/rubric.ts:149` — `loadPackagedRubric(type)` embeds `src/rubrics/skill.yaml` through Bun's text import (`*.yaml` declared in `packages/core/types/assets.d.ts`) and reuses the loader's schema/registry/weight validation through the extracted `parseValidatedRubric`. It bypasses the home override; ordinary `loadRubric` is unchanged.
- `apps/cli/src/operations/evaluate.ts:277` — `evaluateWorkOrder` runs before path resolution: it rejects non-skill types and `--save`/`--ingest`/`--history`/`--rubric` before any source read or store access, resolves the scope, then emits the existing scoring envelope through `emitEnvelope` with the packaged rubric passed to both the envelope and the weighted baseline (`rubricOverride` at :220/:248).
- `apps/cli/src/commands/skill.ts:516` — registers `--mcp-work-order` and `--project-root <root>` on `skill evaluate` and forwards them to the evaluate operation.
- `plugins/cc/mcp-tools.yaml:270` — adds `skill_rubric_work_order` (exposed as `cc_skill_rubric_work_order`) with the fixed `[superskill, skill, evaluate, --json, --mcp-work-order]` argv, required absolute `projectRoot`/`path`, optional `TARGETS` `target`, and read-only annotations; the existing heuristic `skill_evaluate` entry stays intact.
- `.spur/rules/surface/check-cli-surface.yaml` — excludes the non-command `mcp-project-scope.ts` helper from the register-pattern rule.
- `docs/00_ADR.md:880` — ADR-043 Proposed → Accepted. `docs/04_DESIGN.md` — the MCP manifest table/section and `skill evaluate` surface document the new tool, env var, denial rules and packaged-rubric behaviour.
- Tests: `plugins/cc/tests/mcp-tools.test.ts:124,215` pins the manifest entry and runs the CLI from a temp cwd for success-with-home-override, denied relative/unlisted/escaping paths, in-root symlink allowance, unchanged files/store and rejected modes; `apps/cli/tests/commands/mcp-project-scope.test.ts` covers the resolver branches; `packages/core/tests/quality/rubric.test.ts:356` covers `loadPackagedRubric`.

Gateway replay receipts (isolated local config, Spur 0.4.64, compiled superskill 0.4.2, bearer omitted): `.spur/run/0168-gateway-root-tools-list.json` (root `/mcp` lists `cc_skill_rubric_work_order` with typed schema), `.spur/run/0168-gateway-root-call-work-order.json` (full work order returned), `.spur/run/0168-gateway-root-call-denied.json` (relative path, unlisted root and escaping symlink return tool errors), `.spur/run/0168-gateway-inventory.json` (fixture files and store locations byte-identical before/after; no store files).

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | plugins/cc/mcp-tools.yaml:270, packages/core/src/quality/rubric.ts:149, apps/cli/src/operations/evaluate.ts:277, plugins/cc/tests/mcp-tools.test.ts:215 |
| R2 | MET | apps/cli/src/commands/mcp-project-scope.ts:58, apps/cli/src/operations/evaluate.ts:277, apps/cli/tests/commands/mcp-project-scope.test.ts:31, plugins/cc/tests/mcp-tools.test.ts:124 |
| R3 | MET | .spur/run/0168-gateway-root-tools-list.json:1, .spur/run/0168-gateway-root-call-work-order.json:1, .spur/run/0168-gateway-root-call-denied.json:1, .spur/run/0168-gateway-inventory.json:1 |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/mcp-project-scope.test.ts tests/commands/skill-verbs.test.ts tests/commands/skill.test.ts tests/operations/evaluate-ingest.test.ts tests/operations/evaluate.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/quality/rubric.test.ts (PASS) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

**SECU findings** (pipeline review step — verdict: PASS)

| Priority | Dimension | Location | Finding |
|----------|-----------|----------|---------|
| P4 | Architecture | `apps/cli/src/commands/mcp-project-scope.ts:58` | Shared scope helper sits under `commands/` per the 0168 design; excluded from the `cli-register-pattern` surface rule. No action. |

No P1–P3 findings. R1–R3 and AC1 certified MET in `.spur/run/c114268a-4de4-42b5-a378-98fe32e0165e-review-cert.json`; gateway replay receipts live under `.spur/run/0168-gateway-*.json` (Spur 0.4.64, compiled superskill 0.4.2, bearer omitted).

### References

<!-- Links to the parent feature, design docs, related tasks, or external references. -->

### History

- 2026-12-15T18:00:30.031Z todo → wip (system)
- 2026-12-15T18:02:51.451Z wip → testing (system)
- 2026-12-15T18:02:52.926Z testing → done (system)

