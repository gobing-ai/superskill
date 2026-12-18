---
schema_version: 1
name: Preserve pstack skill resource closure and validate target capability
status: done
template: standard
created_at: 2026-12-17T23:34:30.187Z
updated_at: "2026-12-18T04:42:54.617Z"
feature_id: G5
priority: P2
estimate_hours: 5

dependencies: ["0174"]
done_forced: "false"
done_reason: unforced close
---

## 0178. Preserve pstack skill resource closure and validate target capability

### Background

Mapping vendored pstack 0.15.51 created 60 entries but omitted playbooks/eval.md and worker.md while keeping links; packages/core/src/mapper.ts:210 copies only whitelisted support folders. packages/core/src/operations/validate.ts:296 applies first-party prose-only constraint to third-party plugin skills.

**Refine corrections (2026-12-17)**

- Mapper's root-level source resource whitelist is the loss mechanism, but recursive copy helper skips symlinks and accepts any non-directory → explicitly reject special files and protect root SKILL.md (mapper.ts:210,458).
- Existing checkBodyLinks covers Markdown links only and returns warnings → do not claim it proves dynamic prose references. explicitly test pstack worker/playbook literals.
- ADR-015 applies to plugin-owned authoring conventions → separate portable third-party validation explicitly with ADR amendment before changing policy.

### Requirements

- [x] R1. Preserve safe in-tree support files and directories referenced by skill package, including pstack playbooks and worker instructions. Reuse existing symlink/path and binary-copy safeguards.
- [x] R2. Distinguish agent-skill structural conformance from first-party plugin conventions and host execution capability; report required unsupported invocations or dependencies explicitly.
- [x] R3. Pin upstream pstack fixture revision or complete content hash, inspect emitted reference closure and manual invocation behavior on two supported targets, using native package as control where available.

### Acceptance Criteria

- [x] AC1 — Third-party imports preserve referenced resources (req: R1, R2, R3)

### Q&A

<!-- CLOSED decisions from refinement: what was chosen and why, what was deferred and on what
     condition. Not a parking lot for open questions — an unanswered question here means the task
     is not ready to hand off. Keep empty if none. -->

#### Q&A entry — 2026-12-17T23:45:07.652Z

Closed: portable layout choice is explicit and first-party validation retains its existing default. Native host capability must be observed or reported unsupported. Dynamic references cannot be generically proven.

### Design

Own packages/core/src/mapper.ts, pipeline/rewrite-references.ts, pipeline/rewrite-plugin-tree-links.ts, operations/validate.ts and apps/cli/src/commands/install.ts/skill.ts; use 0174 planned emission and path ownership. Keep native package source intact and use current mapper for flattened targets; extend directory skill resource enumeration to all regular in-tree files/dirs (except canonical SKILL.md copied once, VCS/internal cache metadata). Preserve bytes for binary; rewrite recognized skill-link paths in text only, preserve executable mode where emitted runtime requires it without executing imported scripts. Reject or clearly report symlink and special file using lstat before read, containment check, no traversal or external reads; avoid blindly copying directories of other plugin/skill. Use existing link rewrite shape for sibling plugin skills and validate final target tree; explicit local Markdown references that escape known plugin/target root refuse; unresolved local required resources report failure or unsupported. Existing checkBodyLinks detects inline Markdown only (:108); explicitly include literal pstack worker.md and playbooks/eval.md probes, do not promise arbitrary prose/dynamic reference detection. Support compatible runtime dependency declarations through existing requires vocabulary; where native host capability is unknown, report unsupported/unverified and never fabricate actual activation. Preserve disable-model-invocation for target adapters supporting it; test emitted host metadata and distinguish unsupported host surface rather than silently auto-enable.

