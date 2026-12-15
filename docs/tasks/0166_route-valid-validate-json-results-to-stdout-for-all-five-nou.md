---
schema_version: 1
name: Route valid validate --json results to stdout for all five nouns
status: done
template: feature-impl
created_at: 2026-12-14T23:47:18.537Z
updated_at: "2026-12-15T03:43:49.516Z"
feature_id: H22
priority: P2
tags:
  - mcp
  - cli
estimate_hours: 1.5

done_forced: "false"
done_reason: unforced close
---

## 0166. Route valid validate --json results to stdout for all five nouns

### Background

`superskill <noun> validate --json` writes even a passing result to stderr. The handlers test `output !== 'Valid'` against the rendered string, and with `--json` that string is never `'Valid'` (`apps/cli/src/commands/skill.ts:77`, `apps/cli/src/commands/agent.ts:56`, `apps/cli/src/commands/command.ts:56`, `apps/cli/src/commands/hook.ts:133`, `apps/cli/src/commands/magent.ts:56`). Probed 2026-12-14 (CLI 0.4.1, cwd outside the repo): a passing `skill validate --json` exits 0 with 0 B on stdout and `{"valid":true,"findings":[]}` on stderr. Spur's 1447 manifest contract parses stdout for `output: json` tools, so every passing `cc_<noun>_validate` MCP tool would fail as invalid JSON. This task is the narrow fix that H22's manifest depends on (ADR-042). It supersedes R5 of the cancelled task 0165.

**Refine corrections (2026-12-14)**

1. **Exit codes are 0/1/2, not 0/1.** `exitFor` (`apps/cli/src/commands/helpers.ts:146`) returns 2 when a `_file` finding is present (missing or unreadable file), 1 when `valid === false`, and 0 otherwise. R2 and the test now cover all three.
2. **Routing key is the exit code, not "valid".** Text mode prints `'Valid'` only when there are zero findings (`packages/core/src/operations/validate.ts:667`). A valid result with warnings therefore renders findings text and goes to stderr today. Routing on `exitFor(result) === 0` sends every successful result to stdout in both modes. That changes the stream, and only the stream, for valid-with-warnings text output. The old "byte-identical text output" check is restated as "identical content; stream follows exit code".
3. **The five call sites are byte-identical** (`formatValidationResult` → string compare → `echo`/`echoError` → `exitFor`). The Design's own condition for a shared helper is therefore met: one helper in `helpers.ts` replaces five copies.
4. **Existing unit tests are compatible.** `apps/cli/tests/commands/command.test.ts:91-120` asserts stdout on pass and stderr on invalid (mocked). None asserts stderr for a passing JSON result.

### Requirements

- [x] R1. In `skill`, `agent`, `command`, `hook` and `magent` `validate`, choose the stream from the exit code instead of the rendered text: exit 0 → stdout, exit 1 (invalid) or 2 (missing or unreadable file) → stderr, in both text and `--json` modes.
- [x] R2. Exit codes (0/1/2 per `exitFor`) and the rendered content (`formatValidationResult`) are unchanged.
- [x] R3. An E2E test spawns the CLI from a temp cwd against absolute fixture paths for all five nouns. For the valid case it asserts exit 0, stdout parsing as `{"valid":true,...}` and empty stderr. For the invalid case it asserts exit 1, empty stdout and stderr parsing as `{"valid":false,...}`. For skill it also asserts the missing-file case: exit 2 on stderr.

### Acceptance Criteria

- [x] AC1 — A passing validate writes its JSON result to stdout (req: R1; R2; R3)

Task-only check: invalid (exit 1) and missing-file (exit 2) results stay on stderr with the same content. Text-mode content is unchanged, and only the stream of an exit-0 result with warnings moves to stdout.

### Q&A

<!-- CLOSED decisions from refinement: what was chosen and why, what was deferred and on what
     condition. Not a parking lot for open questions — an unanswered question here means the task
     is not ready to hand off. Keep empty if none. -->

### Design

Add one helper next to `exitFor` in `apps/cli/src/commands/helpers.ts`:

```ts
/** Print a validation result on the stream its exit code implies (0 → stdout, else stderr) and return the code. */
export function reportValidation(result: ValidationResult, json?: boolean): number {
    const code = exitFor(result);
    const output = formatValidationResult(result, json);
    if (code === 0) echo(output);
    else echoError(output);
    return code;
}
```

Imports in `helpers.ts`: `formatValidationResult` and `type ValidationResult` come from `'../operations/validate'`, not from core directly. The existing unit tests spy on that module namespace (`apps/cli/tests/commands/command.test.ts:99-104`), and a direct core import would bypass the spy. Add `echo` to the existing `@gobing-ai/ts-utils` import (`apps/cli/src/commands/helpers.ts:2`).

