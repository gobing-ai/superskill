---
schema_version: 1
name: Register the 12 read-only cc_* MCP tools in plugins/cc/mcp-tools.yaml with a drift test and live gateway E2E
status: todo
template: feature-impl
created_at: 2026-12-14T23:47:18.540Z
updated_at: "2026-12-14T23:57:20.943Z"
feature_id: H22
priority: P2
tags:
  - mcp
  - plugin
estimate_hours: 4

dependencies: ["0166"]
---

## 0167. Register the 12 read-only cc_* MCP tools in plugins/cc/mcp-tools.yaml with a drift test and live gateway E2E

### Background

ADR-042 / feature H22 make superskill's read-only checks callable from any project as typed `cc_*` MCP tools, using spur's downstream manifest contract (spur-new task 1447). That contract is a strict Zod schema; each tool is a fixed `command` argv plus one `args` fragment per param; there is no shell; cwd is the owning repo; and a non-zero exit becomes a tool error carrying the stderr tail. This task replaces the cancelled task 0165. Idea run be1741e1 reconciled 0165's scope (12 tools including `install_preview`, run through the source CLI) to the list the operator approved: `install_preview` is removed, `script_verify` is added, tools run the installed `superskill` binary, and paths are absolute. `update --check` and `doctor` are deferred to H24 because a non-zero exit drops stdout. `evolve --analyze` and the rubric envelope tools are deferred to H23. 0165's corrections 10–14 still apply: the contract details, the serve surface `spur self serve [--gateway]`, and MCP being off by default and needing `server.mcp.authEnv`.

**Refine corrections (2026-12-14)**

1. **`skill_list` and `script_verify` pin `--global`; `skill_list` has no params.** The dispatcher's cwd is the superskill repo, so `skill list --json` without `--global` returns `"scope":"local"` for the superskill repo, not the calling project (probed 2026-12-14). `script verify` without a scope flag would also consult the superskill repo's project root. The earlier `global?: boolean` param exposed that trap. `docs/04_DESIGN.md` § MCP tool manifest and ADR-042 are corrected to match, and the 1447 schema makes `params` optional, so a param-less tool is valid.
2. **`script_verify` stays, although it exits 2 on drift.** On drift it writes the JSON result to stdout and the reason plus the changed/added/removed paths to stderr (`apps/cli/src/commands/script-verify.ts:156`, `apps/cli/src/commands/script-verify.ts:175`). Spur's tool error carries the stderr tail, so the caller still gets actionable drift details. `update --check`, whose report is stdout-only, stays deferred to H24.
3. **Validate streams follow the exit code** (task 0166): an exit-0 result, including one with warnings, goes to stdout; invalid (1) and missing-file (2) results go to stderr.
4. **Verified argv surface** (Commander definitions): `validate <nameOrPath>` and `evaluate <nameOrPath>` both carry `-t, --target <agent>` with default `claude` (`apps/cli/src/commands/helpers.ts:16`) and `--json` (`apps/cli/src/commands/helpers.ts:85`). `skill list` has `-g, --global` and `--json` (`apps/cli/src/commands/skill.ts:468`). `script verify <plugin>` has `--json`, `--global` and `--project` (`apps/cli/src/commands/script-verify.ts:201`). `TARGETS` has 9 members (`packages/core/src/targets.ts:5`). Probed from a temp cwd: `skill list --global --json`, `script verify cc --json` and `skill evaluate <abs> --target claude --json` each exit 0 with JSON on stdout.
5. **Test determinism.** `script verify` honours `HOME_DIR`; with an empty temp `HOME_DIR` it exits 2, `{"status":"missing_root"}` goes to stdout and the reason to stderr. `skill list --global` ignores `HOME_DIR` and reads the real user scope, so its test asserts only the JSON shape.

### Requirements

- [ ] R1. Add `plugins/cc/mcp-tools.yaml` (1447 schema, `schema_version: 1`). It declares exactly `skill_list`, `script_verify`, and `<noun>_validate` and `<noun>_evaluate` for skill, agent, command, hook and magent (12 tools), with the argv, params and output listed in `docs/04_DESIGN.md` § MCP tool manifest. `skill_list` is `[superskill, skill, list, --global, --json]` with no params. `script_verify` is `[superskill, script, verify, --global, --json]` plus a required `plugin` param.
- [ ] R2. Every tool declares `readOnlyHint: true, destructiveHint: false, idempotentHint: true`. No argv carries a persisting, mutating or dry-run flag (`--save`, `--ingest`, `--auto`, `--apply`, `--dry-run`), and no tool invokes a verb on the ADR-042 exclusion list.
- [ ] R3. Each `<noun>_*` tool takes a required string `path` whose description says it must be absolute, plus an optional `target` enum equal to `TARGETS` (`packages/core/src/targets.ts`). The validate tools also take an optional `strict` boolean. No tool exposes a scope (`global`/`project`) param.
- [ ] R4. Every `command` starts with the installed `superskill` binary.
- [ ] R5. `plugins/cc/tests/mcp-tools.test.ts` checks R1–R4 statically: it parses the YAML, checks the exact name set, the annotations, the forbidden flags, `target.enum` deep-equal to `TARGETS`, and `command[0] === 'superskill'`. It also builds each tool's argv the way the 1447 dispatcher does (`command` plus fragments, `{value}` substituted), with `superskill` swapped for `bun <abs apps/cli/src/index.ts>`, and spawns it without a shell from a temp cwd with absolute fixture paths:
  - validate and evaluate on a clean fixture: exit 0, and stdout parses as JSON
  - `skill_list`: exit 0, and stdout parses as `{success:true, scope:"global", skills:[…]}`
  - `script_verify` with an empty temp `HOME_DIR`: exit 2, stdout parses as `{status:"missing_root"}`, and stderr is non-empty (the details the MCP tool error carries)
