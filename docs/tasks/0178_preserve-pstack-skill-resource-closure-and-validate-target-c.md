---
schema_version: 1
name: Preserve pstack skill resource closure and validate target capability
status: todo
template: standard
created_at: 2026-12-17T23:34:30.187Z
updated_at: "2026-12-17T23:45:07.652Z"
feature_id: G5
priority: P2
estimate_hours: 5

dependencies: ["0174"]
---

## 0178. Preserve pstack skill resource closure and validate target capability

### Background

Mapping vendored pstack 0.15.51 created 60 entries but omitted playbooks/eval.md and worker.md while keeping links; packages/core/src/mapper.ts:210 copies only whitelisted support folders. packages/core/src/operations/validate.ts:296 applies first-party prose-only constraint to third-party plugin skills.

**Refine corrections (2026-12-17)**

- Mapper's root-level source resource whitelist is the loss mechanism, but recursive copy helper skips symlinks and accepts any non-directory → explicitly reject special files and protect root SKILL.md (mapper.ts:210,458).
- Existing checkBodyLinks covers Markdown links only and returns warnings → do not claim it proves dynamic prose references. explicitly test pstack worker/playbook literals.
- ADR-015 applies to plugin-owned authoring conventions → separate portable third-party validation explicitly with ADR amendment before changing policy.

### Requirements

- [ ] R1. Preserve safe in-tree support files and directories referenced by skill package, including pstack playbooks and worker instructions. Reuse existing symlink/path and binary-copy safeguards.
- [ ] R2. Distinguish agent-skill structural conformance from first-party plugin conventions and host execution capability; report required unsupported invocations or dependencies explicitly.
- [ ] R3. Pin upstream pstack fixture revision or complete content hash, inspect emitted reference closure and manual invocation behavior on two supported targets, using native package as control where available.

### Acceptance Criteria

- [ ] AC1 — Third-party imports preserve referenced resources (req: R1, R2, R3)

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

- [ ] Freeze pstack snapshot content hash and reproduce missing worker/playbook with actual mapper; author minimal portable package fixture, symlink/traversal/special and binary negatives.
- [ ] Extend safe resource copying and reference rewriting with target output link checks; identify literal pstack reference assertions separately from general Markdown check.
- [ ] Separate third-party portable validation from first-party authoring policy with backward-compatible default and declared unsupported capabilities; preserve user-invocation metadata where supported.
- [ ] Verify actual emitted packages on two targets in scratch roots and native reference if available; run mapper/validator/install compatibility checks; sync ADR-015 and design.

### Solution

<!-- Filled during implementation: file:line change map and concise rationale. -->

### Testing

<!-- Filled during verification: commands run, outcomes, coverage claim or N/A. -->

### Review

<!-- Filled during review: P1-P4 findings, residual risk, and final disposition. -->

### References

<!-- Links to features, docs, ADRs, related tasks, or external references. -->

### History
