---
schema_version: 1
name: Merge Codex and Antigravity hooks by owner
status: done
template: feature-impl
created_at: 2026-12-29T23:13:28.445Z
updated_at: "2026-12-30T05:58:09.433Z"
feature_id: G7
priority: P1
tags:
  - hooks
  - codex
  - antigravity
  - bug
estimate_hours: 10

dependencies: ["0191"]
done_forced: "false"
done_reason: unforced close
---

## 0192. Merge Codex and Antigravity hooks by owner

### Background

Installing one plugin replaces every other hook in the Codex and Antigravity hook files.

- Reproduced for plugins (cc, sp, kk, cc leaves only the last hook-owning plugin; buglog, 2026-12-22) and for a user's own entry. rulesync 58.0.0 does the same.
- Hermes already merges by owner through `mergeCanonicalHooks` and `reconcileOwnedHookEvents` in `apps/cli/src/hooks.ts`. Codex uses the same grouped shape.
- Antigravity has a second problem. 8.29.0 writes matchers such as `Bash`, while the vendored v58 source records that Antigravity reports `run_command`, `write_file` and similar names (agy 1.5.1). Its payload uses `toolCall`, which `normalizeHookPayload` does not recognize. Guards there probably never act. This is not yet confirmed on the installed agy 1.6.5.
- The Hermes merge treats an unreadable `hooks.json` as empty and overwrites it. Reusing it unchanged would spread that data loss.

**Refine corrections (2026-12-29)** (Codex 0.180.0 run live in isolated homes; agy 1.6.5 read from the hook documentation embedded in its binary, not run)
- "Translating matchers and payload makes Antigravity guards act" → wrong: agy blocks only on exit 0 with `{"decision":"deny"}`; a non-zero exit counts as a failed hook and the call proceeds. `superskill hook run` answers with exit 2 → R3 and Design add an `antigravity` host.
- "Antigravity Stop works with the `deny` profile" (`HOOK_TARGET_POLICY`) → wrong for 1.6.5: only `{"decision":"continue"}` keeps the agent running, and the payload has no last message → new R5.
- "Stop shape and several named groups are open" → documented: all named groups for an event run in sequence, and only PreToolUse and PostToolUse are wrapped with `matcher` → the single-group fallback is removed.
- "Codex may need the `hooks` feature flag" → no: hooks run without it, but only once trusted. Untrusted hooks were skipped with no warning seen → new R6.
- Codex honors exit 2 as a denial → verified live ("Command blocked by PreToolUse hook").
- "Switch `hook emit`" → it skips the target policy today → R4 requires the same policy as install.
- Estimate: R5, R6 and the output half of R3 add scope. The set value of 10 h is kept under the refine policy; about 13 h is more realistic.

### Requirements

- [x] R1. Installing a plugin changes only that plugin's entries in `.codex/hooks.json` and in the Antigravity `hooks.json`. User entries, other plugins' entries and unknown top-level keys are kept, and reinstalling is idempotent.
- [x] R2. An existing hook file that is unreadable or has an unexpected shape is left byte-identical, and the install reports a failure for that target. This also applies to Hermes, which shares the merge.
- [x] R3. On Antigravity, canonical tool matchers become the names the installed client reports, and `superskill hook run` receives the canonical tool name and input. Deny and ask results are returned in the form agy honors: exit 0 with a JSON decision. A matcher with no confirmed name is reported during install.
- [x] R4. Hook installation no longer calls rulesync or writes `.codex/config.toml`. Planning, receipts, dry-run, `update` and `hook emit` agree with the files written, and `hook emit` applies the same target policy as install.
- [x] R5. On Antigravity, a blocking Stop result is returned as `{"decision":"continue"}` with its reason. `cc/anti-hallucination` is no longer installed there. It, and any hook on an event agy does not offer, is reported as skipped.
- [x] R6. When an install adds or changes Codex hooks, its output says that Codex runs them only after the user trusts them. Superskill never writes trust state and never uses the trust bypass flag.

**Out of scope:** OpenCode (previous task), new canonical events, repair of hook entries that earlier installs already deleted, and an anti-hallucination Stop guard that reads agy's transcript.

