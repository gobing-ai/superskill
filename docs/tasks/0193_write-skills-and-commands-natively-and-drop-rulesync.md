---
schema_version: 1
name: Write skills and commands natively and drop rulesync
status: todo
template: feature-impl
created_at: 2026-12-29T23:13:28.446Z
updated_at: "2026-12-30T00:08:27.741Z"
feature_id: G7
priority: P2
tags:
  - rulesync
  - skills
  - commands
estimate_hours: 14

dependencies: ["0186", "0190", "0191", "0192"]
---

## 0193. Write skills and commands natively and drop rulesync

### Background

Once hooks and MCP are off rulesync, only skills and OpenCode commands still use it.

- For these, 8.29.0 filters frontmatter and copies files. A run on 2026-12-29 kept `name` and `description` for Codex and Antigravity, plus `license` and `metadata` for OpenCode. Commands kept `description`. Supporting files were copied.
- `packages/core/src/rulesync.ts` already restores `disable-model-invocation`, writes Codex's `agents/openai.yaml`, predicts every output path and cleans up after dry runs. Most of that exists only to work around the package.
- Type imports from `rulesync` remain in `targets.ts`, `install-transaction.ts`, `update-plan.ts` and several tests.

**Refine corrections (2026-12-29)**
- "Use the existing `splitFrontmatter`" → it is private to `packages/core/src/rulesync.ts:116`, the file this task deletes → move it into `skill-writer.ts`.
- "A search finds no package reference" → the AC3 pattern misses the word in the `description` of `packages/core/package.json:4` → step 4 updates that text too.

### Requirements

- [ ] R1. Superskill writes skills for Codex/Pi, OpenCode and both Antigravity targets, and commands for OpenCode. Paths and contents equal the output of the pinned version, in global and project scope.
- [ ] R2. One function computes the planned files, and the writer writes exactly that plan. Dry-run writes nothing and needs no cleanup.
- [ ] R3. `rulesync` is absent from sources, manifests and `bun.lock`. No new dependency replaces it.
- [ ] R4. `docs/01_PRD.md` through `docs/05_FEATURES.md` and the CLI help describe the superskill writer. `vendors/rulesync` is unchanged.

**Out of scope:** passing more frontmatter keys through, new targets, and renaming the `.rulesync/` staging directory.

**Seam:** a new `packages/core/src/skill-writer.ts` replaces `packages/core/src/rulesync.ts`.

### Acceptance Criteria

- [ ] AC1 — Write skills and commands without rulesync (req: R1)
  - Given golden files recorded from 8.29.0 before any change, covering all frontmatter keys, nested files, a binary file, a file with an executable bit and explicit-only skills
  - When the new writer installs the same input for each target and scope
  - Then paths and bytes equal the golden files
  - Verify: `packages/core/tests/skill-writer.test.ts`; any intended difference is listed in this task
- [ ] AC2 — Plan exactly what is written (req: R2)
  - Given each target and scope
  - When dry-run is followed by a real install
  - Then dry-run leaves the root untouched and its plan equals the files written
  - Verify: same test file, plus the existing `install-manifest.test.ts`
- [ ] AC3 — Remove the rulesync dependency (req: R3)
  - Given the finished change
  - When a clean `bun install`, build and compiled-binary install into an isolated home run
  - Then all succeed and a search of sources, manifests and lockfile finds no package reference
  - Verify: `install-delivery-e2e.test.ts` and `git grep -nE "from 'rulesync'|\"rulesync\"" -- apps packages bun.lock package.json` with no matches
- [ ] AC4 — Describe the superskill writer (req: R4)
  - Given the finished change
  - When the docs are searched for rulesync as a current mechanism
  - Then only decision history and vendor references remain
  - Verify: review of `git grep -n rulesync docs/0*.md docs/help`

### Q&A

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-29T23:13:43.739Z

- **Pass `allowed-tools`, `version` and similar keys through?** Deferred. It would change installed bytes for every user, so it needs its own decision.
- **Rename `.rulesync/` staging?** Closed: no. It is internal, temporary and referenced widely.

### Design

**What.** A small writer: resolve the base directory, filter frontmatter by a per-target key list, copy other files.

**Why.** The remaining use is less code than the wrapper around it.

**Rules**

- Record golden files first, while the package is still installed. They define the key lists and YAML quoting; do not infer either from this text.
- Use the existing `yaml` dependency, and move the private `splitFrontmatter` out of `rulesync.ts` before deleting that file.
- Keep the path table in one place. `TARGET_SKILLS_RELDIR`, `TARGET_GLOBAL_SKILLS_RELDIR`, `rulesyncSkillsBaseRel` and `mapRulesyncProjectRelToLive` express the same facts today.
- Hermes copies its skills from the OpenCode output (`install.ts:1152-1157`, `:1427`). Keep that copy working when Hermes is installed alone.
- Replace `GenerateResult` with a local result type that has only the fields callers read.
- Exact bytes matter: `update` compares them, so a formatting change marks every installed skill as drifted.

**Anti-patterns.** A generic adapter framework, or copying rulesync source into `packages/`.

**Dependencies.** MCP writes (0186) and both hooks tasks must be done, because each still calls rulesync.

### Plan

- [ ] 1. (R1) Record golden output from 8.29.0 for every target and scope, and commit it as fixtures.
- [ ] 2. (R1, R2) Add `skill-writer.ts` with one plan function and one write function.
- [ ] 3. (R2) Switch `install.ts`, `install-transaction.ts` and `update-plan.ts`; merge the path tables.
- [ ] 4. (R3) Replace the type imports, delete `rulesync.ts` and its tests, and remove the package from both manifests and from the `description` in `packages/core/package.json`.
- [ ] 5. (R4) Update the docs and invariant 4 in `docs/03_ARCHITECTURE.md`.
- [ ] 6. Run the project gate and compare binary size before and after.

### Solution

<!-- Change map — HOW/WHERE. A `file:line` table of every touched site, one sentence each; ≤8-line snippets only for non-obvious logic. NO full-function dumps. (Filled at `wip`/`testing`.) -->

### Testing

<!-- Test results + a numeric coverage claim, or explicit `N/A`. (Filled at `testing`.) -->

### Review

<!-- P1–P4 findings table (Severity / File / Finding / Recommendation). (Filled at `done`.) -->

### References

- Feature: [G7](../features/G7_own-target-output-and-retire-rulesync.md)
- Decision: [ADR-048](../00_ADR.md)
- `packages/core/src/rulesync.ts`, `packages/core/src/targets.ts`
- `apps/cli/src/install-transaction.ts:445-560`, `apps/cli/src/update-plan.ts:219-300,773-810`
- [0186](0186_apply-server-ownership-through-native-mcp-configuration-writ.md)

### History
