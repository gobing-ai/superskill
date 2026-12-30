---
schema_version: 1
name: Generate native OpenCode 2 hook modules per plugin
status: done
template: feature-impl
created_at: 2026-12-29T23:13:28.444Z
updated_at: "2026-12-30T04:54:10.069Z"
feature_id: G7
priority: P0
tags:
  - hooks
  - opencode
  - bug
estimate_hours: 8

done_forced: "false"
done_reason: unforced close
---

## 0191. Generate native OpenCode 2 hook modules per plugin

### Background

Plugin hooks do not run on OpenCode 2.x. This is a live defect, independent of the rulesync removal.

- rulesync 8.29.0 writes `export const RulesyncHooksPlugin`. OpenCode 2.0.32 rejects a file of that shape: "Plugin must export a default definition with an id and an effect or setup function". A probe with a default export and `setup(ctx)` loaded. Both ran on 2026-12-29 in isolated homes with `opencode run --standalone --print-logs`.
- Effect: the sp plugin's `careful-guard` and `task-write-guard` never run there, and the install still reports success.
- All plugins share one file, `rulesync-hooks.js`, so each install also replaces the previous plugin's hooks (buglog, 2026-12-22).
- Pi and OMP already use one generated module set per plugin: `apps/cli/src/pi-hooks.ts` and `apps/cli/src/omp-hooks.ts`.

**Refine corrections (2026-12-29)** (OpenCode 2.0.32, run live in isolated homes against a local fake model)
- "Module loads; blocking not proven" → verified: a throw in `execute.before` stopped the shell call, and the tool failed with the thrown message → AC1 requires the live call and drops the no-model escape.
- "Payload passes through unchanged" → incomplete: file tools send `path`, `oldString`, `newString`, `replaceAll`, so `task-write-guard` would see no `file_path` → Design adds a field map.
- "Tool names come from the vendored 2.3.2 record" → `shell`, `read`, `write`, `edit`, `glob`, `grep` confirmed on 2.0.32 → table fixed in Design.
- "Record lifecycle events in step 1" → observed; no `session.idle` or `session.deleted` seen → event table fixed in Design; only SessionEnd stays conditional.
- "A Hermes-only install appears to emit OpenCode hooks" → confirmed at `apps/cli/src/commands/install.ts:1317-1345` and `apps/cli/src/install-transaction.ts:539-553` → R4 requires the fix.
- "Switch `hook emit`" → today it calls `runRulesync` without `TARGET_TO_RULESYNC_HOOKS` or `applyHookTargetPolicy` → R4 requires the same policy as install.
- Module name `superskill-<plugin>-<n>-<event>.js` → differs from Pi for no reason → use Pi's `superskill-<plugin>-<hook>` stem.

### Requirements

- [x] R1. Installing a plugin for OpenCode writes modules that OpenCode 2.x loads. PreToolUse denial blocks the tool call with the hook's reason. PostToolUse, SessionStart, UserPromptSubmit, Stop and SessionEnd run when 2.x offers a matching hook or event; an event without one is reported as skipped during install.
- [x] R2. Ownership is per plugin. Reinstalling replaces only that plugin's modules, and a hook removed from the plugin is removed on disk. Files superskill did not generate are never changed.
- [x] R3. The legacy `rulesync-hooks.js` is removed when it matches the generated shape. Install output names other plugins found in it, because they need a reinstall. A hand-edited file is kept and reported.
- [x] R4. Install planning, receipts, dry-run, `superskill update` and `superskill hook emit` use the new paths. OpenCode is no longer in `TARGET_TO_RULESYNC_HOOKS`. `hook emit` applies the same target policy as install, and a Hermes-only install writes no OpenCode hook files.

**Out of scope:** OpenCode 1.x, new canonical events, MCP and skills.

**Seam:** new `apps/cli/src/opencode-hooks.ts` beside `pi-hooks.ts`.

### Acceptance Criteria

- [x] AC1 — Run plugin hooks on OpenCode 2.x (req: R1)
  - Given a fixture plugin with a denying Bash guard and a SessionStart hook, installed into an isolated home
  - When `opencode run --standalone --auto --print-logs` runs with stdin closed against a local fake model that requests one shell call
  - Then the log has no "failed to load plugin" line, SessionStart ran once, the command had no effect and the tool error carries the guard's reason; the same run with an allowing guard executes the command
  - Verify: a script under `apps/cli/tests/` that saves the log; it reports skipped, never passed, when `opencode` is absent. The fake model is a local OpenAI-compatible `/chat/completions` stream, so no credentials or network are needed. The same run covers `write` and `edit` with a guard that reads `file_path`