**Seam:** `apps/cli/src/hooks.ts` and `apps/cli/src/hook-host.ts`.

### Acceptance Criteria

- [x] AC1 — Preserve other owners' hooks on Codex and Antigravity (req: R1)
  - Given hook files with a user entry, another plugin's entries and an unknown key
  - When a plugin is installed, reinstalled, then installed with one hook fewer
  - Then only its own entries change, the second run leaves the file byte-identical and the dropped hook is gone
  - Verify: `apps/cli/tests/commands/install-hooks.test.ts`, through the real install command, for each target in both scopes; the cc, sp, kk, cc sequence keeps every plugin
- [x] AC2 — Refuse to overwrite an unreadable hook file (req: R2)
  - Given a hook file with a syntax error for Codex, Antigravity and Hermes
  - When a plugin is installed
  - Then the file is byte-identical, the target is reported as failed with its path, and exit is non-zero
  - Verify: same test file
- [x] AC3 — Fire tool-matched hooks on Antigravity (req: R3)
  - Given recorded payloads from the installed agy for its shell and file tools
  - When each payload is matched against the written matcher and piped to `superskill hook run` with a denying guard
  - Then the matcher selects it, the guard sees the canonical name and input, and the result is exit 0 with only `{"decision":"deny","reason":…}` on stdout; an `ask` result stays `ask`
  - Verify: fixture test in `apps/cli/tests/commands/hook-run.test.ts`, plus one live agy run with its log saved; if the live run cannot be done, record it as unverified
- [x] AC4 — Install hooks without a rulesync call (req: R4)
  - Given a plugin with hooks and a runner that throws when asked for `hooks`
  - When install runs with dry-run and then for real
  - Then both succeed, planned and written paths match, `hook emit` produces the same entries, and `.codex/config.toml` is unchanged
  - Verify: same test file
- [x] AC5 — Continue or skip Stop hooks on Antigravity (req: R5)
  - Given a plugin with a blocking Stop hook and a SessionEnd hook, and the cc plugin
  - When they are installed for Antigravity and a Stop payload is piped to `superskill hook run`
  - Then the Stop entry is a flat handler list, the output is `{"decision":"continue"}` with the reason, and install reports SessionEnd and `cc/anti-hallucination` as skipped
  - Verify: `apps/cli/tests/hook-host.test.ts` and `apps/cli/tests/commands/install-hooks.test.ts`
- [x] AC6 — Tell the user that Codex hooks need trust (req: R6)
  - Given an isolated Codex home
  - When a plugin with hooks is installed, then reinstalled unchanged
  - Then the first run prints the trust notice, the second does not, and no trust state is written
  - Verify: `apps/cli/tests/commands/install-hooks.test.ts`

### Q&A

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-29T23:13:43.237Z

- **Add SessionEnd on Codex?** Deferred. rulesync 58.0.0 emits it and 8.29.0 does not. Keeping today's events separates the fix from a behavior change.
- **Restore entries lost in earlier installs?** Closed: not possible from the current files. Reinstalling each plugin restores its hooks.

#### Q&A entry — 2026-12-30T00:08:26.350Z

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-29T23:13:43.237Z

- **Add SessionEnd on Codex?** Deferred. rulesync 58.0.0 emits it and 8.29.0 does not. Keeping today's events separates the fix from a behavior change.
- **Restore entries lost in earlier installs?** Closed: not possible from the current files. Reinstalling each plugin restores its hooks.

#### Q&A entry — refine, 2026-12-29
- **Rebuild `cc/anti-hallucination` for agy now?** Closed: no. It cannot act there today, so removing it loses nothing. A working version must read `transcriptPath`, whose format is unchecked; that is separate work.
- **Mark the host with an environment prefix in the command?** Closed: no. `hookRunKey` requires the command to start with `superskill hook run`, so a prefix would break ownership. Detect agy by payload shape.

### Design

**What.** Extend the existing Hermes merge to Codex and Antigravity.

**Why.** The ownership code already exists and is tested. The new parts are two file shapes, one tool table and one host case.

