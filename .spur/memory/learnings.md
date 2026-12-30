I have everything I need. Now I'll extract the learnings into clean markdown.

## 0112 — Live-confirm Codex agent discovery and model-key honoring (2026-08-09 / 2026-08-10)

### Conventions discovered

- **Codex subagents discovery contract (official OpenAI, verified 2026-08-09):** custom agents are standalone TOML files under `~/.codex/agents/` (personal) or `.codex/agents/` (project). No per-agent `[agents.<name>] config_file` registration is part of the contract — the `[agents]` table owns only global defaults and concurrency.
- **Codex model precedence contract:** file-level `model` and `model_reasoning_effort` in the agent TOML take precedence. `model_reasoning_effort` valid values are `low` / `medium` / `high` plus model-dependent higher levels `xhigh` / `max` / `ultra`.
- **Codex agent TOML ships five keys:** `name`, `description`, `model`, `model_reasoning_effort`, `developer_instructions`.
- **Evidence-reconciliation scope:** when a shipped adapter is already correct and the only defect is stale "unverified" wording, the task is a six-surface doc/comment reconciliation (ADR, two source TSDoc blocks, install comment, prior task Q&A, compatibility reference, feature scenario) — zero executable code change.
- **Feature scenario identity:** editing only the F3 scenario *body* via `spur feature update` while preserving the title exactly keeps task→feature traceability stable.

### Errors hit and resolved

- **R6 hygiene miss (P3):** scratch `CODEX_HOME` dir + `auth.json` symlink were correctly removed, but three stray scratch files (`/tmp/codex-smoke-events.jsonl`, `/tmp/codex-smoke-path.txt`, `/tmp/codex-smoke.err`) were left in OS temp. Left R6 PARTIAL at review. Resolved in the verify fix pass (`--fix all` removed the three files → R6 MET). Lesson: smoke probes that redirect stderr/path dumps to `/tmp` must enumerate *all* scratch artifacts for cleanup, not just the ones the probe intentionally created.

### Patterns that worked

- **Isolated scratch-`CODEX_HOME` smoke for a live compatibility signal:** `mktemp -d` for `CODEX_HOME`, symlink *only* the existing real `auth.json` (no copy, no real-home mutation), drop one `agents/zz_probe_agent.toml`, run `codex exec --json --sandbox read-only --ephemeral --skip-git-repo-check` that explicitly selects the agent type, expect `PONG`. A successful spawn = installed-client discovery compatibility. Reusable for any future codex-cli version-drift check.
- **Treating `list_agents` as a thread enumerator, not a registry probe:** it returns active/completed threads, not the configured agent-type registry — do not use it to validate agent discovery. The spawn itself is the probe.
- **Decoupling "discovery works" from "model is honored":** discovery is confirmed by a PONG spawn; model-key honoring is confirmed only by the official precedence contract — never inferred from agent output, latency, token use, response quality, or a no-model control agent. Keeps the two verdicts independently falsifiable.
- **Comment-only diffs verify with focused tests:** 37/37 adapter + 63/63 install tests pass; full gates (`lint`, `build`, `spur-check` → 2008 pass + 3/3 post-check rules) deferred to the pipeline test hop per bug-742.

### Gotchas

- **Feature shippable gate reports FAIL while a covering task sits at `testing`:** the F3 scenario shows "linked but unverified" because the feature checker only honors verdicts from `done` tasks. The `testing → done` transition is what clears the scenario; a verify PASS written at `testing` is correct and sufficient, not a defect.
- **`## Review` section ownership:** verify mode must not write `## Review`; it's owned by `/sp-dev-review`, and the `record` step backfills it only when bare. Historical P3 findings stay accurate as-of-review-time even if the verify fix pass resolves them — the Testing section documents the resolution.
- **`spur task update --section` for prior-task resolution:** appending a dated `RESOLUTION (2026-08-09, task 0112)` into 0111's Q&A is the correct way to settle an earlier task's stale premise without erasing its historical probe record.

# Wrap-up learnings — 2026-08-13 (feature A batch)

## 0115 (magent completeness disclosure-aware)

- Scoring surfaces must be exercised with real filesystem fixtures, not mocked `existsSync`: the live-link tests (temp dir, no mock) caught nothing the mock would miss — but they also certify the actual `fs` seam. Keep real-fixture tests for fs-touching heuristics.
- Biome `noAssignInExpressions` rejects the `while ((m = re.exec(body)) !== null)` idiom — `body.matchAll(re)` is the drop-in replacement and reads cleaner. Add to the mental lint checklist; implement agents will keep producing the exec-loop form.
- A change to `evaluate()` signature (optional param) is byte-identical for absent callers only if the default path never touches the new seam (`basePath === undefined → return false` before any fs call). Test that equivalence explicitly (`toEqual` vs explicit-undefined).

## 0116 (contradiction failure mode)

- Append-only enum growth with a frozen order: append last, derive types from the const, and let rejection messages self-enumerate via `join(', ')` — zero hand-maintained string lists. This survived review with no P1–P3.
- Doc-surface parity sweeps (grep the whole repo for the old enumeration) are cheap and catch stale counts in command files that tests never read. Do the sweep in the same change, not as a follow-up.

## 0117 (magent template minimization investigation)

- A scorer that measures "conciseness" as byte length will penalize any template with teaching prose that no dimension scores. Before blaming the template, attribute the body: measure how much of it is unscored padding. 70.1% here was enablement prose — a linkable restructure, not deletion.
- Counterfactual matrices (0/3/5 platforms) beat single-point measurements when a dimension is a `min(n/N, 1)` clamp — they expose both the penalty magnitude and its legitimacy.
- Investigation tickets that graduate implementation should write the follow-up ticket (0119) fully populated (Background/Requirements/AC/Design) in the same change — the decision is fresh, the context is loaded.

## 0118 (spur constitution template assessment)