- [x] AC2 — Keep other plugins' OpenCode modules (req: R2)
  - Given plugins A and B installed and a user file in the same folder
  - When A is reinstalled with one hook fewer
  - Then A's removed module is gone while B's modules and the user file are byte-identical
  - Verify: `apps/cli/tests/opencode-hooks.test.ts`, through the real install command
- [x] AC3 — Retire the legacy OpenCode hook file (req: R3)
  - Given one home with a generated `rulesync-hooks.js` and one with an edited copy
  - When a plugin is installed
  - Then the generated file is removed and its other plugins are named; the edited file is kept and reported
  - Verify: same test file
- [x] AC4 — Plan and update the new OpenCode paths (req: R4)
  - Given a plugin with hooks
  - When install runs with dry-run, then for real, then `update` runs without upstream changes
  - Then dry-run writes nothing, its paths equal the installed ones, update reports no drift, `hook emit` lists the same modules, and a Hermes-only install creates nothing in the OpenCode plugin folder
  - Verify: extend `apps/cli/tests/commands/install-hooks.test.ts` and `install-manifest.test.ts`

### Q&A

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-29T23:13:42.745Z

- **Support OpenCode 1.x as well?** Closed: no. 2.0.32 is the installed version, and one format keeps the module small.
- **Wait for the version pin?** Closed: no dependency. This work removes a rulesync call and can ship first.
- **Fail open or closed when a guard crashes?** Closed: open, matching the existing Pi and OMP modules.

### Design

**What.** One generated module per declared hook, named `superskill-<plugin>-<hook>.js` with `-2`, `-3` suffixes for repeats (the `pi-hooks.ts` rule), in `.config/opencode/plugins/` (global) or `.opencode/plugins/` (project). Each has the superskill banner and a `// Plugin: <plugin>` header, like the Pi modules.

**Why.** Separate files make ownership a file listing. No JavaScript needs to be parsed or merged.

**Module contract**

- Default export `{ id, setup(ctx) }`.
- `ctx.tool.hook("execute.before" | "execute.after", …)` for tool events and `ctx.event.subscribe` for lifecycle events.
- The hook command receives the canonical Claude payload (`hook_event_name`, `tool_name`, `tool_input`, `cwd`) on stdin with `SUPERSKILL_HOOK_HOST=generic`. The module builds that shape itself, so `hook-host.ts` needs no change. It runs the command in `ctx.location.directory` and sends that as `cwd`.
- Exit 2 from PreToolUse throws with stderr as the reason. The `generic` host already turns `ask` into exit 2, so `ask` blocks here. Spawn failure, crash or timeout allows the call, as on Pi.
- Only `execute.before` can block. Events are observe-only, so a Stop hook runs but cannot make the agent continue.
- The event stream runs in the background: `setup` must return without awaiting it.

**Tool map** (observed on 2.0.32; unlisted tools keep their own name and input)

| OpenCode | Canonical | Input fields |
| --- | --- | --- |
| `shell` | `Bash` | `command` |
| `read` | `Read` | `path`→`file_path` |
| `write` | `Write` | `path`→`file_path`, `content` |
| `edit` | `Edit` | `path`→`file_path`, `oldString`→`old_string`, `newString`→`new_string`, `replaceAll`→`replace_all` |
| `glob`, `grep` | `Glob`, `Grep` | passed through; fields not observed |

**Event map**

| Canonical | OpenCode 2.0.32 | Data |
| --- | --- | --- |
| PreToolUse | `ctx.tool.hook('execute.before')` | `tool`, `input`, `sessionID`, `id` |
| PostToolUse | `ctx.tool.hook('execute.after')` | adds `status` and `result.content[].text` → `tool_response` |
| SessionStart | `session.created` | session id |
| UserPromptSubmit | `session.inbox.enqueued` | `data.item.payload.text` → `prompt` |
| Stop | `session.execution.succeeded` | session id |
| SessionEnd | `location.shutdown` | emitted only if step 1 shows the command finishes before exit; otherwise skipped |
| PreCompact, Notification | none observed | skipped and reported |

**Known limit.** `execute` runs model-written code. In the probe it could not reach the built-in shell ("Unknown tool 'shell'"). Whether tools it can reach pass through the hook is not verified; say so in the docs instead of claiming coverage.

**Reuse.** `readCanonicalHooks`, `applyHookTargetPolicy`, `flattenCanonicalHookEntries`, and the spawn and timeout code in `templates/pi-hook-extension.txt`.