| Target | File shape | Ownership |
| --- | --- | --- |
| Codex | `{ hooks: { Event: [{ matcher, hooks }] } }` | entries whose command is `superskill hook run <plugin> …` |
| Antigravity | `{ "<group>": { Event: […] } }` | group key `superskill-<plugin>` |

**Rules**

- Codex output keeps the events 8.29.0 supports: PreToolUse, PostToolUse, SessionStart, UserPromptSubmit, Stop and PreCompact.
- On Antigravity, PreToolUse and PostToolUse use `[{ matcher, hooks }]`. SessionStart and Stop are flat handler lists, although 8.29.0 wrote them wrapped. UserPromptSubmit, SessionEnd, PreCompact and Notification have no agy event.
- From the legacy Antigravity `rulesync` group, remove only the installing plugin's commands, and delete the group once empty.
- Do not write `[features] hooks = true`. Codex 0.180.0 runs hooks without it. Never override a user's `hooks = false`.
- Commands that do not start with `superskill hook run` carry no owner. They are kept and deduplicated by signature, as on Hermes.

**Antigravity host** (`hook-host.ts`)

- Add `antigravity` to `HookHost`. Select it when the stdin payload has `hookEventName` together with `conversationId` or `toolCall`. This wins over inherited variables such as `CLAUDE_PROJECT_DIR`.
- Input: `hookEventName`→`hook_event_name`, `toolCall.name`→`tool_name`, `toolCall.args`→`tool_input`, `transcriptPath`→`transcript_path`, `conversationId`→`session_id`, `continuationActive`→`stop_hook_active`. Use the payload's `cwd`: the hook process itself starts in the folder that holds `hooks.json`.
- Output: exit 0 with only the decision JSON, because agy parses stdout strictly. PreToolUse gives `deny` or `ask`; a blocking Stop gives `continue`; PostToolUse cannot block. `preToolUseByExitCode` must take this path too, so guards that print Claude-native JSON also work.

**Antigravity tools** (names present in the 1.6.5 binary; arguments from `vendors/rulesync/src/features/hooks/antigravity-hooks.ts:83-100` and its adapter)

| Canonical | agy names | Arguments |
| --- | --- | --- |
| `Bash` | `run_command` | `CommandLine`→`command` |
| `Read` | `view_file`, `read_file` | `AbsolutePath` or `Path`→`file_path` |
| `Write` | `write_to_file`, `write_file` | `TargetFile` or `Path`→`file_path`; `CodeContent` or `Content`→`content` |
| `Edit` | `replace_file_content`, `edit_file` | `TargetFile` or `Path`→`file_path`; `TargetContent` or `Target`→`old_string`; `ReplacementContent` or `Replacement`→`new_string` |

Expand each `|` alternative of a matcher through this table. Leave out and report alternatives with no row, such as `Grep`. If none remain, skip the hook; never fall back to match-all.

**Format reference.** `vendors/rulesync/src/features/hooks/{codexcli-hooks,antigravity-hooks,antigravity-hook-adapter}.ts`. Do not port the Node adapter script; `superskill hook run` already sits between the client and the guard.

### Plan

- [ ] 1. (R3) Record real agy payloads for its shell and file tools, and correct the tool table where they differ. If agy cannot run without real credentials, use the documented shapes and record the live check as unverified.
- [ ] 2. (R1, R2) Add failing tests for lost entries and for an unreadable file.
- [ ] 3. (R1, R2) Generalize the merge in `hooks.ts` and make unreadable input an error, for Hermes as well.
- [ ] 4. (R3, R5) Add the tool table and the `antigravity` case to host detection, `normalizeHookPayload`, `translateHookResult` and `preToolUseByExitCode`. Remove both Antigravity entries from the `cc/anti-hallucination` policy.
- [ ] 5. (R4, R6) Switch install, planning, update and `hook emit`; add the Codex trust notice; delete `TARGET_TO_RULESYNC_HOOKS` and `rulesyncHooksRelPaths` when unused.
- [ ] 6. (R4) Update `docs/03_ARCHITECTURE.md`, `docs/04_DESIGN.md` and `docs/05_FEATURES.md`, and close the 2026-12-22 buglog entry.
- [ ] 7. Run the project gate.

### Solution

