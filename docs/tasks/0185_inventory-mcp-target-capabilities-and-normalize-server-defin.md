---
schema_version: 1
name: Inventory MCP target capabilities and normalize server definitions
status: done
template: standard
created_at: 2026-12-29T20:18:16.028Z
updated_at: "2026-12-30T02:09:27.878Z"
feature_id: G6
priority: P0

estimate_hours: 8
done_forced: "false"
done_reason: unforced close
---

## 0185. Inventory MCP target capabilities and normalize server definitions

### Background

SS-MCP-001, SS-MCP-002 · Feature G6 R1, R2, R3. The mapper recognizes both plugin file locations. Preserve their precedence when normalizing standalone input. See packages/core/src/mapper.ts:317 and docs/design/mcp-configuration-portability.md:52.

**Refine corrections (2026-12-29)**

- "The mapper recognizes both plugin file locations" → true, but when both exist `mcp/mcp.json` is silently ignored (`packages/core/src/mapper.ts:317-324`) → legacy install precedence stays; `mcp validate` and `mcp plan` report `ambiguous-source` when the two define the same server differently.
- Implied: one shared MCP path covers `pi` → false. `TARGET_TO_RULESYNC` sends `pi` to `codexcli`, so a `pi` install writes `.codex/config.toml` (reproduced with the CLI in an isolated home). Pi 1.12.0 reads `~/.pi/agent/mcp.json` and `.pi/mcp.json` (`pi mcp --help`) → the matrix records Pi's own files; 0186 changes the write.
- Implied: existing adapters reject bad definitions → false. `dshServersFromMcpJson` turns an entry with both `command` and `url` into stdio and ignores literal `env`/`headers` (`packages/core/src/operations/dsh-mcp-patch.ts`) → R3 validation runs before every adapter.
- Implied: an MCP command surface exists → false. The CLI has no `mcp` noun and no `uninstall` → the surface is frozen in Design.

### Requirements

- [x] R1. Preserve existing installation targets and scope. An exported matrix records, per target, scope, config path, format, transports, mechanism, evidence and tested client version. It has separate rows for `grok` and `grok-bot`. `TARGETS`, `INSTALL_TARGETS` and the default target set in `packages/core/src/targets.ts` do not change.
- [x] R2. Normalize standalone and plugin definitions identically. A plugin root and a standalone JSON file holding the same `mcpServers` object give deep-equal definitions and plan decisions for the same target. Arguments stay an array, and plugin-root variables are substituted only where the matrix says the client supports them.
- [x] R3. Reject unsafe or ambiguous definitions offline. `mcp validate` and `mcp plan` return a stable reason code for each rejected server and exit non-zero, without writes, process launch, sign-in or network access. Rejected values never appear in output.

**Out of scope:** writing any client config (0186), probes and receipts (0187), hosted platforms (0188), recovery (0189), SSE support, and any change to `superskill install` behavior.

**Seam:** new `packages/core/src/mcp/`, new `apps/cli/src/commands/mcp.ts`.

### Acceptance Criteria

- [x] AC1 — Preserve existing installation targets and scope (req: R1)
  - Given legacy mapper, rulesync, DSH and Grok Bot fixtures in isolated homes
  - When the maintainer reads the target matrix
  - Then `grok` and `grok-bot` are separate rows, every `INSTALL_TARGETS` member has a row, and the default target set equals its value before the change
  - Verify: `packages/core/tests/mcp/targets.test.ts`; existing `packages/core/tests/targets.test.ts` passes unmodified
- [x] AC2 — Normalize standalone and plugin definitions identically (req: R2)
  - Given equivalent stdio and HTTP entries in root `mcp.json`, in `mcp/mcp.json` and in a standalone file, including an argument with spaces
  - When `mcp plan --json` resolves each for the same target
  - Then decisions are deep-equal, argument boundaries survive and only documented root variables are substituted
  - Verify: `apps/cli/tests/commands/mcp.test.ts`, running the CLI against temporary homes
