---
schema_version: 1
name: Protect local plugin edits and preserve install choices during update
status: todo
template: standard
created_at: 2026-12-17T23:34:30.185Z
updated_at: "2026-12-17T23:44:59.896Z"
feature_id: G5
priority: P1
estimate_hours: 6

dependencies: ["0174"]
---

## 0175. Protect local plugin edits and preserve install choices during update

### Background

Review reproduced an unchanged-upstream false-current result after editing a local installed rule, followed by overwrite on upstream change. apps/cli/src/commands/update.ts:298 compares upstream only; update.ts:419 reconstructs reinstall without general filter or magent. packages/core/src/operations/install-manifest.ts:51 has two snapshots but no profile.

**Refine corrections (2026-12-17)**

- Upstream source hashes and installed target hashes are different namespaces → compare last installed bytes to planned emitted target bytes, not upstream source bytes (update.ts:298. install-manifest.ts:34–77).
- Marketplace actions currently group by plugin+locator only → profile and scope must be respected per target, with shared-path conflict protection.
- Receipt installedRoot can be home for native project installs → resolve the declared root before calculating drift. never infer all bytes from the project root.

### Requirements

- [ ] R1. Compare last installed snapshot, live owned bytes and incoming content. Report local drift, missing owned paths and collisions, preserve non-overlapping local changes, and refuse overlapping writes by default.
- [ ] R2. Record original effective artifact filter and magent selection per target and replay them; legacy ambiguous choices require explicit resolution rather than guessing.
- [ ] R3. Bind remote apply to the reviewed source identity; reject source drift and avoid replacing unowned rules with the same basename.

### Acceptance Criteria

- [ ] AC1 — Local plugin updates preserve operator edits (req: R1, R3)
- [ ] AC2 — Plugin updates replay the effective installation profile (req: R2)

### Q&A

<!-- CLOSED decisions from refinement: what was chosen and why, what was deferred and on what
     condition. Not a parking lot for open questions — an unanswered question here means the task
     is not ready to hand off. Keep empty if none. -->

#### Q&A entry — 2026-12-17T23:44:59.895Z

Closed: compare emitted target bytes rather than upstream files. Keep existing status vocabulary and add diagnostics. Legacy ambiguity or unavailable native plan refuses automatic apply.

### Design

Implement in apps/cli/src/commands/update.ts, install.ts and packages/core/src/operations/{update,install-manifest}.ts; reuse 0174's planned output and local commit seam. Keep current UpdateRow.status enum (current/stale/unchecked/legacy/unavailable) and aggregate exit behavior for compatible consumers. Add optional path diagnostics fields localChangedPaths, missingPaths and conflictingPaths on rows; report local drift even with unchanged upstream. For unresolved conflict use unavailable with a reason and never enqueue apply. Treat locally changed but untouched upstream path as preserved, including on update; do not silently claim its bytes equal upstream. Existing bundled channel remains upgrade guidance, but live drift is still reportable. Standalone lock-tracked skills keep their existing mutation contract and are outside this plugin change.

Algorithm per planned owned target path: last installed hash B from receipt, current hash L, planned emitted hash N (missing represented distinctly). If L=B apply N; if N=B preserve L; if L=N no write; otherwise report conflict. For an unowned destination, allow absent or already identical bytes, refuse overwrite of different content. For shared merge/config files treat whole-file divergence conservatively unless ownership of individual entries is already provable. Consider removed upstream paths only when receipt proves ownership; respect existing --prune behavior. Track root for each path; installedRoot:'home' means resolveHomeDir, otherwise scope root, with 0174 mixed-root handling. A missing live file is a local change. Do not adopt local edit as pristine baseline on re-install; preserve the last installed reference hash for preserved paths or explicit drift metadata. Report unchecked when no native planned output can be obtained; require explicit native reinstall rather than unsafe automation. Recheck actual source digest/tree identity and live preimages under 0174's guard immediately before mutation; ref alone is insufficient when source local.

Extend InstallManifestV1 with optional installProfile:{features:MapFeature[], magent:string|null, prune:boolean} recording effective selection (null means no magent, not unspecified). Record per target, retain existing grokBot fields and legacy validation. Group actions only when literal effective profile, scope, source and shared write plan are compatible. For legacy absent profile preserve old behavior only where the original choices are provably unambiguous; otherwise return path-specific guidance to explicitly reinstall. No new force flag or package-manager action. Tests in apps/cli/tests/commands/update.test.ts, install-manifest.test.ts, install-magents-rules.test.ts and actual executeInstall/executeUpdate hermetic round trip. Link 0174 prerequisite and give 0178 compatible resource planning surface.

### Plan

- [ ] Pin real local update conflict with unchanged upstream, missing file, nonoverlap, shared basename collision; add filtered and multiple-magent round-trip before changes.
- [ ] Implement per-target effective profile serialization and strict legacy-compatible validation; migrate only by explicit safe reinstall.
- [ ] Use 0174 plan to compute target B/L/N and report drift/conflicts in existing row envelope, retain unmodified paths and refuse ambiguity.
- [ ] Bind apply to source identity and current target preimages; execute compatible targets with their profiles, preserve Bot and skill-lock semantics.
- [ ] Run update/install E2E including bundled/native unsupported, global and project roots, retry, legacy and JSON checks; sync docs/04_DESIGN.md.

### Solution

<!-- Filled during implementation: file:line change map and concise rationale. -->

### Testing

<!-- Filled during verification: commands run, outcomes, coverage claim or N/A. -->

### Review

<!-- Filled during review: P1-P4 findings, residual risk, and final disposition. -->

### References

<!-- Links to features, docs, ADRs, related tasks, or external references. -->

### History