| File | Change |
| --- | --- |
| `apps/cli/src/hooks.ts:509-968` | `HookFileError`; `CODEX_HOOK_EVENTS` / `ANTIGRAVITY_HOOK_EVENTS` / `ANTIGRAVITY_TOOL_TABLE`; `buildCodexHooksFile` (owner = `superskill hook run <plugin> …`, keeps foreign entries and unknown top-level keys) and `buildAntigravityHooksFile` (group `superskill-<plugin>`, legacy `rulesync` group pruned per plugin, matcher translation with dropped alternatives reported); `emitCodexHooks` / `emitAntigravityHooks` (trust notice on change, skipped reporting, unchanged file not rewritten) |
| `apps/cli/src/hooks.ts:393-412` | Hermes `mergeCanonicalHooks` now rejects an unreadable or unexpected hook file with `HookFileError` instead of overwriting it (R2) |
| `apps/cli/src/hooks.ts:216-225` | `targetEmitsHooks` replaces the deleted targets map; `HOOK_TARGET_POLICY['cc/anti-hallucination']` drops both Antigravity keys (R5) |
| `apps/cli/src/hook-host.ts:42-75,182-206,210-247,335-372` | `antigravity` host detected from the payload shape before `CLAUDE_PROJECT_DIR`; `normalizeAntigravityPayload` maps `toolCall.name`/`args` to canonical name/input; `translateHookResult` returns `{"decision":"deny|ask"}` for PreToolUse and `{"decision":"continue"}` for a blocking Stop at exit 0; `preToolUseByExitCode` takes the agy JSON path |
| `apps/cli/src/commands/hook-run.ts:340,400,455-465` | Passes the stdin payload to host detection, adapts legacy Claude-native PreToolUse JSON for agy, and translates a built-in runner's neutral result for the antigravity host |
| `apps/cli/src/commands/install.ts:1373-1399` | Codex/Antigravity targets emit through the ownership merge (no rulesync hooks pass; `.codex/config.toml` untouched); receipts and `hooksCount` updated |
| `apps/cli/src/commands/hook.ts:113-124` | `hook emit --target codex|antigravity-cli|antigravity-ide` uses the same emitters and target policy as install |
| `apps/cli/src/install-transaction.ts:508-534` | Install planning/transaction covers the Codex/Antigravity hook file paths |
| `apps/cli/src/update-plan.ts:783-892,1543-1556` | `update` planning seeds and plans the Codex config/hook files and Antigravity hook file through the same emitters (byte-identical when unchanged); hook class detection via `targetEmitsHooks`; preserved shared-config records keep their baseline hash |
| `packages/core/src/targets.ts` | Deleted `TARGET_TO_RULESYNC_HOOKS` |
| `packages/core/src/rulesync.ts` | Deleted `rulesyncHooksRelPaths`; rulesync no longer plans hooks paths |
| `apps/cli/tests/commands/install-hooks.test.ts` | AC1 (Codex ownership + reinstall + dropped hook, Antigravity cc/sp/kk/cc global), AC2 (unreadable hook file for codex/antigravity/hermes left byte-identical and install fails with target+path), AC4 (no rulesync hooks call, no `.codex/config.toml`, `hook emit` parity), AC5 (SessionEnd + `cc/anti-hallucination` reported skipped; Stop flat handler list), AC6 (trust notice first run only, no trust state) |
| `apps/cli/tests/hook-host.test.ts` | Antigravity host detection, payload normalization for shell/file tools, deny/ask/continue output and `preToolUseByExitCode` path |
| `apps/cli/tests/commands/hook-run.test.ts` | AC3 fixture: written agy matcher selects recorded shell/file payloads, guard sees canonical name+input, exit 0 `{"decision":"deny",…}`, ask stays ask, Stop block → continue |
| `apps/cli/tests/hooks.test.ts`, `apps/cli/tests/commands/update.test.ts`, `packages/core/tests/rulesync.test.ts`, `packages/core/tests/targets.test.ts` | Policy, rulesync-plan and update expectations updated for the hook ownership change |
| `docs/04_DESIGN.md:559-607`, `docs/03_ARCHITECTURE.md:232-278`, `docs/05_FEATURES.md:381`, `docs/help/cmd_install.md` | Documents the `antigravity` host, the Codex/Antigravity ownership merge, the deleted maps and the G7 progress |

