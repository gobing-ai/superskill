---
schema_version: 1
name: Expose project-scoped skill trends through the gateway
status: done
template: feature-impl
created_at: 2026-12-15T06:20:31.563Z
updated_at: "2026-12-15T21:26:53.292Z"
feature_id: H23
priority: P2
estimate_hours: 2

dependencies: ["0169"]
done_forced: "false"
done_reason: unforced close
---

## 0170. Expose project-scoped skill trends through the gateway

### Background

The existing manifest distinguishes schema checks from argv execution (`plugins/cc/tests/mcp-tools.test.ts:48`, `plugins/cc/tests/mcp-tools.test.ts:86`). Its global read-verb check currently accepts only list, verify, validate and evaluate (`plugins/cc/tests/mcp-tools.test.ts:93`). The H22 gateway-root verification requires matched authentication, as shown by the saved 401 receipt (`.spur/run/0167-reverify-gateway-root-call-valid.json:1`).

**Refine corrections (2026-12-14)**

- A broad evolve allowlist would permit other modes in future catalog edits. Require the complete fixed analysis argv and exact argument mappings.
- The gateway replay consumes snapshots published by 0169. It uses the isolated authenticated gateway pattern from 0168 and exercises both tools without taking ownership of either CLI mode.

### Requirements

- [x] R1. Register cc_skill_analyze with the exact fixed project-history invocation and only required projectRoot/path plus optional TARGETS argument.
- [x] R2. Verify project, path and target attribution and denied out-of-scope requests for both H23 tools over an authenticated gateway root using the installed CLI.

This task owns manifest registration, end-to-end evidence and feature close-out documentation.

### Acceptance Criteria

- [x] AC1 — Skill trend calls are isolated to permitted projects (req: R1, R2)

### Q&A

<!-- CLOSED decisions from refinement: what was chosen and why, what was deferred and on what
     condition. Not a parking lot for open questions — an unanswered question here means the task
     is not ready to hand off. Keep empty if none. -->

### Design

Use 0169's verified snapshot reader and 0168's permit list and authenticated gateway fixture. In `plugins/cc/mcp-tools.yaml`, declare `[superskill, skill, evolve, --analyze, --json, --mcp-project-history]`. Map `projectRoot` to `[--project-root, "{value}"]`, `path` to `["{value}"]` and optional `target` to `[--target, "{value}"]`. Retain existing JSON output, timeout and read-only annotations. In `plugins/cc/tests/mcp-tools.test.ts`, permit exactly this evolve command and assert the new tool's argument mappings and absence of write flags. Link [the H23 design](../design/mcp-read-only-follow-ups.md#h23-skill-work-orders-and-trends) from the owning CLI surface, and sync feature status at shipment.

### Plan

- [x] R1: Add the exact manifest and argv assertions before registration, then register the trend tool and update the owning docs.
- [x] R2: Seed and publish fixture history through 0169's local CLI in two projects with the same skill name and distinct score data. Include differing target records, an unlisted project and an escaping symlink.
- [x] R2: Call tools/list and both tools through the authenticated gateway root with the installed CLI. Assert typed schema and expected history while relative/unlisted/escaping paths return tool errors. Compare fixture hashes and capture sanitized replay evidence.
- [x] R1–R2: Run repository gates and link the gateway receipts for feature completion.

### Solution

Registered the read-only project-history MCP tool and verified both H23 tools through an authenticated gateway root.

- `plugins/cc/mcp-tools.yaml:297` — adds `skill_analyze` (exposed as `cc_skill_analyze`) with the exact fixed argv `[superskill, skill, evolve, --analyze, --json, --mcp-project-history]`, required absolute `projectRoot`/`path`, optional `TARGETS` `target`, read-only annotations and the shared `30000` ms timeout; no writer or non-analysis flags are reachable.
- `plugins/cc/tests/mcp-tools.test.ts:97,105` — the global read-verb guard now permits exactly the fixed analyze command (only for `skill_analyze`) and the forbidden-flag list covers `--publish-project-history`, `--confirm`, `--rollback`, `--propose-only`, `--accept`, `--reject`, `--eval-gate` and `--prune`. `:160` asserts the exact argv, param order/mappings and `TARGETS` enum; `:348` seeds two saves + publish through the 0169 source CLI in a temp project and asserts attributed `ok` output (`sampleCount` 2, path `skills/demo/SKILL.md`), target isolation (`codex` → `no_history`), relative/unlisted/escaping-path denials and byte-identical live DB/snapshot afterwards.
- `docs/04_DESIGN.md:654,677` — MCP manifest table/section documents `cc_skill_analyze` and links the H23 design from the skill-evolve surface and the project-history contract.

Gateway replay (isolated local config, Spur 0.4.64, compiled superskill 0.4.2, bearer omitted; replay script at `.spur/run/0170-gateway-replay.py`): two permitted fixture projects with same-named `skills/demo/SKILL.md` and distinct content/history plus a second same-project skill and an unlisted project. `.spur/run/0170-gateway-root-tools-list.json` shows both `cc_skill_rubric_work_order` and `cc_skill_analyze` with typed schemas; `.spur/run/0170-gateway-root-call-analyze.json` records project/path/target isolation and default-target behaviour (A demo claude 2 samples score 0.326, B demo claude 1 sample score 0.243, B other codex 1 sample, cross-target `no_history`); `.spur/run/0170-gateway-root-call-work-order.json` records the work order over the same root; `.spur/run/0170-gateway-root-call-denied.json` records relative/unlisted/escaping-symlink tool errors for both tools; `.spur/run/0170-gateway-inventory.json` shows all fixture files, stores and snapshots byte-identical with no snapshot sidecars.

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | plugins/cc/mcp-tools.yaml:297 and plugins/cc/tests/mcp-tools.test.ts:348 verify fixed analysis argv and typed input. Fresh gateway tool listing verifies both deployed schemas. |
| R2 | MET | Gateway replay `.spur/run/H23-force-gateway.json` line 1 — two allowed projects and separate targets, denied requests for both tools and unchanged fixture hashes. |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| Skill trend calls are isolated to permitted projects | MET | command | python3 .spur/run/H23-force-gateway.py (PASS, 13 authenticated requests and unchanged fixture files) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

**SECU findings** (pipeline review step — verdict: PASS)

| Priority | Dimension | Location | Finding |
|----------|-----------|----------|---------|
| P4 | Test rigor | `plugins/cc/tests/mcp-tools.test.ts:348` | The execution leg asserts deny errors via exit status + stderr length; gateway receipts additionally cover exact tool-error messages for both H23 tools. No action. |

No P1–P3 findings. R1–R2 and AC1 certified MET in `.spur/run/62897d5e-7fdb-40ea-84df-cc1311290ee6-review-cert.json`; gateway replay receipts and inventory hashes live under `.spur/run/0170-gateway-*` (Spur 0.4.64, compiled superskill 0.4.2, bearer omitted).

### References

<!-- Links to the parent feature, design docs, related tasks, or external references. -->

### History

- 2026-12-15T18:23:56.573Z todo → wip (system)
- 2026-12-15T18:25:57.026Z wip → testing (system)
- 2026-12-15T18:25:58.076Z testing → done (system)