- [x] AC3 — Reject unsafe or ambiguous definitions offline (req: R3)
  - Given entries that mix transports, embed a marker secret, use an unsupported reference or conflict across the two plugin locations
  - When `mcp validate` or `mcp plan` runs with fetch and spawn replaced by throwing stubs
  - Then each entry reports its reason code, exit is non-zero, the home tree is byte-identical and the marker appears in neither stdout nor stderr
  - Verify: `packages/core/tests/mcp/definition.test.ts` and `apps/cli/tests/commands/mcp.test.ts`

### Q&A

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-29T22:40:12.970Z

- **Standalone syntax?** Closed: the same `{ "mcpServers": { … } }` JSON that plugins ship. One parser, no new format.
- **Extend `install` or add a noun?** Closed: add `superskill mcp`. Standalone definitions have no plugin, and no uninstall verb exists to extend. Plugin installs share the same core planner.
- **Separate `mcp update` verb?** Closed: no. Re-running `mcp install` replans and updates. This narrows the candidate list in the design doc; update that table in the implementation change.
- **Non-secret literal `env` values?** Closed: allowed, because legacy definitions use them, but output shows names only. Secret-looking names or values are rejected.
- **omp and Hermes?** Deferred to a follow-up owned by Robin: no config path was verified (Hermes is not installed here). Both report `unsupported` until a fixture proves a path.

### Design

**What.** One pure normalizer, one target matrix and one offline planner, shared by plugin and standalone inputs.

**Why.** Each adapter currently interprets `mcp.json` itself, so the same file can mean different things per target.

**Where.**

| File | Content |
| --- | --- |
| `packages/core/src/mcp/definition.ts` | types, `parseMcpDefinitions(source)` |
| `packages/core/src/mcp/targets.ts` | `MCP_TARGET_MATRIX`, `planMcp(definitions, targets, scope)` |
| `apps/cli/src/commands/mcp.ts` | `registerMcp`, verbs `validate` and `plan` |

**Frozen names.**

- `McpServerDefinition`: `{ name, transport: 'stdio', command, args, cwd?, env }` or `{ name, transport: 'http', url, headers }`. `env` and `headers` map a name to `{ ref: string }` or `{ literal: string }`.
- `McpPlanEntry`: `{ server, target, scope, path, action, reason?, revision }`. `action` is `add | update | unchanged | conflict | guided | bundle | unsupported`. `revision` is the SHA-256 of the config file, or `null` when absent.
- Reason codes: `ambiguous-transport`, `missing-transport`, `unsupported-transport`, `embedded-secret`, `unsupported-reference`, `ambiguous-source`, `invalid-name`, `no-verified-adapter`, `host-plugin-owned`.
- CLI: `superskill mcp validate <source> [--json]` and `superskill mcp plan <source> --targets <list> [--no-global] [--json]`. `<source>` is a JSON file or a plugin root. Scope flags match `install`.

**Matrix, first version.** Paths marked † were observed on 2026-12-29 by running the client in an isolated home.

| Target | Global | Project | Format |
| --- | --- | --- | --- |
| codex 0.180.0 | `$CODEX_HOME/config.toml` † | `.codex/config.toml` | TOML |
| pi 1.12.0 | `~/.pi/agent/mcp.json` † | `.pi/mcp.json` †, ignored until the project is trusted | JSON |
| opencode 2.0.32 | `.config/opencode/opencode.jsonc`, then `.json` | `opencode.jsonc`, then `.json` | JSONC |
| antigravity-cli 1.6.5, antigravity-ide | `.gemini/config/mcp_config.json` † (CLI) | `.agents/mcp_config.json` | JSON |
| grok 1.0.106 | `~/.grok/config.toml` † | `.grok/config.toml` † | TOML |
| claude 2.1.358 | client-managed `.claude.json` †, through `claude mcp` | `.mcp.json` † | JSON |
| dsh | `~/.dsh/profiles/headless/cordis.patch.yml` | none | YAML patch |
| grok-bot | bundle only | none | JSON |
| omp, hermes | `unsupported: no-verified-adapter` | same | — |