- [ ] R6. Live E2E: with `spur self serve` (MCP enabled for this repo) and `spur self serve --gateway` running, `tools/list` shows all 12 `cc_*` tools with typed schemas and no exposure issues. A gateway `tools/call cc_skill_validate` returns validate JSON for a valid skill, and a tool error carrying the findings for an invalid one. Save the JSON-RPC transcripts under `.spur/run/` so the run can be repeated.
- [ ] R7. In the same commit, mark ADR-042 Accepted, flip `docs/04_DESIGN.md` § MCP tool manifest from planned to done, and update the H22 row in `docs/05_FEATURES.md`.

### Acceptance Criteria

- [ ] AC1 — The manifest declares exactly the 12 cc tools in the 1447 contract shape (req: R1)
- [ ] AC2 — Every tool is read-only and passes no persisting or mutating verb (req: R2)
- [ ] AC3 — Path-taking tools require an absolute path so calls from any project resolve correctly (req: R3; R5)
- [ ] AC4 — Every tool's argv runs against the CLI with its declared output (req: R4; R5)
- [ ] AC5 — Spur serves all 12 cc tools through the project serve and the gateway (req: R6)
- [ ] AC6 — The decision and the tool surface are documented (req: R7)

### Q&A

<!-- CLOSED decisions from refinement: what was chosen and why, what was deferred and on what
     condition. Not a parking lot for open questions — an unanswered question here means the task
     is not ready to hand off. Keep empty if none. -->

### Design

Model the manifest on the upstream reference `spur-new/plugins/sp/mcp-tools.yaml`, with block-style annotations. Each tool has `command` = the fixed argv prefix, then one fragment per param in declaration order:

| Tool | `command` | params → fragment |
| --- | --- | --- |
| `skill_list` | `[superskill, skill, list, --global, --json]` | none |
| `script_verify` | `[superskill, script, verify, --global, --json]` | `plugin` (string, required) → `["{value}"]` |
| `<noun>_validate` | `[superskill, <noun>, validate, --json]` | `path` (string, required) → `["{value}"]`; `target` (enum TARGETS) → `["--target", "{value}"]`; `strict` (boolean) → `["--strict"]` |
| `<noun>_evaluate` | `[superskill, <noun>, evaluate, --json]` | `path`, `target` as above |

Every tool sets `output: json` and `timeoutMs: 30000`. An absolute path never starts with `-`, so it passes the 1447 option-injection guard. `plugin` is a bare plugin name: a value starting with `-` is refused by that guard, and the CLI rejects anything else. Descriptions say what the tool checks, require `path` to be absolute (the cwd is the superskill repo), and note that a failing validate returns a tool error carrying the findings.

Test (`plugins/cc/tests/mcp-tools.test.ts`): parse with `yaml` (`import { parse } from 'yaml'`, precedent `packages/core/src/quality/rubric.ts:4`) and import `TARGETS` through the workspace alias `@gobing-ai/superskill-core`. The argv builder in the test mirrors the dispatcher rule; it is test-local and not shipped. The test is listed beside the existing `plugins/cc/tests/structure.test.ts`, so it runs under `bun run test`.

Live E2E: enable MCP through a local, uncommitted serve config or env (`SPUR_MCP_ENABLED`, `server.mcp.authEnv`); committing an MCP config block needs operator approval. Reinstall the binary from this tree (`bun run build` plus the project's usual install path) before the live run, so the served tools include the 0166 stream fix.

Avoid: `inputSchema` or `shell` keys (the schema is strict), relative-path examples in descriptions, scope params, and `bun apps/cli/src/index.ts` in the shipped `command`.

### Plan

- [ ] Confirm 0166 is done; the validate spawn checks depend on it
- [ ] Write `plugins/cc/tests/mcp-tools.test.ts` first (static contract plus argv spawn) and confirm it fails while there is no manifest
- [ ] Author `plugins/cc/mcp-tools.yaml` until the test passes
- [ ] Reinstall `superskill` from this tree, then run the live E2E through the project serve and the gateway and save the transcripts under `.spur/run/`
- [ ] Update the docs: ADR-042 Accepted, the 04 section done, the 05 row
- [ ] Run `bun run check` and `bun run spur-check`

### Solution

<!-- Filled during implementation: file:line change map and concise rationale. -->

### Testing

<!-- Filled during verification: commands run, outcomes, coverage claim or N/A. -->

### Review

<!-- Filled during review: P1-P4 findings, residual risk, and final disposition. -->

### References

<!-- Links to the parent feature, design docs, related tasks, or external references. -->

### History