Each of the five handlers ends with `return reportValidation(result, opts.json);`, replacing the three `output`/`echo` lines. The `formatValidationResult` import moves out of a handler only when that handler no longer uses it. The rendering functions are not touched.

E2E test: `apps/cli/tests/commands/validate-streams.test.ts`. It uses `spawnSync('bun', [<abs path to apps/cli/src/index.ts>, noun, 'validate', <abs fixture>, '--json'], { cwd: <mkdtemp> })`; precedent: the `spawnSync` style in `apps/cli/tests/commands/validate-response-twin.test.ts:25`. Valid fixtures: reuse in-repo artifacts that validate clean today (`plugins/cc/skills/cc-skills`, `plugins/cc/agents/expert-skill.md`), or write minimal ones into the temp dir. Invalid fixtures: minimal temp-dir files with no frontmatter `description`. The test's assertions are the behavior contract and need no mocks.

Avoid: changing `formatValidationResult`, putting the stream choice in core (core returns data and the CLI owns I/O), and touching `evaluate`.

### Plan

- [x] Write `validate-streams.test.ts` (R3) first and confirm it fails today on the valid → stdout case for all five nouns
- [x] Add `reportValidation` to `helpers.ts` and switch the five handlers to it
- [x] Re-run the new test and the existing `command.test.ts` / `content-command-modules.test.ts` validate cases
- [x] Run `bun run check` and `bun run spur-check`

### Solution

Added `reportValidation` in `apps/cli/src/commands/helpers.ts:157`: it derives the stream from `exitFor(result)` (0 → stdout, 1/2 → stderr) and returns the code, replacing the five `output !== 'Valid'` text comparisons. The helper imports `formatValidationResult` and `ValidationResult` from `../operations/validate` so the existing namespace spies keep intercepting.

- `apps/cli/src/commands/helpers.ts:157` — `reportValidation` helper; `echo` added to the `@gobing-ai/ts-utils` import.
- `apps/cli/src/commands/skill.ts:76`, `apps/cli/src/commands/agent.ts:55`, `apps/cli/src/commands/command.ts:55`, `apps/cli/src/commands/hook.ts:132`, `apps/cli/src/commands/magent.ts:55` — all five `validate` handlers return `reportValidation(result, opts.json)`; now-unused `formatValidationResult`/`exitFor`/`echoError` imports removed.
- `apps/cli/tests/commands/validate-streams.test.ts:24` — E2E test spawning the CLI from a temp cwd: valid → exit 0 with JSON on stdout and empty stderr for all five nouns; invalid → exit 1 with JSON on stderr and empty stdout; skill missing file → exit 2 on stderr.

Exit codes (0/1/2) and the rendered content are unchanged; only the stream of an exit-0 result with warnings moves to stdout.

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | apps/cli/src/commands/helpers.ts:157, apps/cli/src/commands/skill.ts:76, apps/cli/src/commands/agent.ts:55, apps/cli/src/commands/command.ts:55, apps/cli/src/commands/hook.ts:132, apps/cli/src/commands/magent.ts:55 |
| R2 | MET | apps/cli/src/commands/helpers.ts:147, apps/cli/src/commands/helpers.ts:158 |
| R3 | MET | apps/cli/tests/commands/validate-streams.test.ts:26, apps/cli/tests/commands/validate-streams.test.ts:33, apps/cli/tests/commands/validate-streams.test.ts:41 |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/command-argv.test.ts tests/commands/agent.test.ts tests/commands/command.test.ts tests/commands/helpers.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/magent.test.ts tests/commands/skill-verbs.test.ts tests/commands/skill.test.ts tests/commands/validate-streams.test.ts tests/hook-host.test.ts (PASS), bunx biome check apps/cli/src/commands/agent.ts apps/cli/src/commands/command.ts apps/cli/src/commands/helpers.ts apps/cli/src/commands/hook.ts apps/cli/src/commands/magent.ts apps/cli/src/commands/skill.ts apps/cli/tests/commands/hook-run.test.ts apps/cli/tests/commands/validate-streams.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

<!-- spur:record-review -->

**SECU findings** (pipeline verify step — verdict: PASS)

| Priority | Dimension | Location | Finding |
|----------|-----------|----------|----------|
| P4 | — | — | No findings (verify verdict PASS) |

### References

<!-- Links to the parent feature, design docs, related tasks, or external references. -->

### History

- 2026-12-15T00:52:23.856Z todo → wip (system)
- 2026-12-15T01:09:41.613Z wip → testing (system)
- 2026-12-15T01:09:42.585Z testing → done (system)