Checks run (inside the execution tree):
- `bun run lint` → biome clean (2 pre-existing warnings in other files), both workspace typechecks exit 0.
- `bun test apps/cli/tests/hook-host.test.ts apps/cli/tests/hooks.test.ts apps/cli/tests/commands/install-hooks.test.ts apps/cli/tests/commands/hook-run.test.ts` → 126 pass, 0 fail.
- `bun test apps/cli/tests/commands/update.test.ts apps/cli/tests/update-plan.test.ts` → 82 pass, 0 fail.
- `bun run test` (full suite) → 3186 pass, 2 fail; both failures pass alone and are load-sensitive (`opencode-hook-live` spawn timeout under parallel load, `recoverMcpTransactions` timing).

Unverified: the live `agy` 1.6.5 hook run (AC3) — `agy` 1.6.5 is installed but requires interactive OAuth credentials; the attempt is logged in `.spur/run/0192-agy-live.log`. The tool table and payload shapes come from the documented shapes in the task Design and the rulesync 8.29.0 vendor reference.

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/commands/update.test.ts tests/hook-host.test.ts tests/hooks.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS) |
| R2 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/commands/update.test.ts tests/hook-host.test.ts tests/hooks.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS) |
| R3 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/commands/update.test.ts tests/hook-host.test.ts tests/hooks.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS) |
| R4 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/commands/update.test.ts tests/hook-host.test.ts tests/hooks.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/install.test.ts tests/mcp/ownership.test.ts tests/mcp/probe.test.ts tests/mcp/receipt.test.ts tests/mcp/recovery.test.ts tests/mcp/targets.test.ts tests/mcp/writers.test.ts tests/operations/dsh-mcp-patch.test.ts tests/operations/install-manifest.test.ts tests/rulesync.test.ts tests/targets.test.ts (PASS) |
| R5 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/commands/update.test.ts tests/hook-host.test.ts tests/hooks.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS) |
| R6 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/commands/update.test.ts tests/hook-host.test.ts tests/hooks.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS) |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/commands/update.test.ts tests/hook-host.test.ts tests/hooks.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS) |
| AC2 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/commands/update.test.ts tests/hook-host.test.ts tests/hooks.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS) |
| AC3 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/commands/update.test.ts tests/hook-host.test.ts tests/hooks.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS) |
| AC4 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/commands/update.test.ts tests/hook-host.test.ts tests/hooks.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/mcp/definition.test.ts tests/mcp/install.test.ts tests/mcp/ownership.test.ts tests/mcp/probe.test.ts tests/mcp/receipt.test.ts tests/mcp/recovery.test.ts tests/mcp/targets.test.ts tests/mcp/writers.test.ts tests/operations/dsh-mcp-patch.test.ts tests/operations/install-manifest.test.ts tests/rulesync.test.ts tests/targets.test.ts (PASS) |
| AC5 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/commands/update.test.ts tests/hook-host.test.ts tests/hooks.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS) |
| AC6 | MET | command | cd apps/cli && bun test --coverage --coverage-reporter=text tests/cli-smoke.test.ts tests/cli.test.ts tests/commands/hook-emit.test.ts tests/commands/hook-run.test.ts tests/commands/hook.test.ts tests/commands/install-delivery-e2e.test.ts tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/mcp-project-scope.test.ts tests/commands/mcp-recovery.test.ts tests/commands/mcp-verify.test.ts tests/commands/mcp.test.ts tests/commands/update.test.ts tests/hook-host.test.ts tests/hooks.test.ts tests/install-transaction.test.ts tests/opencode-hook-live.test.ts tests/opencode-hooks.test.ts tests/update-plan.test.ts (PASS) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

## Review — 0192 Merge Codex and Antigravity hooks by owner

