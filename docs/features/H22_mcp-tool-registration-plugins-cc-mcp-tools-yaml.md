---
schema_version: 1
id: "H22"
name: "MCP tool registration (plugins/cc/mcp-tools.yaml)"
status: done
priority: P2
tags: []
created_at: "2026-11-24T05:37:31.760Z"
updated_at: "2026-12-15T02:01:37.068Z"
confidence: MEDIUM
---

# H22: MCP tool registration (plugins/cc/mcp-tools.yaml)

## Goal

Make superskill's read-only quality and inventory checks callable from any project as typed `cc_*` MCP tools on the Spur gateway. Ship a declarative `plugins/cc/mcp-tools.yaml` that conforms to spur's downstream manifest contract (spur-new task 1447), declares an explicit read-only safety boundary, and is guarded by a test that fails when the manifest drifts from the CLI surface it wraps.

## Scope

- **In:**
  - `plugins/cc/mcp-tools.yaml` with 12 read-only, idempotent tools: `skill_list`, `<noun>_validate` and `<noun>_evaluate` for skill/agent/command/hook/magent, and `script_verify`.
  - Every path-taking tool takes a required absolute `path` param, because manifest tools run with cwd set to the superskill repo, whichever project the call came from.
  - The narrow `<noun> validate` stream fix: a valid result goes to stdout. Today every `--json` result goes to stderr (`skill.ts:77` and its four siblings), so every passing validate tool would fail with invalid JSON.
  - A repo-local contract and argv-execution test, `plugins/cc/tests/mcp-tools.test.ts`.
  - A live end-to-end check through `spur self serve` (MCP enabled) and the gateway root `/mcp`.
  - An ADR entry and the `docs/04_DESIGN.md` surface subsection.
- **Out:**
  - Mutating or file-writing verbs: `install` (including dry-run preview), `update`, skill `add`/`remove`/`update`, `scaffold`, `refine`, `evolve` apply/rollback, `evaluate --save/--ingest`, `package`, `migrate`.
  - Code-executing verbs: `script run`, `hook run`, `hook emit`.
  - `update --check` and `doctor`: they report through non-zero exits that 1447 turns into tool errors (follow-up feature).
  - Second-wave analysis tools: `evolve --analyze`, rubric envelopes (follow-up feature).
  - Workflow-backed tools, upstream loader work, and packaging/ZIP changes.

## Acceptance Criteria

```gherkin
Feature: MCP tool registration (plugins/cc/mcp-tools.yaml)

  @core
  Scenario: R1 — The manifest declares exactly the 12 cc tools in the 1447 contract shape
    # covers: I2, I14
    Given `plugins/cc/mcp-tools.yaml` parsed with `Bun.YAML.parse`
    When the plugin test inspects it
    Then `schema_version` is 1 and the tool names are exactly `skill_list`, `script_verify`, and `<noun>_validate` plus `<noun>_evaluate` for skill, agent, command, hook and magent
    And every tool carries only the keys name, description, annotations, params, command, args, output and timeoutMs, with all three annotation booleans present
    And every `<noun>_*` tool's `target` enum equals `TARGETS` in `packages/core/src/targets.ts`
    And `install_preview` is absent

  @core
  Scenario: R2 — Every tool is read-only and passes no persisting or mutating verb
    # covers: I4
    Given the parsed manifest
    When the test inspects each tool's annotations, `command` and `args`
    Then every tool declares `readOnlyHint: true`, `destructiveHint: false` and `idempotentHint: true`
    And no argv contains `--save`, `--ingest`, `--rubric`, `--history`, `--auto` or `--dry-run`
    And no `command` invokes `install`, `update`, `add`, `remove`, `scaffold`, `refine`, `evolve`, `package`, `migrate`, `doctor`, `script run`, `hook run` or `hook emit`

  @core
  Scenario: R3 — Path-taking tools require an absolute path so calls from any project resolve correctly
    # covers: I3
    Given each `<noun>_validate` and `<noun>_evaluate` tool
    When the test inspects its params
    Then `path` is a required string param whose description states it must be absolute
    And spawning the tool's argv with cwd set to a temp directory outside the repo, and an absolute fixture path, exits 0 with parseable JSON on stdout

  @core
  Scenario: R4 — A passing validate writes its JSON result to stdout
    # covers: I5
    Given a valid skill, agent, command, hook and magent fixture
    When `superskill <noun> validate <fixture> --json` runs for each noun
    Then each exits 0 with `{"valid":true,...}` on stdout and empty stderr
    And a skill fixture missing `description` still exits 1 with empty stdout and `"valid":false` JSON on stderr
    And text-mode `validate` output is byte-identical to before for both outcomes

  @core
  Scenario: R5 — Every tool's argv runs against the CLI with its declared output
    # covers: I2, I6
    Given each tool's argv, built from `command` plus its arg fragments and the frozen fixtures
    When the test spawns each one without a shell
    Then every `output: json` tool exits 0 with stdout that parses as JSON
    And every `command` starts with the `superskill` binary rather than the source tree

  @core
  Scenario: R6 — Spur serves all 12 cc tools through the project serve and the gateway
    # covers: I7, I3
    Given `spur` with task 1447, `spur self serve` running for this repo with MCP enabled, and `spur self serve --gateway`
    When `tools/list` runs on the project `/mcp` and on the gateway root `/mcp`
    Then all 12 `cc_*` names are listed with typed input schemas, and the catalog exposure issues are empty
    And a gateway `tools/call cc_skill_validate` with an absolute path from another registered project returns the validate JSON for a valid skill
    And returns a tool error carrying the findings JSON for an invalid skill

  @core
  Scenario: R7 — The decision and the tool surface are documented
    # covers: I1, I8
    Given the merged change
    When `docs/00_ADR.md` and `docs/04_DESIGN.md` are read
    Then a dated ADR entry records exposing the CLI through spur's MCP manifest, the read-only first release, invoking the installed binary, and the absolute-path rule
    And `04_DESIGN.md` lists each `cc_*` tool with its argv, params and output type
```

## Tasks

<!-- AUTO-GENERATED by spur feature refresh -->
| WBS | Task | Status |
| --- | ---- | ------ |
| 0165 | Register cc_* CLI MCP tools via plugins/cc/mcp-tools.yaml | cancelled |
| 0167 | Register the 12 read-only cc_* MCP tools in plugins/cc/mcp-tools.yaml with a drift test and live gateway E2E | done |
| 0166 | Route valid validate --json results to stdout for all five nouns | done |
<!-- END AUTO-GENERATED -->

## Notes

- 2026-11-27 refine: upstream 1447 is `done` and installed `spur@0.4.49` ships the loader, so implementation is unblocked. A probe found that a passing `validate --json` writes its JSON to stderr with empty stdout (task 0165 correction 11). The narrow stream fix is now in scope, because without it the five validate tools cannot work. The serve command is `spur self serve`, and MCP is disabled by default.

## History

- 2026-11-24T05:49:24.943Z moved J → H22 (system)
- 2026-12-15T01:09:42.239Z backlog → active (system)
- 2026-12-15T02:01:36.539Z active → verifying (system)
- 2026-12-15T02:01:37.068Z verifying → done (system)