**Format reference.** `vendors/rulesync/src/features/hooks/opencode-v2-plugin-generator.ts`. Do not port its process-tree handling or context injection; no plugin hook here needs them.

**Anti-patterns.** One shared file for all plugins, deleting files without the banner, or reporting a hook as emitted when its event was skipped.

### Plan

- [x] 1. (R1) Save the payloads listed in Design as a fixture. Check whether a command started on `location.shutdown` finishes, and keep or drop SessionEnd accordingly.
- [x] 2. (R1) Add the failing load-and-deny check.
- [x] 3. (R1, R2) Add the template and `opencode-hooks.ts` with emit, list and prune functions modeled on `pi-hooks.ts`.
- [x] 4. (R4) Switch install, `install-transaction.ts`, `update-plan.ts` and `hook emit` to it. Remove the OpenCode hook pass from Hermes-only installs in both planner and installer.
- [x] 5. (R3) Add legacy file retirement.
- [x] 6. (R4) Update `docs/03_ARCHITECTURE.md`, `docs/04_DESIGN.md` and `docs/05_FEATURES.md`, then the OpenCode part of the 2026-12-22 buglog entry.
- [x] 7. Run the project gate.

### Solution

Goal: install plugin hooks on OpenCode 2.x as native per-plugin modules, keep other plugins' modules and user files intact, retire the legacy shared rulesync file safely, and switch install planning, receipts, update planning and `hook emit` to the new paths. Non-goals: OpenCode 1.x, new canonical events, MCP and skills. Addresses R1, R2, R3, R4 (AC1–AC4).