| Req | Status | Evidence |
| --- | --- | --- |
| R1 | MET | Installing writes only the plugin's own entries in `.codex/hooks.json` (owner: `superskill hook run <plugin> …`) and the Antigravity named group `superskill-<plugin>`; user/other-plugin entries and unknown top-level keys are kept, reinstall is byte-identical, and a dropped hook is removed (`install-hooks.test.ts` AC1 for codex project + antigravity global cc/sp/kk/cc). `gate:test:apps/cli` |
| R2 | MET | An unreadable/unexpected hook file is left byte-identical and install throws naming the target and path for codex, antigravity and hermes (`install-hooks.test.ts` AC2). `gate:test:apps/cli` |
| R3 | MET (live agy run unverified) | Antigravity matchers expand through `ANTIGRAVITY_TOOL_TABLE` (`hooks.ts`), agy payloads normalize to canonical tool name/input (`hook-host.ts`), deny/ask return exit-0 JSON (Claude-native PreToolUse JSON included) and unmatched matcher alternatives are reported skipped; fixture test `hook-run.test.ts` AC3 covers the shell/file payloads against the written matcher. A live `agy` 1.6.5 run could not be done (interactive OAuth; attempt logged at `.spur/run/0192-agy-live.log`) and is recorded unverified. `gate:test:apps/cli` |
| R4 | MET | Install, planning, receipts, dry-run, `update` and `hook emit` all use the native emitters; no rulesync `hooks` call, `.codex/config.toml` untouched, `TARGET_TO_RULESYNC_HOOKS` and `rulesyncHooksRelPaths` deleted (`install-hooks.test.ts` AC4, `update-plan.test.ts`, `rulesync.test.ts`). `gate:test:apps/cli`, `gate:test:packages/core` |
| R5 | MET | `HOOK_TARGET_POLICY` drops Antigravity; a blocking Stop emits `{"decision":"continue","reason"}`; SessionEnd and `cc/anti-hallucination` are reported skipped and Stop lands as a flat handler list (`hooks.test.ts`, `install-hooks.test.ts` AC5, `hook-host.test.ts`, `hook-run.test.ts`). `gate:test:apps/cli` |
| R6 | MET | The Codex trust notice prints only when hooks are added or changed (second identical run prints none) and no trust state is written; `.codex/config.toml` is never created (`install-hooks.test.ts` AC6). `gate:test:apps/cli` |

| AC | Status | Evidence Type | Evidence |
| --- | --- | --- | --- |
| AC1 | MET | command | `gate:test:apps/cli` |
| AC2 | MET | command | `gate:test:apps/cli` |
| AC3 | MET | command | `gate:test:apps/cli` |
| AC4 | MET | command | `gate:test:apps/cli`, `gate:test:packages/core` |
| AC5 | MET | command | `gate:test:apps/cli` |
| AC6 | MET | command | `gate:test:apps/cli` |

**Findings**

- P3 — `.spur/run/0192-agy-live.log`: AC3 live `agy` 1.6.5 run is unverified (OAuth credentials unavailable); tool names/args rest on the documented shapes and the rulesync 8.29.0 vendor table. Recommendation: run one live agy install + PreToolUse check when a logged-in agy is available.
- P3 — `apps/cli/src/update-plan.ts:831-846`: `.codex/config.toml` is still recorded from the seeded live file for codex updates so its baseline hash and drift reporting survive (hooks no longer write it). Recommendation: revisit when the MCP writer gets its own update-plan projection.
- P3 — `apps/cli/tests/commands/update.test.ts`: the 0175 shared-config conflict expectation for `.codex/config.toml` on MCP change was replaced with the post-R4 behaviour (stale + ownership merge preserving operator keys). Recommendation: keep in sync with the MCP writer's planning if it is added later.

Verdict: PASS

### References

- Feature: [G7](../features/G7_own-target-output-and-retire-rulesync.md)
- Decision: [ADR-048](../00_ADR.md)
- `apps/cli/src/hooks.ts` — `reconcileOwnedHookEvents`, `mergeCanonicalHooks`, `HOOK_TARGET_POLICY`
- `apps/cli/src/hook-host.ts` — `normalizeHookPayload`
- `.spur/context/buglog.md`, 2026-12-22 OPEN entry

### History

- 2026-12-30T05:55:52.073Z todo → wip (system)
- 2026-12-30T05:58:07.963Z wip → testing (system)
- 2026-12-30T05:58:09.424Z testing → done (system)