For a plugin source, `claude`, `omp` and `grok` return `guided: host-plugin-owned`, because their native plugin installers own that content. Standalone sources use the rows above.

**Algorithm.** Read source → parse → validate every server → resolve paths from the matrix → read the live file → choose `action`. Without ownership data (0186), an identical or different same-name entry is reported as `conflict`.

**Validation rules.**

- Exactly one of `command` or `url`. `type: "sse"` is `unsupported-transport`.
- A reference is a whole-value `${NAME}`, or `Bearer ${NAME}` in `Authorization`. Defaults, nesting and command substitution are `unsupported-reference`.
- `embedded-secret`: URL userinfo; a literal under a secret-like name (token, secret, key, password, credential, authorization, cookie) in env, headers, query or `--flag` arguments. This is a heuristic: a secret under a neutral name is not detected, so output never prints literals at all.
- Names match `^[A-Za-z0-9_-]+$`. Build maps with `Object.create(null)` or `Map`; `.spur/context/buglog.md:875` records a `__proto__` bug from plugin JSON.

**Anti-patterns.** No per-target parsing of source JSON. No launching clients to detect versions during `validate` or `plan`. No change to `TARGET_TO_RULESYNC` here. No new dependency.

**Dependencies and handoff.** No prerequisites. 0186 consumes `McpServerDefinition`, `McpPlanEntry` and the matrix. 0187 adds `verify`. 0188 adds hosted rows.

### Plan

- [x] 1. (R1) Capture the current target lists and mapper precedence as passing checks.
- [x] 2. (R3) List the rejection cases, write them as failing tests, then implement `definition.ts`.
- [x] 3. (R1) Add the matrix with evidence and version fields. Confirm the unmarked paths against fixtures or client docs; downgrade any that cannot be confirmed to `unsupported`.
- [x] 4. (R2) Implement `planMcp`, then `mcp validate` and `mcp plan`, writing through `process.stdout.write`.
- [x] 5. (R2, R3) Run the CLI end to end against temporary homes for plugin and standalone sources; keep the JSON output as the evidence artifact.
- [ ] 6. Update `docs/04_DESIGN.md` and the design doc's verb table in the same change, then run `bun run spur-check` and `bun run build`.

### Solution

Goal: one offline MCP normalizer, target matrix and planner shared by plugin and standalone definitions, exposed as `superskill mcp validate` and `superskill mcp plan`. Non-goals: writing any client config (0186), probes and receipts (0187), hosted platforms (0188), recovery (0189), SSE support, any `superskill install` change. Addresses R1, R2, R3 (AC1, AC2, AC3).