Freeze explicit portable layout option in ValidateOptions.layoutPolicy = 'plugin' | 'portable', default current path-based behavior; add skill validate --layout <plugin|portable> with default existing policy. Portable mode bypasses only first-party prose-only scripts/ rule, preserves frontmatter/link/security checks. Document ADR-015 scope amendment and 04 command/flag semantics before implementation. Pin vendored pstack 0.15.51 manifest and complete content hash (vendor tree ignored; embed minimal reproducible fixture with worker/playbook, sibling links, binary and unsafe file cases; no vendor edits). Run actual mapper and two supported target emissions in hermetic roots, native package as optional control if installed. Test packages/core/tests/mapper.test.ts, operations/validate.test.ts and apps/cli/tests/commands/install.integration.test.ts. 0179 owns eval case schema and host behavior fixture; hand off emitted resource closure and capability diagnostics.

### Plan

- [x] Freeze pstack snapshot content hash and reproduce missing worker/playbook with actual mapper; author minimal portable package fixture, symlink/traversal/special and binary negatives.
- [x] Extend safe resource copying and reference rewriting with target output link checks; identify literal pstack reference assertions separately from general Markdown check.
- [x] Separate third-party portable validation from first-party authoring policy with backward-compatible default and declared unsupported capabilities; preserve user-invocation metadata where supported.
- [x] Verify actual emitted packages on two targets in scratch roots and native reference if available; run mapper/validator/install compatibility checks; sync ADR-015 and design.

### Solution

Goal: preserve safe in-tree skill resource closures (including `playbooks/`, `worker.md`, `scripts/`, and binary assets) across mapping and emission, separate third-party portable Agent Skills validation (`layoutPolicy: 'portable'`) from first-party ADR-015 prose-only conventions, and report unsupported host capabilities (`disable-model-invocation`, `requires:`) explicitly for AC1 (R1–R3). Non-goals: copying pstack prompt workflows, modifying `vendors/`, or proving arbitrary dynamic prose references.

- `docs/00_ADR.md:224` — added ADR-015 amendment scoping prose-only `plugins/<plugin>/scripts/` to first-party plugin conventions (`layoutPolicy: 'plugin'`) while allowing third-party portable packages (`layoutPolicy: 'portable'`) with security/link checks intact.
- `docs/04_DESIGN.md:476` — documented `skill validate --layout <plugin|portable>` (`ValidateOptions.layoutPolicy`) and `--target` capability/invocation diagnostics.
- `packages/core/src/pipeline/rewrite-plugin-tree-links.ts:26` — extended `rewritePluginTreeMarkdownLinks` with `siblingSkillNames` and `depth` so sibling skill links (`../poteto-mode/playbooks/eval.md`) rewrite to `../pstack-poteto-mode/...` without altering intra-skill `../references/...` links.
- `packages/core/src/mapper.ts:193-249`, `packages/core/src/mapper.ts:481-567` — replaced the hardcoded 4-subdir whitelist with full safe in-tree skill resource enumeration (protecting root `SKILL.md` and skipping `.git`/cache metadata), enforced `lstatSync` symlink and special-file rejection before reading, enforced lexical + realpath containment via `isLexicallyContained`/`pathIsOrUnder`, preserved binary bytes and `0o777` file modes via `chmodSync`.
- `packages/core/src/operations/validate.ts:18-35`, `packages/core/src/operations/validate.ts:120-182`, `packages/core/src/operations/validate.ts:527-594`, `packages/core/src/operations/validate.ts:814-833` — added `LayoutPolicy` (`'plugin' | 'portable'`), `allowedRoot` link-containment errors (`_links`) catching traversal and symlink escapes, `checkTargetCapabilities` for `disable-model-invocation` preservation and `requires:` (`subagents`, `cli:<name>`), and `layoutPolicy` support in `checkPluginSkillLayout`.
- `apps/cli/src/operations/validate.ts:1-8`, `apps/cli/src/commands/skill.ts:68-86`, `apps/cli/src/commands/skill.ts:526-535` — wired `--layout <plugin|portable>` into `superskill skill validate`.
- `apps/cli/src/commands/install.ts:888`, `apps/cli/src/commands/install.ts:3314-3355` — added `reportUnsupportedSkillCapabilities` before target writes to surface unsupported `disable-model-invocation` and `requires:` capabilities per target.
- `packages/core/tests/mapper.test.ts:598-693`, `packages/core/tests/operations/validate.test.ts:839-950`, `apps/cli/tests/commands/install.integration.test.ts:1752-1878`, `apps/cli/tests/commands/skill.test.ts:13-33` — pinned pstack `0.15.51` (`643` files, sha256 `d2c0b6f69d82f89060e16f856e6ee8f5f2b850a25342c772c93e2c4d92fbd2bd`), added resource-closure, symlink/FIFO rejection, `layoutPolicy`, link-containment, literal `worker.md`/`playbooks/eval.md` probes, two-target (`codex` + `opencode`) + native `claude` control tests, and CLI `--layout` tests.