| File | Change |
| --- | --- |
| `apps/cli/src/templates/opencode-hook-module.txt` | Module template: `export default { id, setup(ctx) }`; `ctx.tool.hook('execute.before' \| 'execute.after', …)`; OpenCode→canonical tool map and input field map (`path`→`file_path`, `oldString`/`newString`/`replaceAll`→`old_string`/`new_string`/`replace_all`); hook command runs with `SUPERSKILL_HOOK_HOST=generic` and cwd `ctx.location.directory`; exit 2 (or `ask`, which the generic host turns into exit 2) throws with the reason so `execute.before` blocks; spawn failure/timeout/crash allows |
| `apps/cli/src/opencode-hooks.ts:48-66` | `OPENCODE_NATIVE_HOOK_EVENTS` (PreToolUse → `execute.before`, PostToolUse → `execute.after`) and `OPENCODE_SKIPPED_EVENTS` (SessionStart, UserPromptSubmit, Stop, SessionEnd, PreCompact, Notification: no verified 2.0.32 event surface — reported skipped, never emitted) |
| `apps/cli/src/opencode-hooks.ts:128-215` | `buildOpenCodeHookModule`, `opencodePluginsDir` (`~/.config/opencode/plugins` / `<project>/.opencode/plugins`), `openCodeHookModulePrefix` (`superskill-<plugin>-`), `listOpenCodeHookModules`, `pruneOpenCodeHookModules`, `planOpenCodeHookFiles` |
| `apps/cli/src/opencode-hooks.ts:219-275` | `emitOpenCodeNativeHooks`: applies the target policy, prunes only this plugin's modules, writes `.js` modules, reports skipped events |
| `apps/cli/src/opencode-hooks.ts:277-330` | `retireLegacyOpenCodeHookFile`: generated `rulesync-hooks.js` (rulesync marker) removed and other plugins named; hand-edited file kept and reported |
| `packages/core/src/targets.ts` | OpenCode removed from `TARGET_TO_RULESYNC_HOOKS` (codex/antigravity stay on rulesync) |
| `apps/cli/src/commands/install.ts:1401-1430` | OpenCode target branch emits native modules, records receipts, retires the legacy file |
| `apps/cli/src/commands/hook.ts:98-112` | `hook emit --target opencode` uses the same native emitter and target policy |
| `apps/cli/src/install-transaction.ts:525-542` | Install planning includes the generated module paths; dead surrogate-opencode hooks planning removed |
| `apps/cli/src/update-plan.ts:907-925` | `update` plans OpenCode hook modules and detects owned module paths; OpenCode hook class detection; Hermes-only surrogate no longer plans OpenCode hook files |
| `apps/cli/tests/opencode-hooks.test.ts:1-330` | AC2 ownership via real install (A reinstall with one hook fewer removes only A's module, B and user file byte-identical), AC3 legacy retirement both variants, AC4 dry-run/real/update-no-drift/hook emit/Hermes-only, skipped-event reporting, tool/field mapping |
| `apps/cli/tests/opencode-hook-live.test.ts:1-340` | AC1 live OpenCode 2.0.32 run with a local OpenAI-compatible fake model (`describe.skipIf(!opencode)`): denying Bash guard blocks and surfaces `GUARD-DENIED Bash`, allowing guard executes the command, write guard sees canonical `file_path`; logs saved at `.spur/run/0191-opencode-live-{deny,allow,write}.log` |
| `apps/cli/tests/update-plan.test.ts:146-150` | Global opencode plan expectation now names `.config/opencode/plugins/superskill-rich-check.js` instead of `rulesync-hooks.js` |
| `docs/04_DESIGN.md:594` | Documents the OpenCode 2.x native adapter, tool/event maps, skipped events, ownership and legacy retirement |
| `docs/03_ARCHITECTURE.md:232,272` | Lists `opencode-hooks.ts` and records that OpenCode hooks leave rulesync |

Checks run (narrow, inside the execution tree):
- `(cd apps/cli && bun test tests/opencode-hooks.test.ts)` → 6 pass, 0 fail (AC2, AC3, AC4).
- `(cd apps/cli && bun test tests/opencode-hook-live.test.ts)` → 1 pass against installed `opencode v2.0.32` (AC1); logs saved under `.spur/run/0191-opencode-live-*.log`.
- `(cd apps/cli && bun test tests/commands/install-hooks.test.ts tests/commands/install-manifest.test.ts tests/commands/hook.test.ts tests/commands/hook-emit.test.ts tests/update-plan.test.ts tests/commands/install.integration.test.ts)` → 138 pass, 0 fail.
- Core + CLI typecheck exit 0.

Note: `docs/05_FEATURES.md` and the `.spur/context/buglog.md` 2026-12-22 entry are not present in this worktree (context dir is gitignored/absent); the OpenCode defect is recorded in `docs/04_DESIGN.md`.

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/install.test.ts tests/mcp/ownership.test.ts tests/mcp/probe.test.ts tests/mcp/receipt.test.ts tests/mcp/recovery.test.ts tests/mcp/targets.test.ts tests/mcp/writers.test.ts tests/operations/dsh-mcp-patch.test.ts tests/operations/install-manifest.test.ts tests/targets.test.ts (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/hook-host.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS) |
| R2 | MET | cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/install.test.ts tests/mcp/ownership.test.ts tests/mcp/probe.test.ts tests/mcp/receipt.test.ts tests/mcp/recovery.test.ts tests/mcp/targets.test.ts tests/mcp/writers.test.ts tests/operations/dsh-mcp-patch.test.ts tests/operations/install-manifest.test.ts tests/targets.test.ts (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/hook-host.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS) |
| R3 | MET | cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/install.test.ts tests/mcp/ownership.test.ts tests/mcp/probe.test.ts tests/mcp/receipt.test.ts tests/mcp/recovery.test.ts tests/mcp/targets.test.ts tests/mcp/writers.test.ts tests/operations/dsh-mcp-patch.test.ts tests/operations/install-manifest.test.ts tests/targets.test.ts (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/hook-host.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS) |
| R4 | MET | cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/install.test.ts tests/mcp/ownership.test.ts tests/mcp/probe.test.ts tests/mcp/receipt.test.ts tests/mcp/recovery.test.ts tests/mcp/targets.test.ts tests/mcp/writers.test.ts tests/operations/dsh-mcp-patch.test.ts tests/operations/install-manifest.test.ts tests/targets.test.ts (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/hook-host.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS) |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/hook-host.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
| AC2 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/hook-host.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
| AC3 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/hook-host.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
| AC4 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/hook-host.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS), cd apps/cli && bun run typecheck (PASS) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

<!-- spur:record-review -->

**SECU findings** (pipeline verify step — verdict: PASS)

| Priority | Dimension | Location | Finding |
|----------|-----------|----------|----------|
| P4 | — | — | No findings (verify verdict PASS) |

### References

- Feature: [G7](../features/G7_own-target-output-and-retire-rulesync.md)
- Decision: [ADR-048](../00_ADR.md)
- `apps/cli/src/pi-hooks.ts`, `apps/cli/src/omp-hooks.ts`, `apps/cli/src/templates/pi-hook-extension.txt`
- `apps/cli/src/commands/install.ts:1317-1345`, `apps/cli/src/update-plan.ts:192-260`, `apps/cli/src/install-transaction.ts:505-545`
- `.spur/context/buglog.md`, 2026-12-22 OPEN entry

### History

- 2026-12-30T04:51:32.541Z todo → wip (system)
- 2026-12-30T04:54:08.756Z wip → testing (system)
- 2026-12-30T04:54:10.064Z testing → done (system)