| File | Change |
| --- | --- |
| `packages/core/src/mcp/definition.ts:14-68` | Frozen `McpValueRef`, stdio/http `McpServerDefinition`, `McpReasonCode` and rejection/parse-result shapes |
| `packages/core/src/mcp/definition.ts:93-145` | Reference, secret and argument-flag validation helpers (whole-value `${NAME}`, `Bearer ${NAME}`, unsupported references, secret-like names/values) |
| `packages/core/src/mcp/definition.ts:147-214` | Per-entry normalization: transport exclusivity, URL userinfo/query secrets, null-prototype env/header maps |
| `packages/core/src/mcp/definition.ts:242-278` | `parseMcpDefinitions(source)`: standalone file or plugin root with legacy `mcp.json` precedence and `ambiguous-source` on same-server differences |
| `packages/core/src/mcp/targets.ts:56-185` | Exported `MCP_TARGET_MATRIX` for every install target (separate `grok`/`grok-bot` rows, paths, format, transports, mechanism, evidence, version, plugin-root variable) |
| `packages/core/src/mcp/targets.ts:209-260` | Plugin-root substitution per matrix, matrix path resolution, SHA-256 revision and JSONC comment stripping |
| `packages/core/src/mcp/targets.ts:294-328` | Live-file server detection per format (JSON/JSONC, TOML, dsh YAML patch) used for `conflict` vs `add` |
| `packages/core/src/mcp/targets.ts:330-424` | `planMcp(definitions, targets, scope, options)`: guided/bundle/unsupported routing, add/conflict with revision, never writes |
| `packages/core/src/index.ts:25-26` | Re-export the new MCP modules from the core barrel |
| `apps/cli/src/commands/mcp.ts:78-207` | `runMcpValidateAction`, `runMcpPlanAction`, `registerMcp`; redacts literal values, prints stable reason codes only, exits 0/1/2 |
| `apps/cli/src/cli.ts:37` | Register `mcp` on the CLI program |
| `packages/core/tests/mcp/definition.test.ts:1-183` | Normalization, rejection codes, no rejected value in output, `__proto__` map safety, precedence and `ambiguous-source` |
| `packages/core/tests/mcp/targets.test.ts:1-159` | Matrix coverage and unchanged target lists, unsupported/guided/bundle routing, plugin-root substitution, revision/conflict planning |
| `apps/cli/tests/commands/mcp.test.ts:1-261` | AC2 deep-equal plan across root `mcp.json`, `mcp/mcp.json` and standalone; AC3 offline exit-2 with fetch/spawn stubs and byte-identical home; usage/registration |
| `docs/04_DESIGN.md:396-411` | Document `superskill mcp` command family and `validate`/`plan` flag surfaces |
| `docs/design/mcp-configuration-portability.md:85-94` | Mark `validate`/`plan` implemented and record that `update` has no separate verb (re-running `install` replans) |

Checks run (narrow, inside the execution tree):
- `(cd packages/core && bun test tests/mcp)` → 16 pass, 0 fail.
- `(cd apps/cli && bun test tests/commands/mcp.test.ts)` → 6 pass, 0 fail.
- `bun run --filter '@gobing-ai/superskill-core' typecheck` and `--filter '@gobing-ai/superskill' typecheck` → exit 0.
- `bunx biome check packages/core/src/mcp apps/cli/src/commands/mcp.ts apps/cli/src/cli.ts packages/core/src/index.ts packages/core/tests/mcp apps/cli/tests/commands/mcp.test.ts` → 0 warnings (10 infos).
- `(cd packages/core && bun test tests/targets.test.ts tests/package-boundary.test.ts)` → 11 pass; `(cd apps/cli && bun test tests/cli-smoke.test.ts)` → 4 pass.
- CLI probe against temporary homes (`mcp validate` + `mcp plan --targets claude,codex,grok-bot --no-global`): exit 0, redacted JSON; artifact at `.spur/run/0185-mcp-cli-evidence.json`.

Plan item 6 note: docs are updated in this change; the full `bun run spur-check` and `bun run build` run in the pipeline's `gate` state, not inside implement.

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/targets.test.ts (PASS), cd packages/core && bun run typecheck (PASS) |
| R2 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp.test.ts (PASS), cd packages/core && bun run typecheck (PASS) |
| R3 | MET | cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/targets.test.ts (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp.test.ts (PASS) |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/targets.test.ts (PASS), cd packages/core && bun run typecheck (PASS) |
| AC2 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
| AC3 | MET | command | cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/targets.test.ts (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp.test.ts (PASS) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

<!-- spur:record-review -->

**SECU findings** (pipeline verify step — verdict: PASS)

| Priority | Dimension | Location | Finding |
|----------|-----------|----------|----------|
| P4 | — | — | No findings (verify verdict PASS) |

### References

- Feature: [G6](../features/G6_portable-mcp-configuration-and-verified-connector-lifecycle.md)
- Decision: `docs/00_ADR.md`, ADR-047
- Design: [MCP configuration portability](../design/mcp-configuration-portability.md)
- Plan: [Implementation plan](../plans/2026-12-29-mcp-configuration-portability.md)

### History

- 2026-12-29T21:54:18.845Z feature_id J → G6 (system)
- 2026-12-30T02:07:36.069Z todo → wip (system)
- 2026-12-30T02:09:26.452Z wip → testing (system)
- 2026-12-30T02:09:27.872Z testing → done (system)

