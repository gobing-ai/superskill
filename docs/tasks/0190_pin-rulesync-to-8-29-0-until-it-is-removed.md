---
schema_version: 1
name: Pin rulesync to 8.29.0 until it is removed
status: todo
template: feature-impl
created_at: 2026-12-29T23:13:28.442Z
updated_at: "2026-12-29T23:13:57.103Z"
feature_id: G7
priority: P1
tags:
  - rulesync
  - dependencies
estimate_hours: 1

---

## 0190. Pin rulesync to 8.29.0 until it is removed

### Background

ADR-048 retires `rulesync` in stages. Until the last call is gone, the version must not move.

- `packages/core/package.json:28` and `apps/cli/package.json:51` declare `^8.28.1`, so a published CLI install can resolve any later 8.x release.
- `packages/core/src/rulesync.ts` predicts the paths rulesync writes. Its own comment records that 8.32.0 moved the Antigravity IDE MCP file.
- The lockfile already resolves 8.29.0, but it does not protect users who install the published package.

### Requirements

- [ ] R1. Declare `rulesync` as exactly `8.29.0` in `packages/core/package.json` and `apps/cli/package.json`, with `bun.lock` in agreement.

**Out of scope:** any source change, any other dependency, and `vendors/rulesync`.

### Acceptance Criteria

- [ ] AC1 — Keep installs reproducible until rulesync is removed (req: R1)
  - Given a clean checkout
  - When `bun install --frozen-lockfile` runs
  - Then it succeeds, both manifests read `8.29.0`, and the installed package reports 8.29.0
  - Verify: `bun install --frozen-lockfile`, then `bun pm ls --all | grep rulesync`; the project gate passes

### Q&A

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-29T23:13:42.275Z

- **Upgrade instead?** Closed by ADR-048: 58.0.0 still deletes other owners' MCP and hook entries.

### Design

**What.** Replace the caret range with an exact version in two manifests.

**Why.** The path planner is only correct for the version it was checked against.

**Rejected.** An `overrides` entry protects this workspace but not users of the published CLI.

**Approval.** This changes an existing dependency range and adds none. ADR-048 covers it.

### Plan

- [ ] 1. (R1) Set `"rulesync": "8.29.0"` in both manifests and run `bun install`.
- [ ] 2. (R1) Confirm that the `bun.lock` diff touches only the two range strings.
- [ ] 3. (R1) Run `bun run lint`, `bun run test` and `bun run build`.

### Solution

<!-- Change map — HOW/WHERE. A `file:line` table of every touched site, one sentence each; ≤8-line snippets only for non-obvious logic. NO full-function dumps. (Filled at `wip`/`testing`.) -->

### Testing

<!-- Test results + a numeric coverage claim, or explicit `N/A`. (Filled at `testing`.) -->

### Review

<!-- P1–P4 findings table (Severity / File / Finding / Recommendation). (Filled at `done`.) -->

### References

- Feature: [G7](../features/G7_own-target-output-and-retire-rulesync.md)
- Decision: [ADR-048](../00_ADR.md)
- `packages/core/src/rulesync.ts` — `ANTIGRAVITY_TARGETS` comment

### History