CLI probe (`bun run apps/cli/src/index.ts skill validate <tmp>/plugins/pstack/skills/poteto-mode/SKILL.md --layout plugin|portable --target codex --json`): `--layout plugin` exited `1` with `_layout` error + `disable-model-invocation` warning for `codex`; `--layout portable` exited `0` with `{"valid":true,"findings":[{"severity":"warning","field":"disable-model-invocation",...}]}`.

### Testing

**Pipeline verify results**

- Verdict: PASS (from verdict artifact)

| Requirement | Status | Evidence |
|-------------|--------|----------|
| R1 | MET | bunx biome check apps/cli/src/commands/install.ts apps/cli/src/commands/skill.ts apps/cli/src/operations/validate.ts apps/cli/tests/commands/install.integration.test.ts apps/cli/tests/commands/skill.test.ts packages/core/src/mapper.ts packages/core/src/operations/validate.ts packages/core/src/pipeline/rewrite-plugin-tree-links.ts packages/core/tests/mapper.test.ts packages/core/tests/operations/validate.test.ts (PASS), cd packages/core && bun run typecheck (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/mapper.test.ts tests/operations/validate.test.ts tests/pipeline/rewrite-plugin-tree-links.test.ts (PASS) |
| R2 | MET | bunx biome check apps/cli/src/commands/install.ts apps/cli/src/commands/skill.ts apps/cli/src/operations/validate.ts apps/cli/tests/commands/install.integration.test.ts apps/cli/tests/commands/skill.test.ts packages/core/src/mapper.ts packages/core/src/operations/validate.ts packages/core/src/pipeline/rewrite-plugin-tree-links.ts packages/core/tests/mapper.test.ts packages/core/tests/operations/validate.test.ts (PASS), bun run test-pre-check (PASS), cd apps/cli && bun run typecheck (PASS), cd packages/core && bun run typecheck (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/skill-project-history.test.ts tests/commands/skill-verbs.test.ts tests/commands/skill.test.ts tests/commands/validate-response-twin.test.ts tests/commands/validate-streams.test.ts tests/install-transaction.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/mapper.test.ts tests/operations/validate.test.ts tests/pipeline/rewrite-plugin-tree-links.test.ts (PASS) |
| R3 | MET | cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/skill-project-history.test.ts tests/commands/skill-verbs.test.ts tests/commands/skill.test.ts tests/commands/validate-response-twin.test.ts tests/commands/validate-streams.test.ts tests/install-transaction.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/mapper.test.ts tests/operations/validate.test.ts tests/pipeline/rewrite-plugin-tree-links.test.ts (PASS) |

| Acceptance Criteria | Status | Evidence Type | Evidence |
|---------------------|--------|---------------|----------|
| AC1 | MET | command | bunx biome check apps/cli/src/commands/install.ts apps/cli/src/commands/skill.ts apps/cli/src/operations/validate.ts apps/cli/tests/commands/install.integration.test.ts apps/cli/tests/commands/skill.test.ts packages/core/src/mapper.ts packages/core/src/operations/validate.ts packages/core/src/pipeline/rewrite-plugin-tree-links.ts packages/core/tests/mapper.test.ts packages/core/tests/operations/validate.test.ts (PASS), bun run test-pre-check (PASS), cd apps/cli && bun run typecheck (PASS), cd packages/core && bun run typecheck (PASS), cd apps/cli && bun test --coverage --coverage-reporter=text tests/commands/install-grok-bot-requires.test.ts tests/commands/install-grok-bot.test.ts tests/commands/install-grok-helpers.test.ts tests/commands/install-hooks.test.ts tests/commands/install-magents-rules.test.ts tests/commands/install-manifest.test.ts tests/commands/install-min-cli-version-behavior.test.ts tests/commands/install-min-cli-version.test.ts tests/commands/install-omp-helpers.test.ts tests/commands/install-pi-extension-bundle.test.ts tests/commands/install-pi-package-reconcile.test.ts tests/commands/install-post-actions.test.ts tests/commands/install-prune.test.ts tests/commands/install-skipped-targets.test.ts tests/commands/install.integration.test.ts tests/commands/install.test.ts tests/commands/skill-project-history.test.ts tests/commands/skill-verbs.test.ts tests/commands/skill.test.ts tests/commands/validate-response-twin.test.ts tests/commands/validate-streams.test.ts tests/install-transaction.test.ts (PASS), cd packages/core && bun test --coverage --coverage-reporter=text tests/mapper.test.ts tests/operations/validate.test.ts tests/pipeline/rewrite-plugin-tree-links.test.ts (PASS) |
- Coverage: N/A (verdict-based; verify pipeline does not measure code coverage)

### Review

Verdict: **PASS** (run `2ca6b086-e0a9-4ead-a5b8-e3ffcc403157`).

- **R1 (MET):** `packages/core/src/mapper.ts:185-249` and `packages/core/src/mapper.ts:481-567` replace the 4-subdir whitelist with full safe in-tree skill resource enumeration (protecting root `SKILL.md` and skipping VCS/OS/cache metadata), enforce `lstatSync` symlink and special-file rejection before reading, enforce lexical/realpath containment via `isLexicallyContained`/`pathIsOrUnder`, preserve binary bytes and executable modes via `chmodSync`, and rewrite sibling skill links via `packages/core/src/pipeline/rewrite-plugin-tree-links.ts:26-66`. Verified by `packages/core/tests/mapper.test.ts:601-693`.
- **R2 (MET):** `docs/00_ADR.md:224` amends ADR-015 to scope prose-only conventions to first-party plugins (`layoutPolicy: 'plugin'`) while allowing third-party portable packages (`layoutPolicy: 'portable'`), and `docs/04_DESIGN.md:476` documents `--layout <plugin|portable>` and `--target` diagnostics. `packages/core/src/operations/validate.ts:18-35`, `120-182`, `511-594`, `814-833` implement `LayoutPolicy`, `allowedRoot` link-containment errors (`_links`), and `checkTargetCapabilities` (`disable-model-invocation`, `requires: subagents`, `cli:*`). `apps/cli/src/operations/validate.ts:1-8`, `apps/cli/src/commands/skill.ts:68-86`, `520-530`, and `apps/cli/src/commands/install.ts:888`, `3314-3355` wire CLI validation and pre-write target capability warnings. Verified by `packages/core/tests/operations/validate.test.ts:839-950` and `apps/cli/tests/commands/skill.test.ts:13-33`.
- **R3 (MET):** Upstream `pstack@0.15.51` is pinned (`643` files, sha256 `d2c0b6f69d82f89060e16f856e6ee8f5f2b850a25342c772c93e2c4d92fbd2bd`) in `packages/core/tests/mapper.test.ts:602` without modifying `vendors/`, with literal `worker.md` and `playbooks/eval.md` probes in `packages/core/tests/operations/validate.test.ts:897-925` and two-target (`codex` + `opencode`) + native `claude` control verification in `apps/cli/tests/commands/install.integration.test.ts:1752-1878`.
- **AC1 (MET):** All 6 gates (`gate:format-lint:changed`, `gate:rules:pre`, `gate:typecheck:apps/cli`, `gate:typecheck:packages/core`, `gate:test:apps/cli`, `gate:test:packages/core`) passed; 0 P1–P4 findings.

### References

<!-- Links to features, docs, ADRs, related tasks, or external references. -->

### History

- 2026-12-18T04:38:39.758Z todo → wip (system)
- 2026-12-18T04:42:53.209Z wip → testing (system)
- 2026-12-18T04:42:54.607Z testing → done (system)