- Line-number citations in docs rot fast (two P4 citation errors in one task, both caught by verify's live re-read). Verify's `--fix all` correcting them in the same pass is the right loop — cite section headings, and when you cite lines, re-verify them at verify time.

## Batch (process)

- The inline pipeline driver's native-subagent dispatch worked cleanly for all 16 agent.run stages; the one format-gate failure (0115) was fixed at root cause and re-ran green. The `test -s` gate on wrap capture files is the right success signal for agent-produced artifacts.
- Feature-sync bounded wrapper suppressed redundant blocked syncs mid-batch (expected — feature stays backlog until the batch-once feature-transition).

# Wrap-up learnings — 2026-08-13 (0120 harness discoverability)

## 0120 (harness discoverability bottlenecks — meta analysis task)

### Conventions discovered

- **Cross-repo routing: the task lives where the analysis ran.** Findings that land in another repo get routed as a new task there (`0534` in spur-new), and the source task's Solution records the correction of any finding that was wrong as originally written. Same-change write-up prevents re-deriving the routing decision.
- **Fix the CLI at the point of failure, not the agent guidance.** Agents with `sp:spur-cli` available still probed `--help` 11 times; "a guidance fix that competes with a one-line shell probe loses." The probe is cheaper than opening a reference — the surface must answer at the failure site.
- **When 7 independent agents route around a surface, the surface is missing an affordance, not the agents' discipline.** Don't frame it as a discipline fix.
- **Investigate before fixing:** fix the analyzer defect first (R4 before R1-R3) so the before/after comparison of the fix run is trustworthy.
- **Severity ledger** S0 >2h / S1 30m–2h / S2 <30m; anti-patterns seen in ≥2 independent sessions are codification candidates, single-session ones are not.

### Errors hit and resolved

- **Stale OMP field map corrupts forensic conclusions silently:** `references/session-formats.md` documented `input.command`; the live OMP toolCall block keys are `['arguments','id','intent','name','partialArgs','streamIndex','type']` — shell command lives at **`arguments.command`**. Following the stale map returned `test=0, spur=0`, a silently wrong "no test-loop waste" verdict. A forensic tool that fails open is worse than one that fails loudly — the fix added a self-check note that zero tool-command count means the field map is wrong, not that sessions were idle.
- **Miscalibrated heuristic flags correct behavior:** `section-write` firing at >2× task count would flag 38 writes for 5 tasks (7.6/task), but `feature-impl` tasks legitimately carry ~9 canonical sections — one write per section is correct. Threshold must be expressed per section *slot*, not per task.
- **R1 and R2 were wrong as originally written — verify findings at the fix site.** `showSuggestionAfterError` was already enabled (`spur task shwo` → `Did you mean show?`); the real fix is a `get`→`show` alias. The section list is already computed by `spur task sections <wbs> list`; the fix is a cross-reference, not a hoist.
- **R3's actual gap was narrower than the finding assumed:** `evaluate` already ran a deterministic heuristic mode by default; what it could not do was pass a `basePath`, so CLI scoring never resolved links — precisely why seven sessions hand-rolled `/tmp/*.ts` scripts. Fix was a threaded option, not a new command.
- **Plugin-doc guard enforces CLI/doc parity:** `plugins/cc/tests/structure.test.ts:222` ("keeps lifecycle wrapper argument hints aligned with Commander") fails until `magent-evaluate.md`'s `argument-hint` + Arguments row include the new flag. A CLI flag change ⇒ the cc command doc must change in the same commit.

### Patterns that worked

- **Default options to what the file means:** `basePath ?? dirname(resolvedPath)` — relative links in a doc resolve against the doc's own directory; override only when content is authored to live elsewhere (e.g. scaffold template scored as if at a project root).
- **Monotonicity makes defaulting-on safe:** link credit is additive-only (`scoreCompleteness` short-circuits on a heading match, only *adds* on a link match), so no stored score can regress when `basePath` defaults on. Applying the same default in `emitEnvelope`'s baseline keeps Scorer deltas comparable.
- **Real-fs fixtures for fs-touching heuristics:** `mkdtempSync` + `writeFileSync` fixture with every governance area inline except the one under test — "the delta isolates the link" (6/6 vs 5/6 completeness notes) — certifies the actual fs seam without mocks.
- **Batch-write-then-single-check protocol held:** 13 `spur task check` for 5 tasks (2.6/task) stayed under the 3-per-task guard — the protocol that prevented loop waste.
- **Discovery waste, not loop waste, is the expensive failure class:** 0 compactions and 1 repeated-command candidate across 876 tool calls — the ~60–95 min waste was probing (`--help` ×11, invalid `task get` ×6, guessed sections ×4) and hand-rolling scoring scripts (20 `/tmp/**` runs across 7 sessions, ~35–70 min).

### Gotchas

- **`spur task get` does not exist** — the verb is `show`; agents then build defensive fallback chains (`task show X --json || task get X --json || task list --json | jq ...`). Unknown-verb errors cost the failed call plus the fallback authoring.
- **Section names are only discoverable after a failed write:** the `does not contain section` rejection lists valid sections, but reading them costs a failure first.
- **Per-incident waste multipliers are estimates, not instrumented** — the ~60–95 min total is order-of-magnitude; counts and wall-clock are measured, multipliers are the skill's standard estimates.
- **`...(opts.basePath ? { basePath } : {})` silently drops an explicit empty `--base-path ""`** — the dirname fallback is right (empty dir is meaningless), but the guard is implicit; P4-flagged for a comment.
- **`basePath` default is computed in two places** (heuristic path and `emitEnvelope` baseline) — parity documented at `:222-226` but not enforced; a future change to one default silently diverges the envelope baseline from the default report.
- **basePath tests assert only the completeness note, not the area identity** the link matched — a wrong-area keyword match would still yield `6/6`. Advisory P4, but a caution for delta-isolation tests.

# Wrap-up learnings — 2026-09-01 (feature B: 0123 + 0124)

## 0123 (install provenance manifest)

### Conventions discovered

- **Two snapshots, not one.** Installed bytes are target-transformed; upstream comparison must hash the resolved plugin source tree. Using installed hashes for staleness creates false positives.
- **Plugin-keyed per-target path.** `<scopeRoot>/.superskill/manifests/<target>/<plugin>/.superskill-manifest.json`. Identity is the safe path segment, never a field inside untrusted JSON.
- **Native dests can live under `$HOME` while project `scopeRoot` is cwd.** Snapshot paths must stay in-scope; filter out-of-scope receipts instead of throwing after a successful dispatch.

### Errors hit and resolved

- Empty dest inventory was treated as success (`continue`). R5 requires fail-loud: throw per target when dispatch completed and no in-scope files resolved.
- Native claude/omp/grok dest walks were missing; tests that mocked empty dests went green. Seed dest files in native mocks; invert the empty-dest test to expect throw.
- `skills: [] as string[]` in rulesync stubs fails CLI typecheck against `RulesyncSkill[]`. Annotate the helper as `GenerateResult`.
- `spur task update --section` on an `AM` (index=skeleton, worktree=refined) task file can rewrite from the staged skeleton and drop Design/Plan/Solution. After every section write, `spur task show` and confirm other sections survived.

### Gotchas

- Focused `bun test <files>` exits 1 from bunfig 90/90 on unloaded files even when 0 tests fail. Judge the pass/fail counts, not the process exit.
- Dry-run must write no manifest. Manifest write is after successful dispatch, before the success line.

## 0124 (update verb)

### Conventions discovered

- **`listResolvablePlugins(undefined)` is CWD, not the packaged marketplace.** Bundled names must go through `resolveInstalledPackageRoot()` + that package's `.claude-plugin/marketplace.json`, same as install self-location.
- **Discovery must be scoped to selected `--targets`.** Walking every target dir then reading only selected ones reports false "reinstall to adopt" for a plugin manifested on another target.
- **0123 configured-path locators are plugin roots**, not marketplace.json. `resolvePlugin` throws; snapshot the directory and re-install via `pluginPath`.
- **Merge rank stale > unavailable**, but **exit code from unmerged rows**, so a mixed-channel plugin still re-installs and still yields exit 2 when a sibling lookup failed.

### Patterns that worked

- Core comparison stays pure; CLI owns I/O, stdout, exit, and `executeInstall`. Tests inject `executeInstall`, `npmLatest`, and `listBundledPlugins`.
- `--check` is strictly read-only. Bundled stale prints `npm i -g @gobing-ai/superskill@latest` once and never copy-patches the running CLI.
- Review P2s fixed in-host before verify (same as 0123), then `--fix all` added the missing discovery/arg-assertion tests.

### Gotchas

- Version-only stale with identical files used to render `(0 file(s) changed: )`. Omit the empty path list.
- `isTarget` must use `TARGETS.includes`, not a hand-copied union.
- Shippable FAIL while the last covering task is still `wip` is expected; per-task Verdict stays independent.
**Doc-evolve wrapup (0125) — audit clean, no repairs applied.**

Detection run against the task's changeset (`magents/team-stark-children/*` + `plugins/cc/rules/01|02`, docs-only, uncommitted):

- **00_ADR.md** — no drift. `magents/` bundling/published-content entries (lines 516–518, 565) still true; the task's decisions are product content, recorded in feature C, no T1. Frontmatter `updated_at: 2026-08-31` plausible.
- **03_ARCHITECTURE.md** — no drift. No claims on magent package layout, rule-module count, or overrides mechanics; `select-magent.ts` one-liner matches unchanged code.
- **04_DESIGN.md** — no T3 fired (no command/flag/config/schema/DTO change). No `spur status` / `spur init` dead-verb propagation (grep: zero hits across all four targets); the drift class was confined to the magent package and fixed there.
- **docs/design/*** — no repair per §4.2: phase docs are dated working records, not in the authority chain; nothing authoritative depends on them, and editing them would falsify history. 04's links to them are correctly labeled as phase design docs.
- **Flagged, not repaired (out of enumerated scope):** feature C shipped with no `docs/05_FEATURES.md` row — a T4 miss (feature B has a row at line 39, C has none). Recommend adding the row in the same commit that lands this changeset.

No task/feature corpus written. Learnings artifact at `.spur/run/wrapup-learnings.md`:

# Wrap-up learnings

## 2026-09-02

### 0125 — Refresh the team-stark-children magent package to SOTA

#### Conventions

- Verify every `spur <noun> <verb>` / `superskill <noun> <verb>` string in agent-facing docs by mechanical extraction against the binary's own `--help` (`rg -o` sweep, then resolve each noun/verb), never by eye. The extraction sweep is what caught the dead `spur status` / `spur init`; the real verbs are `spur self status` / `spur self init` (spur 0.3.71+).
- Plugin rules reach only claude + antigravity (`plugins/cc/rules/` installs to `.claude/rules/` and `.agents/rules/`, select-magent.ts). A doctrine meant for all nine targets must live in the root AGENTS.md and be mirrored into each `overrides/<target>/AGENTS.md` — overrides replace the root layer, never append.
- Derive a compression budget from the rubric weights before writing, not by taste: at safety 4/7 the aggregate-0.90 ceiling was 9,905 chars, so the target was 9,500 with 405 chars of margin. A round "≤10,000" target would have failed the gate at 0.8982.
- Rules that agents must keep under pressure carry their failure mode, not just the order ("shell-shaped tools last — unbounded output floods context and shadows the purpose-built tool"). A bare ranking is forgotten; a ranking with its reason can be re-derived.

#### Patterns

- Order of operations for a doc-refresh task: drift repair first (mechanical, stops the rewrite from carrying stale verbs forward), then compression (frees budget), then new doctrine (spends it), then the quality gate. Authoring doctrine first pushes the file further from target and forces a second pass.
- Relocate displaced depth into the existing rule modules along their themes instead of adding a new module — a fifth `plugins/cc/rules/*.md` makes `CLAUDE.md`'s inline module list stale and triggers a second sync obligation.
- The scorer is the instrument, not the subject: never tune `packages/core/src/quality/*` or the rubric to flatter the artifact being scored; that voids the gate that proves the work.
- Every acceptance-criteria row carried executable evidence (command + observed result), not prose claims — this is what made the pipeline verify PASS without re-investigation.

#### Gotchas / errors fixed

- `scoreSafety`'s keywordDensity matches whole words bounded by whitespace or `.,;:!?`: `[CRITICAL]`, `safety`, `never`, `block` scored; `security` was boundary-blocked (followed by `/` or `-`) and contributed nothing. Rewriting markers during compression silently moves the score — assert the four boundary-sensitive matches survive the rewrite.
- The CLI's "N safety markers found" note is naive substring counting and disagrees with the real whole-word scorer. Trust the regex in `heuristics.ts`, not the note.
- The CLI reports the rubric-weighted aggregate, not `computeAggregate`'s equal weighting (`apps/cli/src/operations/evaluate.ts:208` overwrites it) — reproduce the weighted sum when computing a budget by hand.
- opencode, hermes, grok, and omp receive no plugin rules at install time, so the CRITICAL safety table and verification gate cannot be relocated out of the root file — compress them in place.
- The "~32 KiB Codex cap" is asserted in a comment in the codex override, not enforced by any code — treat it as a documented budget checked with `wc -c`, not as a gate.
- Doc-side audit after the task: the dead-verb class did not propagate into the numbered docs (`docs/00`, `03`, `04`, `docs/design/*` carry no `spur status` / `spur init`), and a docs-only changeset fires no T3 sync trigger. Open follow-up: feature C shipped without a `docs/05_FEATURES.md` row (T4) — flagged, not repaired, as 05 was outside the wrapup's enumerated repair scope.
Doc-evolve wrapup complete. Repairs applied, artifact written.

## What was done

**Drift audit (deterministic detection + judgment) for batch tasks 0128 (grok-bot install target) + 0130 (post-install action mechanism):**

| Doc | Finding | Repair |
|---|---|---|
| `docs/00_ADR.md` | ADR-036/037 read "Accepted (design)" but are shipped (tasks done; 03/04 say implemented) — §6.1 r5 | Flipped both to `Accepted`; bumped version 1.12.0→1.13.0, `updated_at`→2026-09-10 |
| `docs/03_ARCHITECTURE.md` | Module tree missing `post-install.ts` (operations/) and `doctor.ts`+`install-post-actions.ts` (commands/) — §6.4 r4 | Added all three tree rows; version 2.13.0→2.14.0 |
| `docs/04_DESIGN.md` | `doctor` root command only in prose, not the command surface — §7 audit gap | Added table row transcribed from `registerDoctor` (`--targets grok-bot` required, `--json`, exit 0/1/2); version 2.10.0→2.11.0 |
| `docs/design/skill-update-notification.md` | Manifest schema predates the `grokBot.materialize` field (ADR-035 amendment) | Added §4.2-sanctioned `## Correction (2026-09-10)` block, no rewrite |

**Not edited (verified clean):** phase design docs (phase1-5) — their "doctor deferred in Phase 1" statements are historical scope records, not current-state claims. No task/feature corpus writes (tool-owned per §3). Flagged pre-existing same-class drift: ADR-035 is shipped but still reads "Accepted (design)" — out of batch scope.

**Verification:** re-ran the audit checks (statuses, tree rows, command row, correction section all landed); diff is intentional and additive over the tasks' own same-commit edits.

Artifact written to `.spur/run/38cf6018-2f29-4d34-b51b-4daa1eeddcd2-wrapup-learnings.md`.

---

# Wrapup Learnings — tasks 0128, 0130 (Grok Bot install target + post-install action mechanism)

Batch: feature D — opt-in grok-bot install target and safe slash-registration handoffs.
Doc-evolve wrapup run 2026-09-10. Grouped by date, then task WBS. Raw notes, not prose.

---

## 2026-09-08 — task 0128 (Add explicit opt-in Grok Bot VPS install target with durable workflow skills)

### Conventions
- **Install-only targets are a separate taxonomy from execution targets.** `grok-bot` lives in
  `INSTALL_TARGETS = [...TARGETS, 'grok-bot']`, never in `TARGETS`. It expands no executor
  mapping, joins no rulesync/native/magent/rule/script path. Widening `parseTargets` demands
  auditing every legacy transform/emitter so the new target cannot leak in. (targets.ts:26)
- **Explicit opt-in beats ambient detection.** Sand directories or `SAND_DATA` existing on a
  laptop must never enable Bot install. Omitted/empty configured targets and bare `--targets all`
  expand to the nine existing targets regardless of detection; only an explicit `--targets
  grok-bot` (or direct programmatic selection) opts in.
- **Marker-gated ownership, never prefix-based prune.** Sand `workflows/` is a shared host tree
  where a name prefix proves nothing. `.superskill-origin.json` (schemaVersion 1, per-workflow
  hashes) is the ownership/drift basis; unmarked/foreign/malformed markers fail replacement
  instead of overwriting. The existing flattened prune path is never entered for Bot.
- **Resolve the destination once per invocation, never at module-import time.** Resolution order:
  nonempty `SAND_DATA` → existing `<home>/sand-data` → qualifying `<home>/agent-data`; no
  fallback creation, no relative/URL/SSH/blank/dangling-link acceptance; share the result with
  install/update/doctor.
- **Bot is host-global only.** `--no-global` + explicit Bot fails preflight; a mixed-target
  preflight failure must occur before any target output write.

### Errors fixed (verify-pass `--fix all`, run inline-0128-20260908-155657-44026)
- **Docstring-claimed rollback was not implemented.** `emitGrokBotInstall` claimed rollback but
  performed plain writes. Repair: all workflow/canonical writes and prunes run inside
  `FilesystemTransaction`, receipt write in the rollback scope via a `finalize` callback.
  Regression: emission/receipt failure restores prior Bot output and reports rollback errors.
- **Drift-conflict gate was missing.** `planGrokBotInstall` replaced/pruned owned workflows
  without checking marker hashes — locally edited managed files were silently overwritten.
  Repair: `assertOwnedUndrifted` fails preflight on drifted owned content or unowned extras
  (bridge pointer stub is derived and carved out). 3 regression tests.
- **Update mode threading silently switched modes.** Bot marketplace reinstall ignored the
  receipt's `grokBot.materialize` — a silent full→bridge switch on update. Repair: thread the
  recorded mode into reinstall; a legacy Bot receipt without the field emits explicit reinstall
  guidance instead of guessing.
- **False pre-existing-red claim, root-caused.** Testing claimed `bun run test` exit 1 was
  pre-existing on clean HEAD. Re-run on clean db63531 in a worktree: 2239 pass / exit 0 — the
  claim was false. Root cause: new `doctor.ts` shipped at 78.57% line coverage, tripping bun
  1.3.14 per-file coverage thresholds. Fixed by covering human-output paths → 100/100, exit 0.

### Gotchas
- **Verify "pre-existing red" claims against a clean worktree before asserting them.** A false
  pre-existing claim hides a real regression (the new file's coverage) and lets a new file ship
  red. `bun run test` on clean HEAD is the baseline, not memory.
- **Corpus-check exit 1 is a standing baseline.** 168 errors / 710 warnings on the batch tree;
  clean db63531 worktree shows 197 errors / 718 warnings — strictly worse before the batch.
  Distinguish inherited findings from regressions; zero findings named task 0128 or feature D.
- **VPS host smoke is a separate deliverable.** Local fixture tests prove the filesystem
  contract; actual slash discovery/reload/invocation need an authorized Bot session. Never claim
  a local file listing proves GUI support. AC12's host half split to 0129 by operator decision.

---

## 2026-09-09 — task 0130 (Prepare safe Grok Bot slash registration handoffs within install)

### Conventions
- **Mechanism-first, consumer-second.** Build the reusable target post-install action contract
  (`PostInstallContext`/`PostInstallAction`/`PostInstallResult`/`TransactionalWrite`,
  `runPostInstallActions`, `createPostInstallRegistry` in post-install.ts) before the Grok Bot
  action. Future coding-agent customizations use the same extension path (ADR-037). OMP's
  `postInstallOmp` is the seam reference case, not an unrequested migration.
- **No public command or flag for what an internal hook can do.** A register command was
  rejected: it duplicates installed-catalog discovery and still requires the host agent. Handoff
  is generated inside `install` (apply path) within the existing `FilesystemTransaction`, before
  the receipt snapshot; dry-run previews without writes (guard writer throws).
- **Target-keyed registry, not subclass/factory discovery or shell hooks.** Per-invocation
  registry, duplicate-id reject per target, absent target = no-op. Second-target support = one
  action + one registration entry; the runner has zero target branches. Tested with a synthetic
  action on an existing non-Bot target through the same dispatcher.
- **Host boundary honesty: "prepared, never registered."** CLI preparation writes a stable
  `<sandRoot>/.superskill/grok-bot/register/<plugin>.json` handoff; it does not claim to have
  called `update_state` or solved unknown-id registration. `doctor` keeps filesystem fields and
  exit 0/1/2, adds `slashRegistry.status: 'unknown'` + guidance (verified host method, per-Bot
  enablement). Healthy files are never proof of registration/visibility.
- **Preserve, don't rehash, host-modified content.** A preserving round-trip regression asserts
  writing record bytes back keeps `markerHashesCurrent` true; changed full recipes/resources
  must surface as a conflict, never silently rehashed/overwritten/deleted-recreated.

### Errors fixed / patterns
- **Deterministic byte-stable handoff.** Realpath-normalized paths, 2-space JSON + trailing
  newline, no timestamps — reinstall produces byte-identical records. `botRealpath` uses
  realpathSync with resolve fallback so handoff bytes stay identical across symlinked roots.
- **Self-referential full-mode bodies rejected** (`GrokBotPreflightError`): a full record must
  not point its replacement body back at the workflow file it overwrites. Bridge bodies
  explicitly read/follow the distinct absolute canonical SKILL.md, pass arguments through,
  resolve resources beside it.
- **Actions run inside the target's transaction** via a `TransactionalWrite` handed to the
  factory; action/catalog/receipt failures restore prior artifacts, rollback failures reported.
  Success messages echo only post-commit.
- **Stale owned workflows are still inventoried for later prune** under no-prune reinstalls;
  prune computes the selected plugin's desired set, not all workflows; foreign/unmarked markers
  are reported by doctor, never adopted or deleted.

### Gotchas / residuals (recorded, not hidden)
- **P3 realpath guard gap:** the full-mode self-reference rejection matches only the
  realpath-normalized workflow path. On a symlinked Sand root (e.g. `/tmp`→`/private/tmp`), a
  body citing the unresolved-form absolute path passes R3 rejection. Carried as follow-up; the
  destructive path requires the host to ignore carried frontmatter/body.
- **`update` after `--plugin-path` install reports `upstream unavailable`** — task-0128-era
  upstream resolution for bare path locators; unchanged by 0130 (marketplace updates thread
  materialize + reinstall via `executeInstall`).
- **Host session was not authorized** (planning approval ≠ host authorization); R8's fallback
  applied — messages/caveat/doctor never claim registration. Local-vs-host evidence split must
  transcribe into `## Testing` at record (P3 residual).

---

## Cross-task doc-sync conventions (wrapup 2026-09-10)

- **A shipped ADR must read "Accepted", not "Accepted (design)".** §6.1 rule 5: readers must
  tell decided from shipped. ADR-036/037 said "Accepted (design)" while 03/04 and reality said
  implemented — repaired by flipping status (a state transition, like Superseded) + frontmatter
  bump. Pre-existing same-class drift: ADR-035 (update provenance manifest) is shipped but still
  reads "Accepted (design)" — flagged, out of batch scope.
- **Module trees drift silently on feature add.** Task 0130 added `post-install.ts`
  (operations/) and `doctor.ts` + `install-post-actions.ts` (commands/) without the wrapup pass
  catching the missing tree rows — §6.4 rule 4. The module list is a regenerate-from-code block,
  not a hand edit.
- **Every command belongs in the 04 command surface.** `doctor` was documented only in prose
  under the grok-bot section; the §7 audit item "04 covers every command" needs a table row.
  Transcribe flags from the registration (`--targets grok-bot` required, `--json`, exit 0/1/2).
- **Concluded design docs get dated correction sections, not rewrites** (§4.2).
  skill-update-notification.md predates the `grokBot.materialize` field (ADR-035 amendment
  2026-09-08); repaired with a `## Correction (2026-09-10)` block pointing to 04/ADR-035.
  Phase design docs (phase1-5) needed no edit — their "doctor deferred in Phase 1" statements are
  historical scope records, not current-state claims.
- **Do not write task/feature corpus in a doc-evolve wrapup.** Repairs stayed in 00/03/04 +
  docs/design/*; task files remain tool-owned (§3).
### Drift Audit & Documentation Repair Summary

Repaired drift across key architectural and design documentation following `docs/99_PROJECT_CONSTITUTION.md` §4–§7 for task `0131` (`Document and verify the native cc marketplace pilot`):

1. [docs/00_ADR.md](file:///Users/robin/xprojects/superskill/docs/00_ADR.md#L569-L573): Added dated amendment to ADR-034 codifying the end-to-end verified native Claude Code marketplace pilot against the published bundled marketplace manifest, confirming CLI cross-host conversion/placement, and documenting trigger-gated MCP gateway deferral. Bumped frontmatter to `v1.14.0`.
2. [docs/03_ARCHITECTURE.md](file:///Users/robin/xprojects/superskill/docs/03_ARCHITECTURE.md#L414-L429): Fixed CLI routing family count from 7 to 9 and added the `update` command row (ADR-035); added Invariant 12 codifying the cross-host placement vs native marketplace discovery boundary and MCP gateway deferral. Bumped frontmatter to `v2.15.0`.
3. [docs/04_DESIGN.md](file:///Users/robin/xprojects/superskill/docs/04_DESIGN.md#L15-L18): Added canonical landing and pilot links to the Phase 1 install surface reference. Bumped frontmatter to `v2.12.0`.
4. [docs/design/design-doc-phase1.md](file:///Users/robin/xprojects/superskill/docs/design/design-doc-phase1.md#L55-L65): Added amendment note to Section 1.3 documenting the target expansion to 9 execution targets (`grok`) and 10 install targets (`grok-bot`), the discovery vs placement invariant, and linked current flag surface.
5. [.spur/context/learnings.md](file:///Users/robin/xprojects/superskill/.spur/context/learnings.md#L15-L18): Recorded task 0131 key learning per constitution §8.
6. Artifact persisted to [wrapup-learnings.md](file:///Users/robin/xprojects/superskill/.spur/run/d732309e-6902-45a4-8251-5fec28ecef00-wrapup-learnings.md).

# Working Learnings

### 2026-09-10 — Task 0131: Document and verify the native cc marketplace pilot

#### Conventions
- **Canonical Landing Separation**: Unified the operator landing experience across `README.md` (designated universal landing entry point) and `docs/help/installation.md` (in-depth operational guide) to eliminate conflicting install instructions across docs.
- **Architectural Division of Labor**: Codified the invariant that marketplaces discover the installer, writers place skills, and host registration plus per-Bot enablement remain host responsibilities.
- **Three-Tier Lifecycle Discipline**: Structured multi-agent plugin adoption into three distinct tiers: (1) Filesystem Installation/Placement, (2) Host Registration, and (3) Per-Bot Enablement in settings.
- **Trigger-Gated Scope**: Deferred the proposed `@gobing-ai/superskill-mcp` gateway server until explicit preconditions (connector-only catalogs, remote/managed hub execution without CLI, or operator demand for in-chat calls) are met.

#### Errors Fixed
- **Stale Discovery Claims Reconciled**: Updated `docs/superskill_discovery_channel_SPEC.md` from draft status to Phase 1 Complete (verified pilot) and marked Phase 2 (Gateway MCP) deferred.
- **Omitted Target Documentation Restored**: Updated `docs/help/cmd_install.md` to document the opt-in `grok-bot` Sand workflow writer target in the supported targets table.
- **Documentation Drift Across Key Docs**: Corrected root command count and added missing `update` command in `docs/03_ARCHITECTURE.md`, added Invariant 12 for the discovery vs placement boundary, updated `docs/04_DESIGN.md` with canonical landing and pilot links, amended ADR-034 in `docs/00_ADR.md`, and added amendment notes to `docs/design/design-doc-phase1.md`.

#### Patterns
- **Empirical Evidence Capture**: Documented exact command lines, host environment and version (`Claude Code CLI 2.1.267`, `Darwin arm64`), dates, and observed stdout/component counts (23 skills, 5 agents, 1 hook) in a reproducible evidence matrix.
- **Idempotency & Reinstall Verification**: Validated update mechanisms using `superskill update cc --check` to verify upstream equivalence and documented controlled reinstall behavior when no upstream version bump was available.
- **Honest Boundary Reporting**: Explicitly documented environment limitations, unsupported host APIs, missing credentials, and unavailable GUI/VPS checks in the host/surface matrix rather than claiming unverified behavior.

#### Gotchas
- **Filesystem Placement != Chat Visibility**: Writing skills or workflows to disk (such as `<sandRoot>/workflows/<id>/SKILL.md` or registration handoffs) does not guarantee slash-menu visibility in chat GUIs (like Grok Bot); chat availability requires distinct host ingestion and user enablement. Files on disk must never be cited as proof of chat GUI visibility.
- **MCP Connector Misconception**: An MCP connector alone cannot install skill content without underlying filesystem placement writers or host-specific plugin installation support.
- 2026-09-14 — A `--worktree` batch in this repo needs the gitignored `vendors/` tree reachable inside the worktree (link it before the first task): without it, `spur-check`'s `skill-citations-resolve` post-check fails on `vendors/rulesync/src/types/hooks.ts` regardless of the task's diff, so the test gate reports an environment gap as a regression.
- 2026-09-14 — The proof-digest bracket hashes the task's `Background`/`Requirements`/`Acceptance Criteria`/`Design`/`Plan` sections, and `spur task record` flips R-item checkboxes inside `Requirements` — so a fresh recomputation after record never equals the recorded digest. A post-record corpus change must re-enter at `test-recheck` (capture-only) → review → verify; re-entering `verify` directly fails its `expect` compare and routes the run to `failed`.
- 2026-09-14 — `verify-answer-lint` keys AC rows by the linked feature's scenario title or the `AC-N` alias, never by prose-form task AC bullets: put task-level AC verdicts in the answer prose and one table row per feature scenario. An AC row marked `MET` on non-executable evidence (e.g. `manual-review`) is force-downgraded to `PARTIAL` and drags the aggregate verdict down, so an AC discharged by a command run must be typed `command` or `test`.
- 2026-09-14 — A task whose implementation already landed on the base ref before its status advanced cannot pass the pipeline's implement stage: `agent.run … requireDiff` fails the empty-implement gate on "zero non-corpus file changes", and the recovery hint points back at the same failing stage. Route it through verification instead (`/sp:dev-verify <wbs>` → `task record` → `done`) rather than re-running the full pipeline.
- 2026-09-14 — A live-install E2E is never environment-neutral: `omp` resolves its plugin registry outside `$HOME` and writes `<realHome>/.omp/plugins/installed_plugins.json` even under an isolated `HOME` (revert that entry after the run), and a `--no-global` install run with cwd inside the repo writes `.codex/`, `.hermes/` and `.superskill/manifests/` into the tree, dirtying it and failing its own lint gate — always run the install from a scratch project directory.

**Verification / confidence**

| Claim | Confidence | Evidence |
| --- | --- | --- |
| T3 does not fire (no command/flag/config/env/schema added by 0141) | **HIGH** | `git show 96251ef -- apps/cli/src/commands/install.ts` filtered for `.option(` / `.command(` / `process.env.` → zero matches, this session |
| `03:256` paragraph now matches the code (Stage-A-miss trigger, full prefix anchor, lexicographic tail, diagnose-never-adopt) | **HIGH** | Read `apps/cli/src/commands/install.ts:1299-1434` directly this session — `resolveOmpInstall`, `listOmpCacheTreeHits` (`sort()` + `.at(-1)`), `describeEmptyOmpResolution` |
| No ADR entry needed | **HIGH** | Read `docs/00_ADR.md:576-624`; ADR-035 + its 2026-09-13 (0140) exception are unchanged by this fix, including the both-empty failure clause |
| T5 does not fire | **HIGH** | `docs/02_ROADMAP.md:26` already `[x]` |
| Frontmatter contracts `00`–`05` match §4.1 | **HIGH** | `head -14` on each doc vs `docs/99_PROJECT_CONSTITUTION.md:78-87`, compared this session |
| `04_DESIGN` needs no edit | **MEDIUM** | Judgment call: the new diagnostic is output behavior, and §6.5 rule 3 counts behavioral notes as shapes — but 04 documents no install-provenance failure output today, so nothing there is contradicted. Verified by `rg -i 'provenance\|did not resolve\|receipt' docs/04_DESIGN.md` |
| omp 18.1.19 host behavior (no registry written; home resolved independently of `$HOME`) | **MEDIUM** | Not re-verified here — carried from task 0141's recorded E2E evidence (`docs/tasks/0141_*.md` §Testing, AC5) |
| Gate state (`lint`/`test`/`build`/`spur-check` green) | **MEDIUM** | Task 0141 AC4 receipt, not re-run this session; my change is docs-only (`git diff --stat` → 1 file, 3 insertions) |

# Working learnings — wrapup batch

## 2026-09-14

### 0141 — Fix omp provenance receipts (omp 18.1.19 writes no `installed_plugins.json`)

**Errors fixed**

- `Install provenance inventory did not resolve any installed files for plugin '<p>' target 'omp'` on a project-scope native install. Root cause was not the 0140 scope-path seam but a receipt-collection assumption: `resolveOmpInstallPath` treated `installed_plugins.json` as the only receipt source. That matched omp 16.4.2; omp 18.1.19 materializes the payload under `<root>/.omp/plugins/cache/plugins/<plugin>___<marketplace>___<version>` and writes no registry, so the pipeline got zero receipts and the frozen both-empty clause threw.
- An empty resolution reported only the empty inventory, never the condition that produced it. Fixed by emitting one unconditional diagnostic line naming every consulted root before the frozen throw.

**Patterns**

- **Two-stage probe, old source primary.** Stage A (registry, byte-for-byte prior behaviour) wins whenever any root carries the `plugin@marketplace` key; Stage B (on-disk cache tree) runs only when Stage A misses in *every* root. Behaviour is preserved wherever it already worked, and the fallback is reachable only in the failing shape.
- **Return a probe, not a path.** The internal resolver returns `{ installPath?, source, consulted: [{ root, registry, tree }] }` and the exported function is a thin `.installPath` wrapper. Per-root findings are what make the empty case self-explaining; a bare `string | undefined` cannot explain itself.
- **Diagnose, never adopt.** When `os.homedir()` diverges from the resolved `HOME_DIR`, the real home is probed and named in output, but its receipts are never folded into the manifest — adopting them would land files outside both roots and break 0140's snapshot contract.
- **Additive output before a frozen throw.** Error strings pinned by test regexes are a contract; new information goes in a preceding line, never in the message.

**Gotchas**

- Bun's `os.homedir()` ignores mid-process `process.env.HOME` mutation (it returns the startup value). Simulate a divergent real home with `spyOn(os, 'homedir')`, not by setting `HOME` in the test.
- omp resolves its own home independently of `$HOME`: under an isolated `HOME`, the registry entry landed in the **real** `~/.omp/plugins/installed_plugins.json` while the payload landed in the isolated home's cache. Any isolated-HOME E2E on omp must verify and revert the real `~/.omp` afterwards.
- Cache-tree version selection is **lexicographic, not semver** (`2.9.7` sorts above `2.10.0`). Deliberate and cheap; it is a known ceiling, so it belongs in the doc next to the selection rule rather than in a commit message.
- Glob the full `<plugin>___<marketplace>___` prefix as an anchor and skip non-directory entries, or a sibling plugin's cache directory gets adopted as receipts.
- A host CLI's on-disk layout is a version-bound fact. The only version note in `install.ts` dated to 16.4.2 and was two majors stale — record the verified host version next to any assumption about where it writes.

**Conventions confirmed**

- Keep an exported signature stable when a test pins it (`resolveOmpInstallPath(marketplace, plugin, global)` survived as a wrapper over the new probe).
- Assert CLI output by spying on `process.stdout.write` (repo convention — the CLI writes directly so output is testable without log-format coupling).
- Pin the unchanged paths *first* (registry-present resolution, genuinely-absent tree → frozen error + no manifest), then add fallback cases. The regression floor is "both `install-manifest.test.ts` files pass unedited".

**Doc routing (this wrapup)**

- Receipt-collection mechanism is a `03_ARCHITECTURE` fact (HOW). The fix added no command, flag, config key, env var, or schema (`git show 96251ef -- apps/cli/src/commands/install.ts` matches no `.option(` / `.command(` / `process.env.`), so **T3 does not fire** — `04_DESIGN` and `AGENTS.md` surface blocks stay untouched.
- **No ADR entry.** ADR-035's 2026-09-13 target-specific exception (task 0140) still holds verbatim — including "an inventory that is empty under both roots still fails the install". A bugfix that restores an existing contract does not justify T1.
- `02_ROADMAP` line 26 (`[x] Install provenance manifest + superskill update`) is already done; a bugfix inside a shipped phase item is not a T5 event.
- Precision beats brevity in `03` (§6.0 rule 7): the first-pass paragraph said Stage B fires "when the host writes no registry", but the code fires it on *any* Stage-A miss — absent, malformed, or key-less registry. Repaired in this pass, together with the prefix-anchor and lexicographic-sort qualifiers.

**Corpus note (not written this run — corpus writes were out of scope)**

- `docs/features/F_cli-surface.md`'s auto-generated task table still lists 0141 as `testing`; the feature refresh ran before the final `testing → done` transition. Re-run `spur feature refresh` after the last status change, not before it.
Done. Corpus untouched, docs-only diff, artifact written.

## Drift report — task 0148 (wrapup, `sp-doc-evolve`)

Checks run (deterministic detection): real CLI verb set vs `docs/04_DESIGN.md`/`docs/design/*`; `03` module tree vs `apps/cli/src/commands/`; ADR numbering/`00` recency; `AGENTS.md` doc map vs §4.1; §4.3 frontmatter contracts + `git log` recency across `00`–`05`; `rg` of the home-resolution mechanism token across `00`/`03`/`04`/`design/*` vs `resolveHomeDir()`/`runRulesync`/rulesync's `getHomeDirectory()`.

| # | Doc | Code says | Doc said | Authority | Repair |
|---|---|---|---|---|---|
| 1 | `docs/04_DESIGN.md` frontmatter | edited 09-23 ×2, 09-24 | `version: 2.16.0`, `updated_at: 2026-09-19` | §4.3 r3 (T3) | **bumped** `2.17.0` / `2026-09-24` |
| 2 | `docs/04_DESIGN.md:171` | `scopeRoot` = `resolveHomeDir()` = `HOME_DIR` ?? OS home | `$HOME` global | §6.5 | **repaired** to resolved-home form |
| 3 | `docs/design/skill-update-notification.md:39` | same as above | `$HOME` | §7 step 2 (derived) | **repaired** to resolved-home form |
| 4 | `docs/00_ADR.md` | no decision reversed | ADR-010 `[os.homedir()]` | §5 T1/T2 carve-out | **no delta** — no ADR (0148 Q8) |
| 5 | `docs/03_ARCHITECTURE.md` | `runRulesync` passes `outputRoots: [os.homedir()]` | same; OMP lexicographic rule intact | derived | **no delta** — literally true, and 0148 forbade editing `03` |
| 6 | `docs/design/design-doc-phase1.md:254,262` | `outputRoots: [os.homedir()]` | same | derived | **no delta** — verified accurate |
| 7 | `AGENTS.md` | doc map + surface block | matches §4.1; no new command/flag | §4.4 | **no delta** |

Evidence for #2: `04:247` (fixed by 0148 itself) already names `resolveHomeDir()` for the sibling `script path` row, so `04` was internally inconsistent; `resolveHomeDir`'s own comment states it mirrors rulesync's `getHomeDirectory()`, confirmed at `vendors/rulesync/src/utils/file.ts:300` (`HOME_DIR` → throw-in-test → `os.homedir()`).

Not repaired (reported, not drift): `hook.ts:84` and `skill.ts` global roots still fall back to `homedir()` — a product inconsistency; `04:381` describes the accessor default accurately.

Verification: `git status` shows only the two intended doc files; `docs/tasks/` + `docs/features/` untouched (no corpus writes); residual `$HOME`-as-global-root grep returns none; `04_DESIGN` recency now consistent with its last commit. Code gates unaffected — no code changed.

Artifact: `/Users/robin/xprojects/superskill/.spur/run/909f6e54-bf31-4ff3-af22-cc855dd783de-wrapup-learnings.md` (6,143 B).

## 2026-09-23 — 0148 (review origin → task)

- Convention — path-mode `/sp-dev-review` writes no verdict artifact and applies no fixes; `--fix` on that command is a deprecated no-op. A review run yields a findings list; a separate task carries the repairs.
- Convention — re-read every finding anchor on the current HEAD (`main@09ad0cd`) before writing the task. A review quote is not evidence until re-verified against the tree.
- Pattern — reproduce CLI findings with one `bun -e` process that imports the function under test and evaluates the predicate, instead of re-running the app suite. Cheap, isolated, and it proves the finding rather than restating it.

## 2026-09-24 — 0148 (fix batch: script path home, hermes ownership, symlinks, skill counts)

### Conventions
- One home authority: `resolveHomeDir()` (`HOME_DIR` ?? OS home) is the single definition, exported from `apps/cli/src/commands/install.ts` and imported by `script-path.ts` / `update.ts`. No per-command local copy — 0148 deleted `update.ts`'s duplicate.
- Mirror the upstream library you depend on: `resolveHomeDir()` deliberately mirrors rulesync's `getHomeDirectory()` (`vendors/rulesync/src/utils/file.ts:300`), which prefers `HOME_DIR`, then throws in a test env without it, then falls back to `os.homedir()`. That is why honoring `HOME_DIR` beats calling `node:os.homedir()` directly (which reads `HOME`, not `HOME_DIR`).
- Judge plugin ownership by the FIRST path segment under the known skills root, never by any ancestor segment.
- Use `lstatSync`, not `statSync`, for "is this a real hit / a real skill dir": a symlink is not a script hit, and a dangling symlink must not throw out of a directory count.
- Same-commit doc sync (§5 T3): a command-behavior change keeps `docs/04_DESIGN.md` plus the owning help guide in the same commit. 0148 shipped code first, then a dedicated `docs(cli): document script path home and regular-file rule` commit carrying the post-edit line range in the help citation.

### Errors fixed
- Global-root divergence — `script path --global` and `update --global` resolved the home with `node:os.homedir()` while `install` used `resolveHomeDir()`, so the roots differed whenever `HOME_DIR` was set. Fixed by importing the single helper.
- Hermes ownership false-positive — ownership was judged against any ancestor segment, so a path like `~/cc-work/...` claimed `cc`'s skills. Fixed by requiring the first segment under the skills root to equal the plugin (or `<plugin>-…` / `<plugin>.…`).
- Symlink false hit — a symlinked staged file satisfied `script path` because the resolver used `statSync`, which follows links. Fixed with `lstatSync` plus `isSymbolicLink()` rejection; no `realpathSync` added.
- Skill-count crash/miscount — `countSkillsInDir` called `statSync` on every entry, so a dangling symlink threw. Now a per-entry `lstat` inside a try/catch, skipping links.

### Gotchas
- Collapsing a duplicate helper is safe only after proving identity: `update.ts`'s local `resolveHomeDir` was byte-identical to install's, so removing it changed no behavior. Verify before deduping.
- A green gate plus a done task does not prove doc sync. Frontmatter bookkeeping (`version`, `updated_at`, §4.3 rule 3) is a separate obligation from the prose edit and was missed in this batch — see the wrapup entry below.
- Test-suite facts from the task record: gate PASS at 2497 tests / 0 fail, coverage 99.58% funcs / 98.92% lines, 35 pre-check + 3 post-check rules green.

## 2026-09-24 — 0148 (wrapup doc-evolve: drift repair in 00/03/04/docs-design)

### Conventions
- §4.3 rule 3 is a hard obligation, not bookkeeping: every substantive edit bumps `version` (minor) AND refreshes `updated_at` in the same edit. `docs/04_DESIGN.md` took three substantive edits (`40b336b`, `c5117fc`, `928a51c` across 09-23/09-24) while its frontmatter stayed at `2.16.0` / `2026-09-19`.
- §7 repair order: authoritative doc first, then the derived docs that restate it, then `AGENTS.md`.
- A doc's `updated_at` is deterministically checkable — compare `git log -1 --format=%cs -- <doc>` against the frontmatter field. No judgment needed to detect it.

### Patterns
- Run the §7 frontmatter-recency check as a loop over the doc set, never by eye.
- For a mechanism claim, grep the mechanism token across the whole doc set and diff it against the code's real resolution path — that is what surfaced the `$HOME` vs `resolveHomeDir()` split.

### Gotchas
- `rg -rn` is a trap: `-r` is `--replace`, so `rg -rn "pattern"` silently rewrites every match to `n` and mangles the output into plausible-looking nonsense. Use `rg -n`. This cost two misread greps in this session.
- A doc statement can be literally true and still mislead. `docs/03_ARCHITECTURE.md:464` correctly reports that `runRulesync` passes `outputRoots: [os.homedir()]`, but rulesync's own `global: true` ignores that argument and applies `getHomeDirectory()` — so the EFFECTIVE global root honors `HOME_DIR`. Document the effective root, not just the argument.
- `$HOME` is drift once `HOME_DIR` is honored: it silently omits the override. `docs/04_DESIGN.md:171` and `docs/design/skill-update-notification.md:39` both said `$HOME`; both now name `resolveHomeDir()`.
- Do not invent drift. `docs/03_ARCHITECTURE.md`'s `os.homedir()` claims and `docs/design/design-doc-phase1.md`'s `outputRoots: [os.homedir()]` were verified against `runRulesync` and are accurate — left unchanged. Task 0148 also explicitly forbade editing `03`.
- No ADR was required: §5's T1/T2 carve-out excludes a bugfix that restores an existing contract, and 0148's own Q8 confirmed nothing in `docs/00_ADR.md` was superseded.

### Residual (left open, not doc drift)
- Same-class risk 0148 did not close: `hook.ts:84` still roots `hook emit --global` at `homedir()`, and `skill.ts` passes `opts.homeDir` (undefined → `homedir()`), so those two global roots can still diverge from `resolveHomeDir()`. `docs/04_DESIGN.md:381`'s "defaults to `os.homedir()`" is accurate for the accessor, so this is a product inconsistency, not a documentation one — a follow-up candidate.
**Confidence-level verification: PASS.** Claim `confidence: HIGH` in `.spur/memory/evidence/0153-verdict.json` is valid and substantiated:

1. **Enum check** — `HIGH` ∈ {HIGH, MEDIUM, LOW} ✓
2. **Substantiation** — the artifact's own `confidence` check is a value echo (circular), so verified independently: HIGH requires all requirements/ACs MET with executable evidence and all pipeline checks passing → 3/3 requirements MET, 3/3 ACs MET, all `evidenceType: test`, all 5 checks pass (`spur task check`, `evidence-rule-pass`, `confidence`, `proof-input-digest`, `residual-sweep`) ✓
3. **Fresh evidence spot-check** — re-ran the three cited test groups on the current tree: AC1 7 pass, AC2 7 pass, AC3 3 pass (17 tests, 0 fail) — counts match the artifact's recorded runs exactly ✓

Verification recorded in the wrapup artifact at `.spur/run/0fd8a029-5165-4ec5-97a3-a0452961c68a-wrapup-learnings.md`. Skipped: full `bun run spur-check` rerun (out-of-scope for this docs-wrapup session; the pipeline gate already ran at task close).

## 2026-10-12 — task 0153 (Validate skill lock entries before consumers or mutations)

### Conventions applied

- One private validator, every boundary: `lockEntriesError(skills, kind)` in `packages/core/src/skills-ecosystem/locks.ts:491` is reused by both readers, both raw writers (caller input) and `assertOnDiskVersionMatches` (on-disk content). No per-consumer catches, no new error channels — existing `corruptLocalLock`/`corruptGlobalLock` warning-bearing empty states are the only failure shape.
- Validate at the owning boundary, not at consumers: readers, writer input, and the on-disk writer guard each validate; `checkSkills` and unnamed `executeUpdate` were left unmodified because they already carried warning branches the fix feeds.
- Preserve existing contracts: entry validation runs after version-mismatch handling (ordering contract kept), null-prototype skills records kept, bytes untouched on every refusal, existing JSON envelope + exit 2 reused instead of a new exit path.

### Errors fixed / root cause

- Root cause: `toOwnKeyRecord` cast untrusted values to entry types; readers validated only the outer dictionary, so a primitive/null/array/missing-field entry reached `checkSkills` and crashed at the `in` operator (`operations.ts:794`).
- Raw writers validated only outer shape + version, so `writeLocalLock`/`writeGlobalLock` silently overwrote a supported malformed-entry lock with a fresh valid object — reader-only validation was insufficient because raw writers construct locks independently of reads.
- Global crash parity was initially a hypothesis; reproduced with an isolated `XDG_STATE_HOME` before freezing scope (both schemas returned no warning and threw).

### Patterns worth repeating

- Structural consumer failures over throws: `checkSkills` returns `success:false`/`rows:[]`; unnamed `update --check --json` emits the single existing envelope with `exitCode:2`.
- Every refusal test asserts on-disk byte identity; mutation refusal tests pin an installed-skill sentinel so "refused before touching files" is proven, not assumed.
- Test through the real lock readers; mock only unrelated external plugin discovery.

### Gotchas

- Runtime schema ≠ published TS type: `GlobalSkillLockEntry.sourceUrl` stays required in the published interface while runtime validation treats `sourceUrl` as optional in both kinds (vendor fixtures omit it). Compatibility is tested independently of the stricter interface — do not "fix" the type or the runtime to match each other in a bugfix task.
- Shape-only validation: empty strings, unknown `sourceType` values, unknown entry fields, own special-name keys (`__proto__`/`constructor`), and any hash/timestamp format must stay accepted — no field filtering, coercion, or enum checks.

## 2026-10-12 — wrapup doc-evolve pass (00/03/04/design scope)

- Same-commit doc sync held for the body (fd36492 included the `docs/04_DESIGN.md:415/417` lock-contract edit) but missed the §4.3-r3 frontmatter bump — a substantive body edit and its `version`/`updated_at` bump belong to the same edit; the wrapup pass repaired 04 → 2.21.0 / 2026-10-12.
- T3 drift hides in `03_ARCHITECTURE.md`, not just 04: task 0149's `script verify` verb was registered (`cli.ts:34`) but 03's module tree and the `script` command-family row both lacked it. Audit both blocks when a verb lands.
- Frontmatter/§4.1 contract drift: 03's `owns` lacked the constitution's `rationale-in-depth` clause — §4.1 wins, frontmatter is the instantiated copy.
- ADR-017 silent divergence repaired by dated Amendment (bump-ver/drop-tags → `spur builder`, in-process cases disabled in place with a re-enable pointer). Verify amendment claims against code before writing them: `scripts/builder.ts:468` really names `spur builder bump-ver` as the drift remedy.
- Superseded-satellite rows intentionally absent from 04 stay absent — do not re-add during coverage audits.
- Tooling: `rg -r` is the replace flag — `rg -rn "<pattern>"` silently rewrites match text to `n` in output; use `rg -n` for line-number search.

## 2026-10-12 — verification: confidence level (HIGH/MEDIUM/LOW) — PASS

- Claim verified: `.spur/memory/evidence/0153-verdict.json` records `verdict: PASS`, `confidence: HIGH` — a valid enum value (HIGH | MEDIUM | LOW).
- Substantiation (the artifact's own `confidence` check is a value echo, so verified independently): HIGH requires all requirements and ACs MET with executable evidence and all pipeline checks passing — confirmed programmatically: 3/3 requirements MET, 3/3 ACs MET, all `evidenceType: test`, all 5 checks pass (`spur task check`, `evidence-rule-pass`, `confidence`, `proof-input-digest`, `residual-sweep`).
- Fresh spot-check on the current tree reproduces the cited evidence exactly: AC1 7 pass / AC2 7 pass / AC3 3 pass (17 tests, 0 fail) across `locks.test.ts`, `operations.test.ts`, `update.test.ts` — counts match the artifact's recorded runs.
- Convention: a verdict's confidence level is not verified by restating it; verify enum membership, factor completeness (requirements + ACs + checks), and re-run at least the cited executable evidence before carrying the claim into a wrapup report.
## 2026-12-14 — 0166

- A CLI handler's output stream must follow the exit code, not the rendered text: a valid result with warnings renders findings text yet still exits 0. Five byte-identical `validate` handlers were collapsed into one `reportValidation(result, json)` in `apps/cli/src/commands/helpers.ts`; the helper imports `formatValidationResult` from `../operations/validate` (not from the core package) because the existing unit tests spy on that module namespace.
- A spawn-heavy E2E test inherits Bun's 5 s per-test default and will flake on a loaded host; pass an explicit timeout as the third `it()` argument. Ten `hook-run.test.ts` cases needed it, and later the runner's own 10 s fail-open deadline needed raising for fixture spawns (`SUPERSKILL_HOOK_TIMEOUT_MS`).
- Removing `formatValidationResult` usage orphans the `echoError` import in the four handlers that no longer print directly; TypeScript's `noUnusedLocals` catches it only after the code change, so run the workspace typecheck before the gate.

## 2026-12-14 — 0167

- Spur's MCP manifest (`plugins/<namespace>/mcp-tools.yaml`, task 1447) builds argv as the fixed `command` plus one `args` fragment per supplied param in declaration order, appends a required positional (`{value}`) after the option flags, blanks the configured auth env var, and turns a non-zero exit into a tool error carrying the stderr tail. `skill list` / `script verify` must pin `--global` because the dispatcher's cwd is the owning repo.
- `plugins/cc` is not a Bun workspace: `@<scope>/*` aliases do not resolve from its tests, and the light gate's per-workspace test selection never runs `plugins/cc/tests`. Cross-repo imports there use the relative path form with the 0163 WHY comment.
- Only `gate`-receipt rows can certify an AC in the typed review cert (the AC evidence rule downgrades `static-ref`/`manual-review` to PARTIAL); the full `run` gate mode needs `qualityGateCmd` in the env, and this project's light tier writes the `DEFERRED` token, so a real `spur self exec check` pass is the executable evidence to cite.
- A run that fails at the `done` close after a PARTIAL verdict can be finished honestly by re-running the gate, regenerating `spur task review-evidence`, re-issuing the cert, and driving `task verdict` → `task record` → `task update <wbs> done --no-lifecycle` — record it as `done (run-failed-recovered)` in the batch report, never as a plain re-run.
- Isolated worktree batches of this repo register a second project claiming plugin namespace `cc`, so Spur's gateway root `/mcp` withholds `cc_*` tools as `namespace-collision` until the worktree is deregistered or the branch lands; verify through the gateway's project-prefix route meanwhile.

I'll start by loading the doc-evolve skill and reading the wrapup task capture.
Now applying the repairs. Starting with `docs/03_ARCHITECTURE.md`:
Repair pass complete. Four files changed, all inside `docs/` and outside the corpus:

| Doc | Drift found (evidence) | Repair |
| --- | --- | --- |
| `docs/03_ARCHITECTURE.md` | Module tree missing `commands/mcp-project-scope.ts` and `store/project-history.ts` (`rg` of real tree); ER diagram missing `source_path` (`store/schema.ts:22`) plus `scorer`/`rubric_version`; invariant 12 still called project-scoped analysis "proposed"; no read path for the snapshot | Added both module one-liners, the three columns, a `### Read-only MCP analysis (ADR-043)` data-flow block, invariant 12 now ships-not-proposed; `version 2.23.0→2.24.0`, `updated_at 2026-12-15` |
| `docs/04_DESIGN.md` | Manifest intro still read as H22-only (12 entries) while the manifest declares 14; work-order reject list omitted that `--publish-project-history` is inert, not rejected (`evaluateWorkOrder` reject array at `evaluate.ts:377`); frontmatter stale | Intro names ADR-043/H23 and 14 entries; inert-flag behavior stated; `version 2.25.0→2.26.0`, `updated_at 2026-12-15` |
| `docs/00_ADR.md` | ADR-043/044 landed 2026-12-14/15 but frontmatter still `1.18.0` / `2026-10-15` (§4.3 rule 3) | `1.19.0` / `2026-12-15`; entries unchanged (append-only) |
| `docs/design/mcp-read-only-follow-ups.md` | Opened as "Proposed design for H23 and H24" though H23 shipped; documented `--publish-project-history <path>` for a flag that takes no value | Status paragraph with ADR/04 links and gateway receipts; path corrected to the fixed destination; work-order reject list corrected to shipped behavior |

Not written (out of scope, reported): `docs/05_FEATURES.md` has the H22 row but no H23 row while H23 shipped (§6.6 rule 2), and no `01` scope row names the project-scoped MCP tools (§6.2 rule 2).

Verification: no TypeScript touched, so no lint/typecheck/test delta; checks run were `rg` surface diffs against `skill.ts`/`evaluate.ts`/`evolve.ts`/`project-history.ts`/`mcp-tools.yaml`, frontmatter parse, and an mtime sweep confirming only the four target files changed. `git` is blocked in this session, so diff scope was confirmed by `ls -lt` rather than `git status`.

# Working learnings — H23 (0168, 0169, 0170)

## 2026-12-14 — refinement pass

### 0168 — Scoped skill rubric work order over MCP
- Gotcha: a "read-only" open of the live WAL store is not observational. A probe against the locked `@gobing-ai/ts-db` 0.9.4 adapter (create enabled, WAL default) showed a read-only query changing `evaluations.db-shm` bytes. Any feature that must not perturb the store cannot read the live file, even read-only.
- Gotcha: the adapter has no read-only factory option, so the workaround is a snapshot, not a mode flag. Resistance to "just open it readonly" is the design decision.
- Convention: a narrow exception beats a general permission. The `bun:sqlite` reader was admitted by a dated ADR-014 amendment scoped to one file (`store/project-history.ts`), not by relaxing the ts-db facade rule.
- Convention: MCP scoring must select packaged rubric bytes explicitly. `loadRubric` checks `~/.superskill/rubrics/` first, so a home override would silently change both the emitted rubric and the baseline weights; the work-order path uses `loadPackagedRubric` and passes one rubric object to envelope construction and baseline weighting.
- Convention: one scope contract, two consumers. `resolveMcpSkillScope(projectRoot, path)` in `apps/cli/src/commands/mcp-project-scope.ts` returns canonical `root`, `skillPath`, root-relative `relativePath`; the allowlist is a JSON string array in `SUPERSKILL_MCP_PROJECT_ROOTS`; canonicalize then require an exact match; `pathIsOrUnder` decides containment; in-root symlinks pass, escaping symlinks fail.
- Gotcha: manifest tools run with cwd set to the superskill repo, so a relative path would resolve inside superskill. Every path param is absolute and `projectRoot` is required — not optional convenience.
- Pattern: reject incompatible flags inside the mode function before any read. `evaluateWorkOrder` rejects `--save`, `--ingest`, `--history`, `--rubric` and returns before path resolution, store open, or content read.
- Gotcha: `--publish-project-history` is not in that reject list. Because `--mcp-work-order` short-circuits first, a combined invocation emits the work order and publishes nothing — a silent no-op for the requested publish. Documented as inert rather than pretending it is rejected.
- Convention: a new module on a rule-governed path must be classified. `check-cli-surface.yaml` requires every `commands/*.ts` to export `registerXxx(program)`; the shared scope helper is not a command, so it needed an explicit exclude carrying its ADR reason.

### 0169 — Structured, project-scoped trend analysis
- Gotcha: the same `-shm` observation invalidated the obvious plan (`open live store readonly → query trends`), and the saved probe also proved the replacement works: `VACUUM INTO` through the bound adapter produced a copy whose bytes stayed identical, no sidecar appeared, and a later live insert was absent from the copy.
- Convention: attribution is a writer concern with two preconditions — the selected store is project-local (data root equals cwd, not the home fallback) and the canonical skill file lies inside that root. Unattributable rows keep `source_path` NULL; legacy rows are never backfilled.
- Convention: schema additions stay idempotent and facade-bound: `PRAGMA table_info(evaluations)` then `ALTER TABLE ... ADD COLUMN` for `scorer`, `rubric_version`, `source_path`.
- Convention: publication is atomic and private — `VACUUM INTO ?` into `mkdtempSync` staging under `.superskill/`, `chmod 0600`, `renameSync` over `evaluations.snapshot.db`, staging removed in `finally`. On failure the previous snapshot survives and the error says the score was already saved (exit 1) — distinguish storage failure from scoring failure in the message.
- Convention: the reader's guards are part of the contract, not defensive noise: reject a symlinked snapshot, a non-regular file, and any present `-wal`/`-shm`/`-journal` sidecar; open `pathToFileURL(...)` with `?mode=ro&immutable=1`; check `PRAGMA table_info` for `source_path` and return `no_history` for a legacy snapshot; order by `created_at, id`; always close.
- Pattern: branch the MCP mode before legacy store initialization so the live database is never opened on that path.
- Pattern (test): temp project dir plus temp `HOME`, spawn the source CLI, and hash every file in the project tree before/after to prove no store, snapshot, or sidecar mutation. Fixtures cover missing snapshot, legacy schema, corrupt snapshot, publication failure, two same-named skills in one project, same-named skills in two projects, and distinct targets.

### 0170 — Gateway registration and end-to-end evidence
- Convention: pin the exact fixed argv (`[superskill, skill, evolve, --analyze, --json, --mcp-project-history]`) and assert exact param keys, required flags, enum, and arg mapping. Do not widen the manifest test's read-verb allowlist to include `evolve` — a broad allowlist would admit any future evolve mode a catalog edit introduces.
- Gotcha: H22's saved gateway receipt was HTTP 401. A verification that reuses a broken auth configuration proves nothing about the tool; the replay needs one isolated gateway root with matched serve/route credentials, recorded versions, a redacted tool list, and separate allowed/denied call receipts.
- Pattern: denied-path receipts (`...-call-denied.json`) are first-class evidence alongside success receipts and a file-inventory snapshot. "It returned the right answer" does not cover "it refuses what it must."

## 2026-12-15 — implementation, verification, wrapup

### All three tasks
- Observation: all three cleared the light gate on attempt 1 (0168: 14 files/6 checks, 0169: 13 files/4 checks, 0170: 4 files/2 reused); the quality tier was deferred, so "gate PASS" here means the light tier only.
- Convention: docs-only increments (0170) still run the light gate and legitimately reuse checks at the same tree — no need to re-run format-lint to add a manifest row.
- Gotcha (drift, repaired in this pass): 0168/0169 edited `docs/00_ADR.md` and `docs/04_DESIGN.md` but never `docs/03_ARCHITECTURE.md`, and no pass bumped frontmatter `version`/`updated_at`. The architecture doc still described "proposed follow-ups" for a shipped feature, omitted both new modules from the tree, and omitted `source_path`/`scorer`/`rubric_version` from the ER diagram.
- Convention: a shipped feature moves four surfaces together — `00` (decision), `03` (module tree + data flow + invariant), `04` (flags, manifest params, output shape), and the linked design doc's status. Skipping `03` is the easy miss because it has no mechanical trigger.
- Gotcha (drift, repaired): the design doc still opened with "Proposed design for H23 and H24" and documented `--publish-project-history <path>`, a flag that ships with no value (destination fixed at `<root>/.superskill/evaluations.snapshot.db`). Design prose drifts from the registration when nobody transcribes it back.
- Convention: a reject list in a doc must be transcribed from the mode's reject array, not from the design proposal — the array is the shipped contract, the proposal is an intention.
- Open drift (outside this pass's write scope): `docs/05_FEATURES.md` carries the H22 row but no H23 row although H23 shipped (§6.6 rule 2), and no `01` scope row names the project-scoped MCP tools (§6.2 rule 2). Needs a follow-up with write scope over `01`/`05`.
## Wrap-up: doc drift repaired (H25, tasks 0181–0184)

**Scope held:** 4 files changed, all under `docs/`; nothing under `docs/tasks*` or `docs/features*`; no `04` satellite rows added; task/feature corpus untouched. `git diff --check` clean.

| File | Drift found | Repair (constitution rule) |
| --- | --- | --- |
| `docs/00_ADR.md` | ADR-045 `Status: Accepted (design)` after ship; frontmatter 1.19.0 / 2026-12-15 never bumped by either H25 commit | Status → `Accepted (2026-12-18, feature H25, tasks 0181–0184)` + dated `Amendment (2026-12-18, H25)` recording the decision-relevant outcome (gates failed → `basic` stays default; semantic/strict routes capability-skipped). Decision text untouched (§6.1, 2026-08-09 lesson). → 1.20.0 / 2026-12-18 |
| `docs/03_ARCHITECTURE.md` | §"Anti-hallucination v2 (accepted design — ADR-045; **not yet built**)" one-line stub | Rewritten as current architecture: module ownership table, two data paths (Stop vs explicit), invariants 14–18 continuing the house list; shapes linked to 04, detail to the satellite (§6.4). Heading kept the grep target "Anti-hallucination v2". → 2.25.0 / 2026-12-18 |
| `docs/04_DESIGN.md` | Heading "transitional mode surface"; "The **proposed** `SUPERSKILL_AH_MODE` contract"; report key set missing `provenance`/`frozenAt`; `--verify-evidence` absent from its own file's row; frontmatter stale | 4 surgical edits; every other row (472–481) transcribed against code and matched (§6.5). → 2.27.0 / 2026-12-18 |
| `docs/design/anti-hallucination-v2.md` | H1 "(accepted design, not yet built)"; "Implementation order" reads as pending | H1 → shipped; heading annotated as plan with outcome records below |

**Zero delta (checked):** AGENTS.md doc map vs §4.1; `quiet-guard-and-plugin-magents.md` (v1 is still the `basic` default path); `04:615` historical note. No external anchors referenced the renamed headings.

**Out of enumerated scope — left for tool-owned surfaces, not hand-edited:**
- `docs/01_PRD.md:76` still tags the row "(planned)".
- `docs/05_FEATURES.md:361` still "⏳ planned … ready for implementation" → `spur feature sync` / `/sp-dev-refresh`.

**Not run:** `bun run lint/test/spur-check` — docs-only diff, no code paths touched. One self-correction during verification: my first draft of invariant 14 claimed the twin test "holds it identical"; the test pins behavior, not bytes, and the wording was fixed before closing.

Artifact written: `/Users/robin/xprojects/superskill-runall-h25-00ae/.spur/run/d32a0a4c-0406-4760-b023-0a9744476a97-wrapup-learnings.md`

Skipped: no commit (leave a reviewable diff per policy; say "commit" and I'll do `docs:` conventional). Risk: 01/05 will keep lying about H25 status until the tool-owned sync runs.

## 2026-12-18 — H25 optional anti-hallucination v2 (tasks 0181–0184, all verify PASS; history timestamps 2026-12-19T01–02Z = 2026-12-18 17:00–18:00 America/Los_Angeles)

### 0181 — mode surface across host entry points

- Convention: one env key, one resolver. `SUPERSKILL_AH_MODE` (exact lowercase `off|basic|shadow|standard|strict`) is read only through `resolveAhMode` in `plugins/cc/scripts/anti-hallucination/ah_guard.ts`. Every host entry point — Stop hook, Pi `agent_before_settle`, `validate_response`, the compiled `hook run` / `script run` adapters — resolves the mode from its injected env and calls the same engine; no entry point carries its own policy.
- Pattern: absent, empty or invalid → `basic` (v1 byte-for-byte); an invalid value emits exactly one stderr diagnostic that never echoes the value; `off` short-circuits before payload parsing or transcript reads.
- Gotcha (P4, accepted): Pi re-emits the invalid-mode diagnostic on every settle event because Pi has no per-invocation boundary; only a misconfigured env hits it.
- The tracked `validate_response.mjs` twin is generated by `build:scripts`; `apps/cli/tests/commands/validate-response-twin.test.ts` pins its v1 behavior (exit status + parsed result, not bytes). Regenerate after touching `validate_response.ts` or that test fails.

### 0182 — claim-scoped evidence evaluator

- Pattern: `plugins/cc/scripts/anti-hallucination/evidence.ts` is the only place that classifies claims (`classifyClaims`; kinds external/test/completion/tool/local/adr) and evaluates evidence (`evaluateEvidence(input, scope, deadline)`). Only frozen supported forms can yield `supported`: matched test/receipt pass-fail counts or structured receipts (`0 exit` alone is not proof), matched `<tool> --version` output, matched help output containing every claimed `--flag`, and exact quoted local/ADR source facts from a confined bounded reread. Everything else is `insufficient` (`missing-proof` / `unsupported-shape`); rejected evidence is `invalid-proof` / `stale-proof` / `budget`. Evidence is never inferred.
- Bounds: 20 claims, 32 records, 64 KiB per source read, 24h mutable-fact freshness, 100 ms local budget; the process-local cache revalidates by digest, scope and version.
- Deferred (P4): one ~930-line module carries classification, record validation, matchers, source reread and cache — split matchers/routing when a third backend lands. Cache hit/miss counters are per `evaluateEvidence` call, not cumulative; any consumer must sum across calls rather than read the last call.

### 0183 — explicit Spur verification adapter

- Pattern: `--verify-evidence` is an explicit route on `validate_response.ts` only (`plugins/cc/scripts/anti-hallucination/spur-verification.ts`); it never runs from Stop or plain text validation. Bounded JSON request (64 KiB, schemaVersion 1, validated `taskWbs`/`featureId`), at most one read-only `spur task|feature show|check` child with argv-only `shell:false`, a minimal allowlisted env carrying `SUPERSKILL_AH_MODE=off`, a shared 30 s monotonic deadline, a 64 KiB combined output cap, owned-tree kill, and a single 8 KiB redacted evidence file (0600, removed after the call).
- Gotcha: semantic `decision run task-evidence-support` and strict research are capability-skipped with structured skip records until Spur attests per-call token bounds and a read-only contract. `CAPABILITY_GAP_REPORT` is a static record pinned to the observed `spur@0.4.70` gap — refresh it when validating against a newer Spur; runtime skips already follow live descriptor attestation.
- Error avoided: the child env is allowlisted from `getEnvVars()`; an injected env is a test seam only, so secrets are never inherited.

### 0184 — replay harness and promotion gate

- Pattern: `bun scripts/ah-replay.ts --v2 <fixture manifest> --out <report path>` keeps the legacy positional `[root]` invocation and its output keys unchanged; a usage error prints one line on stderr and exits 2. The report is `V2ReplayReport` (schemaVersion 1: `fixtureDigest`, `revision`, `toolVersions`, `provenance`, `frozenAt`, `sampleCounts`, `failures`, `modes[]`, `explicit`, `promotion`) with sanitized IDs and counters only; tokens are reported as `{status:'unavailable', input:null, output:null}` rather than estimated.
- Result over 12 frozen synthetic fixtures: standard/strict recall 1.0 vs v1 unsupported 0.2 / fabricated 0.0, but a false-positive-rate regression (0.4 vs 0.0) on valid v1-citation fixtures, with token and optional-provider evidence unavailable. Promotion is therefore ineligible (`v1-fixture-regression`, `false-positive-rate-regression`, token evidence unavailable) and the report records `defaultMode:'basic'`, `promotedMode:null`.
- Gotchas (P4): manifest `expected[].verdict` is shape-checked and cast, not validated against the closed verdict vocabulary; the manifest is synthetic-sanitized only (no consented historical samples), so promotion evidence is label-limited; `revision` records committed HEAD, not dirty-worktree state.
- Artifact: `.spur/run/1912ba70-eda2-4ad0-a408-41486b174e54-ah-v2-replay.json`.

### Wrap-up documentation drift (this step)

- Convention: a shipped feature flips the `00` ADR Status from `Accepted (design)` to `Accepted (YYYY-MM-DD, feature HNN, tasks …)` and adds a dated `**Amendment (date, HNN).**` block recording the decision-relevant outcome; the Decision text itself is never rewritten (constitution §6.1; 2026-08-09 lesson).
- Gotcha (recurred): both H25 commits (`8844d446`, `76945ae6`) edited `docs/00`, `docs/03` and `docs/04` without bumping `version` / `updated_at` (§4.3 rule 3) and left 03, 04 and the H25 design satellite saying "not yet built", "proposed" and "transitional" after the code shipped. A plan or feature commit that touches numbered docs must bump their frontmatter in the same commit and drop the `(accepted design — not yet built)` exemption wording once the code lands.
- Left for tool-owned surfaces (not hand-edited): `docs/01_PRD.md:76` still tags the scope row "(planned)" and `docs/05_FEATURES.md:361` still says "⏳ planned … ready for implementation"; route through `spur feature sync` / `/sp-dev-refresh`. `docs/features/INDEX.md:54` is tool-owned.
- Verification pattern that paid off: transcribing `04` rows against `rg` on the code (exports, constants, report interfaces) caught two accuracy gaps that wording greps miss — `provenance` / `frozenAt` missing from the replay report key set, and `--verify-evidence` absent from its own file's row. Read a test's actual assertions before citing it: the twin test pins behavior, not byte identity.

Doc-evolve wrapup complete for tasks `0185`–`0193` (G6, G7) across the four scoped docs. No edits were made to `docs/tasks*`, `docs/features*`, or source files.

### Updates applied
- [00_ADR.md](file:///Users/robin/xprojects/superskill-runall-g6-g7-2c37/docs/00_ADR.md): bumped `version` `1.22.0` → `1.23.0`; flipped ADR-047 and ADR-048 from `Accepted (design)` to `Accepted` with dated `**Amendment (2026-12-29, ... shipped)**` realization blocks covering tasks `0185`–`0189` and `0190`–`0193` (noting live `agy` 1.6.5 run unverified on `0192`).
- [03_ARCHITECTURE.md](file:///Users/robin/xprojects/superskill-runall-g6-g7-2c37/docs/03_ARCHITECTURE.md): bumped `version` `2.27.0` → `2.28.0`; added `packages/core/src/mcp/` (`definition.ts`, `install.ts`, `ownership.ts`, `probe.ts`, `receipt.ts`, `recovery.ts`, `targets.ts`, `writers.ts`), `packages/core/src/operations/dsh-mcp-patch.ts`, and `apps/cli/src/commands/mcp.ts` to the module tree; corrected Target taxonomy attribution so `TARGET_SKILLS_RELDIR` / `TARGET_GLOBAL_SKILLS_RELDIR` point to `packages/core/src/targets.ts` and `skillBaseRel` / `commandBaseRel` point to `packages/core/src/skill-writer.ts`.
- [04_DESIGN.md](file:///Users/robin/xprojects/superskill-runall-g6-g7-2c37/docs/04_DESIGN.md): bumped `version` `2.28.0` → `2.29.0`; aligned the `mcp uninstall <source>` flag note with the shared Commander registration in [mcp.ts](file:///Users/robin/xprojects/superskill-runall-g6-g7-2c37/apps/cli/src/commands/mcp.ts#L685-L696) (`--plan` and `--rollback` are registered on both verbs; `--rollback` exits 1 on `uninstall`).
- [mcp-configuration-portability.md](file:///Users/robin/xprojects/superskill-runall-g6-g7-2c37/docs/design/mcp-configuration-portability.md): updated `status: accepted` → `status: implemented` and replaced "Implementation is pending" with G6 shipped pointer; updated the `Claude Code, Pi, omp, Hermes and Grok coding agent` matrix row to match `MCP_TARGET_MATRIX`; updated the command lifecycle table to mark `list`, `install`, `verify`, and `uninstall` implemented alongside `validate`/`plan`.

### Checks run
- Verified live exports/registrations via `rg` on `packages/core/src/skill-writer.ts` and `apps/cli/src/commands/mcp.ts`, and `git grep` on `packages/core/src/` for `TARGET_SKILLS_RELDIR` / `TARGET_GLOBAL_SKILLS_RELDIR`.
- Searched `.spur/memory/learnings.md` to deduplicate prior lessons; captured new learnings to [b47118ec-d4e0-4474-a2df-889d6844d320-wrapup-learnings.md](file:///Users/robin/xprojects/superskill-runall-g6-g7-2c37/.spur/run/b47118ec-d4e0-4474-a2df-889d6844d320-wrapup-learnings.md).
- `git diff --stat docs/00_ADR.md docs/03_ARCHITECTURE.md docs/04_DESIGN.md docs/design/mcp-configuration-portability.md` confirmed only those four docs were modified.

## 2026-12-29 — Wrapup learnings (G6: 0185–0189, G7: 0190–0193)

### 0185 — Inventory MCP target capabilities and normalize server definitions
- **Shared skill dir does not imply shared MCP path.** `TARGET_TO_RULESYNC` routed `pi` to `codexcli`, so a `pi` install wrote `.codex/config.toml`; Pi 1.12.0 reads `~/.pi/agent/mcp.json` and `.pi/mcp.json`. Always verify each client's MCP path independently in an isolated home before modeling it in `MCP_TARGET_MATRIX`.
- **Silent precedence hides conflicts.** When both `mcp.json` and `mcp/mcp.json` exist, legacy mapper precedence silently drops `mcp/mcp.json`; report `ambiguous-source` during offline `mcp validate` / `mcp plan` instead of dropping disagreements.
- **Validate before every adapter.** Existing adapters (e.g. `dshServersFromMcpJson`) accepted mixed `command`+`url` entries and ignored literal env/headers; running one normalizer before every adapter prevents per-target drift.
- **Guard plugin JSON maps against `__proto__`.** Build env/header maps with `Object.create(null)` or `Map` to avoid prototype pollution from untrusted plugin JSON.

### 0186 — Apply server ownership through native MCP configuration writers
- **Entry-level splice beats whole-file generators.** Both `rulesync@8.29.0` and `rulesync@58.0.0` replace the entire MCP table, deleting user servers and comments on codex, pi, opencode and antigravity. Verify every splice by parsing before/after (`Bun.TOML.parse` / `Bun.JSONC.parse`) and refusing (`unsafe-splice`) if anything outside the target entry changed — no new TOML/JSONC dependency needed.
- **Separate ownership from whole-file install manifests.** `InstallManifestV1` hashes whole files per plugin/target; shared config files need a dedicated record keyed by real path plus server name (`<scopeRoot>/.superskill/mcp/ownership.json`) so unowned/externally-edited entries stay untouched and shared entries survive until the last owner leaves.

### 0187 — Verify consent and tool discovery with redacted target receipts
- **Separate installation from connectivity and probe origin.** Config read-back proves at most `installed`; a Superskill HTTP probe proves nothing about a target client's OAuth session. Record `origin` (`config-readback | superskill-probe | operator-observed`), 24 h expiry, and immediate auth-failure downgrade to `installed` while keeping history (capped at 20).
- **Bound remote probes strictly.** Use `redirect: 'manual'` (refuse cross-origin `Location` before sending credentials), 10 s timeout, 1 MiB response cap, HTTPS except loopback, and call only operator-named `--call-tool` entries; store sanitized tool names only so secret markers never appear in receipts or output.

### 0188 — Distinguish Grok bundles from verified hosted connector setups
- **Classify hosted setups by direction and evidence.** A Grok Bot bundle stays `generated` until operator observation arrives; `muse` and `rakazo` are planning-only (`HOSTED_MCP_PLATFORMS`), never `INSTALL_TARGETS`. Explicitly reject Rakazo's inbound `https://app.rakazo.com/api/mcp` as `unsupported: inbound-endpoint` so inbound servers are never reported as outbound installs.

### 0189 — Recover partial MCP updates and protect concurrent edits
- **Per-file journaling prevents one conflict from stalling other targets.** Use one `FilesystemTransaction` journal per config file (`source.plugin = mcp:<source>`) plus a pending ownership intent written before mutation; when a user edits elsewhere, fall back to entry-level splice/rollback instead of whole-file restore, and keep the conflicting journal with a per-target recovery instruction.
- **Bind `--plan` to both revision and resolved path.** Clients with multiple candidate paths (OpenCode, Antigravity) need both hash and path checks at apply time so a newly preferred file reports `stale-revision`.

### 0190–0193 — Retire rulesync (G7)
- **Pin path-coupled dependencies until removal (0190).** Exact pinning (`rulesync@8.29.0`) protects published CLI installs while path planners assume that version; workspace `overrides` do not protect downstream consumers.
- **Generate per-plugin modules when hosts lack merge contracts (0191).** `rulesync@8.29.0` emitted OpenCode 1.x shape (`export const RulesyncHooksPlugin`) that OpenCode 2.0.32 rejects silently at install time, and shared `rulesync-hooks.js` caused plugins to overwrite each other. Separate `superskill-<plugin>-<hook>.js` files turn ownership into a directory listing; retire legacy `rulesync-hooks.js` only when unedited and report other plugins found inside.
- **Adapt hook exit/output contracts per host, and fail closed on unreadable hook files (0192).** Antigravity honors exit 0 + JSON decision (`deny`, `ask`, or Stop `continue`) and parses stdout strictly, whereas Codex honors exit 2 and skips untrusted hooks without warning. Detect `antigravity` from payload shape (ahead of `CLAUDE_PROJECT_DIR`) to preserve `hookRunKey` ownership matching. Never treat unreadable hook JSON as empty (fixes data loss in Codex, Antigravity, and Hermes).
- **Record golden fixtures before deleting an upstream generator (0193).** Capturing `rulesync@8.29.0` outputs first kept exact frontmatter filtering and YAML quoting across 10 target/scope scenarios while cleanly fixing binary sidecar corruption and lost executable bits. Pure `planSkillWrites` eliminated dry-run cleanup.
- **Doc/audit hygiene (0185–0193 wrapup).** Regenerate `03_ARCHITECTURE.md` module trees and symbol ownership from actual source (`TARGET_SKILLS_RELDIR`/`TARGET_GLOBAL_SKILLS_RELDIR` live in `targets.ts`, not `skill-writer.ts`), flip `00_ADR.md` entries from `Accepted (design)` to `Accepted` with dated realization amendments once shipped, and keep `04_DESIGN.md` flag notes matched to shared Commander registrations (`--plan`/`--rollback` registered on both `install` and `uninstall`, with `--rollback` rejected at runtime on `uninstall`). Use `rg` instead of `git grep` when auditing newly added untracked files.

