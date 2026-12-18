# Superskill and pstack architecture review

Confidence: HIGH — versions, commit hashes, and probe outcomes were verified against the local manifests and isolated runs cited inline.

Reviewed Superskill `67cb2e9`, the vendored pstack `0.15.51` (`vendors/plugins/pstack/.claude-plugin/plugin.json:1`), the installed Spur CLI `@gobing-ai/spur@0.4.69`, and the sibling Spur checkout `d609b9bab9`. This is a decision document. The proposed changes are candidates for follow-up work.

## Recommendation

Keep Superskill responsible for the **skill and plugin lifecycle**. Its strongest responsibilities are source identity, validation, target adaptation, inventory, update planning, and applying a reviewed revision. Keep **execution** in Spur. It already owns workflows, task gates, run evidence, and resumable experiments. Keep **engineering judgment** in a small set of opt-in skills and playbooks. pstack is a useful reference for that last layer and an unusually good test fixture for the first. [Superskill product scope](../01_PRD.md#solution), [Spur ownership](../../../spur-new/README.md#install), [Spur measured improvement](../../../spur-new/docs/design/measured-improvement.md#2-ownership-and-execution)

The valuable existing foundations are canonical path-and-content hashing, per-target install receipts, transactional standalone skill mutations, and the manifest-based bridge for read-only MCP reports. Preserve those seams. Close the integrity gaps in plugin and proposal writes before expanding the catalog. Preserve standalone Superskill operations for users without Spur. [Skills operation boundary](../03_ARCHITECTURE.md#skills-ecosystem-operation-boundary), [MCP manifest](../../plugins/cc/mcp-tools.yaml)

## Findings and proposed fixes

### P1 · Plugin update can erase local changes

**Reproduced.** A temporary plugin installed a Claude project rule. After a local edit, `update --check` reported the plugin as current while the upstream bytes were unchanged. After an upstream edit at the same version, applying the update silently replaced the local edit and reported success. The native installer was stubbed, while the real update, rule emission, and receipt code ran. The manifest already stores installed and upstream hashes. Update compares the old and new upstream snapshots and then reinstalls. The rule emitter copies by basename into a shared destination. [Manifest snapshots](../../packages/core/src/operations/install-manifest.ts#L51), [Upstream comparison](../../apps/cli/src/commands/update.ts#L298), [Reinstall](../../apps/cli/src/commands/update.ts#L419), [Rule emission](../../apps/cli/src/commands/install.ts#L2387)

**Fix.** Plan from three inputs per path: last installed bytes, live target bytes, and incoming bytes. Report local modifications, missing owned files, and unowned collisions explicitly. Preserve local changes when only the local side changed. Block an overlapping write by default and name the paths. Start with Superskill-owned files and record native package-manager state at the boundary. Include an unchanged-upstream case, a conflicting update, and two plugins emitting the same rule basename. For remote applies, use the reviewed ref or digest as an apply precondition and retain its identity in the receipt. Treat publisher attestation as a separate verification property where the upstream supports it. [SLSA artifact verification](https://slsa.dev/spec/v1.2/verifying-artifacts)

### P1 · Evolve rollback can erase a concurrent edit

**Reproduced.** A scripted replay backend wrote an independent edit to the canonical skill during evaluation. The gate rejected the pending change and kept the proposal in draft, then restored the backup over the independent edit. The candidate is written to the live path before validation and potentially slow replay. That also exposes unaccepted bytes to a reader while verification runs. [Proposal application](../../apps/cli/src/operations/evolve.ts#L1482), [Gate rejection](../../apps/cli/src/operations/evolve.ts#L1247), [Backup restore](../../packages/core/src/content/backup.ts#L31)

**Fix.** Render and test a staged candidate. At commit, serialize cooperating writers and recheck the base content hash before replacing the file. Mark a changed base as a conflict and keep the candidate reviewable. Use an atomic replacement and a recoverable commit record for the file and proposal state. Test rejection with a concurrent editor and two proposals based on the same original bytes. Spur already uses staged snapshots and detects source drift in measured improvement. [Spur snapshot and drift contract](../../../spur-new/docs/design/measured-improvement.md#2-ownership-and-execution)

### P2 · Prune can accept a deterministic regression in a mixed suite

**Reproduced.** One exact holdout passed on the baseline and failed on the shorter candidate. An unrelated rubric tied after order-dependent judgments produced a noise estimate of 0.75. Baseline and candidate aggregates were 0.75 and 0.25. The proposal was accepted and the instruction removed. The gate adds the maximum rubric-margin standard deviation to the whole suite’s hard pass-rate score. A noisy judgment can therefore compensate for an objective failure. [Rubric scoring and aggregation](../../apps/cli/src/operations/evolve.ts#L541), [Prune admission rule](../../apps/cli/src/operations/evolve.ts#L593), [Noise estimate](../../apps/cli/src/operations/noise-floor.ts#L9)

**Fix.** Make required deterministic cases independent vetoes. Keep rubric results on their own scale, use both answer orders for the verdict, and report order flips or inadequate samples as inconclusive. A non-inferiority margin is an explicit product tolerance set before running. Judge variance describes measurement uncertainty. Record per-case baseline and candidate outcomes, including inconclusive runs, so reviewers can see what moved. Start with the exact-plus-noisy-rubric counterexample. [pstack eval playbook](../../vendors/plugins/pstack/skills/poteto-mode/playbooks/eval.md#eval)

### P2 · Imports can produce a discoverable but incomplete skill

**Reproduced.** Mapping vendored pstack into a temporary Rulesync tree created 60 skills. The emitted `pstack-poteto-mode/SKILL.md` still directed the reader to `playbooks/`, while `playbooks/eval.md` and root-level `worker.md` were absent. Its `scripts/` directory survived mapping, while `skill validate` returned `valid: false` for both Claude and Codex because Superskill applies its first-party prose-only plugin layout rule. Agent Skills permits skill-local scripts and additional files. [Mapper copy policy](../../packages/core/src/mapper.ts#L178), [Validation policy](../../packages/core/src/operations/validate.ts#L296), [pstack routing and worker requirements](../../vendors/plugins/pstack/skills/poteto-mode/SKILL.md#non-negotiables), [Agent Skills specification](https://agentskills.io/specification)

**Fix.** Preserve safe in-tree resources and validate local references after emission. Keep artifact fidelity and permission to execute a script independent. Report unsupported host dependencies before writes. Apply the prose-only convention to first-party packages and make third-party conformance explicit. Use a pinned pstack fixture and verify playbook links, sibling skill resolution, worker handoff, and manual-only invocation on the resulting package. Start with two targets and a native upstream install as the compatibility control.

### P2 · Plugin writes can succeed while their receipt fails

**Reproduced.** Injecting a receipt-writer failure in a project-scope Claude plugin install left the emitted rule on disk with no receipt. The native dispatch was stubbed. Normal plugin installation writes target content before recording provenance and cleans only the staging tree after a throw. The standalone skills path already has a rollback boundary for filesystem writes and its lock. [Install write order](../../apps/cli/src/commands/install.ts#L1506), [Receipt write and cleanup](../../apps/cli/src/commands/install.ts#L1554), [Standalone skill rollback](../../packages/core/src/skills-ecosystem/operations.ts#L308)

**Fix.** Make local emission and its receipt one recoverable per-target operation. Put native dispatch behind explicit partial-result reporting and reconciliation, since host-managed side effects have their own lifecycle. Test a late write failure, a restart, and a second target failing after the first target committed. Reuse the existing filesystem transaction for local paths where it fits.

### P2 · The behavior gate measures prompt replay, with gaps in the evidence contract

**Source review.** The replay path injects skill text into a system prompt and keeps stdout. It bypasses actual skill discovery, emitted resources, and invocation behavior. The schema accepts `tool_called`, but production gate calls supply no tool trace, so that assertion always fails there. The scorer named `exact` also accepts substrings, so a response denying success can match `PASS`. Plain `--eval-gate` can skip empirical checking when cases are absent. The current tracked tree has no `cases.yaml` or `*.cases.yaml` file for its shipped skills. The heuristic named `trigger-accuracy` counts textual cues. [Replay path](../../apps/cli/src/operations/replay-runner.ts#L137), [Rule and exact grading](../../packages/core/src/quality/replay.ts#L9), [Empirical gate fallback](../../apps/cli/src/operations/evolve.ts#L501), [Trigger proxy](../../packages/core/src/quality/skill.ts#L126)

**Fix.** Keep static lint, prompt replay, and installed-host outcome checks visible as distinct evidence. Give requested gates an explicit missing-evidence outcome and require evidence on promotion. Retain compatibility for existing substring cases while introducing a strict equality assertion. Reject trace-dependent assertions when the backend cannot observe traces. Add real task fixtures for two high-value skills first. Run paired positive and near-miss activation prompts with the emitted plugin, and grade observable effects through artifacts or recorded tool calls. [Agent Skills evaluation guide](https://agentskills.io/skill-creation/evaluating-skills), [Activation guidance](https://agentskills.io/skill-creation/optimizing-descriptions), [Anthropic agent evaluation guide](https://www.anthropic.com/research/demystifying-evals-for-ai-agents)

### P3 · Reinstall has an incomplete record of the user's install choices

**Source review.** Install accepts artifact filtering and an explicit main-agent selection. The receipt records Grok Bot materialization options but has no fields for either general install choice. Update reconstructs options without them. For a plugin with multiple main-agent packages, a selected package can miss updates. A filtered install can become a broader install. [Install options](../../apps/cli/src/commands/install.ts#L249), [Receipt schema](../../packages/core/src/operations/install-manifest.ts#L51), [Update replay options](../../apps/cli/src/commands/update.ts#L419)

**Fix.** Record the effective install profile per target. Reapply it by default and make old receipts with ambiguous choices require explicit selection where the result can change. Test a filtered update and a plugin with two main-agent packages. Fold this into the same receipt revision as conflict-aware updates.

## What to adopt from pstack

| Practice | Decision for Superskill and Spur |
| --- | --- |
| One intentional entry point with playbooks loaded on demand | Pilot a thin opt-in entry point over existing Spur routes. Use it where it makes work easier to start. Leave routine tasks on their current paths. |
| `correct` and `no-prose` | Adopt the sequence from repeated mistake to enforceable invariant to shorter prompt. Keep ownership, user preferences, and judgment where the model needs them. One or two tasks and three replicates per condition are a pilot. A weak result on that sample provides little evidence for deleting rare-case or safety guidance. |
| Blinded eval and `interrogate` | Adopt frozen task and artifact variants, deterministic checks, negative controls, and independent verification of important claims. Use the existing Spur evidence model. Allow review findings from direct code evidence with their verification status recorded. |
| `arena` and hardcoded model tiers | Use panels selectively for consequential decisions or measured disagreements. Resolve provider, model, and effort through Spur's configured executors. Record the actual model and fallback, and measure any benefit against a single strong-model arm. |
| Shipping verification and long-running playbooks | Adopt fresh verification tied to the candidate and its effective base. Let Spur own resume, evidence, and task ownership. Keep operator authorization and forge checks authoritative. Cursor-specific tooling and the CLAUDE adapter’s best-effort skips are insufficient for a required verification lane. |
| Formal verification and comment removal | Start with a small state or failure-injection check for write, rollback, and recovery. Escalate to a model checker where interleavings justify it. Preserve comments explaining external constraints, compatibility, or non-obvious invariants. |

Sources for these decisions. [Mode and model defaults](../../vendors/plugins/pstack/skills/poteto-mode/SKILL.md#subagents), [Correction](../../vendors/plugins/pstack/skills/correct/SKILL.md), [Prose ablation](../../vendors/plugins/pstack/skills/no-prose/SKILL.md), [Adversarial review](../../vendors/plugins/pstack/skills/interrogate/SKILL.md), [Arena](../../vendors/plugins/pstack/skills/arena/SKILL.md), [Shipping](../../vendors/plugins/pstack/skills/poteto-mode/playbooks/shipping.md), [Claude adapter](../../vendors/plugins/pstack/docs/harness/claude-code.md#cursor-only-features), [Formal verification](../../vendors/plugins/pstack/skills/create-formal-verification-skill/SKILL.md), [Comment policy](../../vendors/plugins/pstack/skills/no-comments/SKILL.md)

## Proposed sequence

1. **Protect writes.** Fix update conflicts and staged proposal verification. Use failure injection for receipt recovery. These changes protect existing operator state and make later automation safer to use.
2. **Repair the promotion gate.** Add deterministic vetoes and explicit missing-evidence results. Then run one bounded Spur experiment with current, reduced, and no-skill arms for one Superskill skill. Run current, reduced, and no-mode arms for one Spur playbook. Use real fixtures on the two most-used hosts, pin the model and harness per cell, and start with three repetitions. Record required case failures, activation precision and recall where applicable, task completion, token cost, elapsed time, and intervention count. Use repeated paired trials and report uncertainty before making a default choice. [Spur experiment contract](../../../spur-new/docs/design/measured-improvement.md#3-experiment-contract), [Agent Skills evaluation guide](https://agentskills.io/skill-creation/evaluating-skills)
3. **Make third-party compatibility observable.** Pin the pstack source revision and use the whole package in an import contract test. Favor a preview of emitted files and missing capabilities over adding host-specific branches to every skill. Maintain a capability table drawn from verified host runs. Treat content hashes as identity and published attestations as optional evidence of origin. [Agent Skills specification](https://agentskills.io/specification), [SLSA artifact verification](https://slsa.dev/spec/v1.2/verifying-artifacts)
4. **Consolidate after the pilot.** Spur's measured-improvement workflow already owns the experiment budget, snapshots, and trial receipts. Have Superskill consume a versioned result tied to the source and candidate, subject to validation and a base check. Keep lightweight standalone replay. Use measured results to decide which prompt layers or overlapping playbooks to retire.

## Verification

`bun run spur-check` passed on Bun `1.4.3` (`package.json:5`). It ran Biome, workspace typechecks, 45 pre-check rules, 2,862 tests, and four post-check rules. Reported line coverage was 98.80% and function coverage was 99.61%. In an isolated copy of HEAD with existing dependencies, `bun run build` passed, the compiled binary reported `0.4.3` (`apps/cli/package.json:3`), and `unzip -tq` passed for the generated Codex archive. The five isolated probes above exercised the update, install, proposal gate, and pstack mapping paths. The two Claude install probes stubbed native dispatch. The proposal probes used temporary skill files and an in-memory database with scripted backends.

Reproduction starting points for future regression tests:

- Import fidelity: call `mapPluginToRulesync(resolve("vendors/plugins/pstack"), "pstack", temporaryStagingPath)`. Check the emitted `skills/pstack-poteto-mode/SKILL.md`, its sibling `worker.md` and `playbooks/eval.md` using `existsSync`. Run `bun apps/cli/src/index.ts skill validate vendors/plugins/pstack/skills/poteto-mode/SKILL.md --json --target codex` for the layout diagnostic.
- Update: create a temporary source with `plugin.json` and `rules/review-rule.md`. Use `executeInstall` with project scope, a separate temporary output root, and an injected no-op native installer. Edit the installed rule, call `executeUpdate` with `check: true` and `json: true`, change the source rule, and call `executeUpdate` with `check: false`. Inspect the live rule and receipt.
- Receipt failure: repeat the install fixture with an injected `writeInstallManifest` that throws. The rule exists and the receipt is missing after the error.
- Mixed gate: call `applyProposalTransaction` with a draft proposal, `prune: true`, `evalGate: true`, a replay backend returning PASS only for baseline text, one exact PASS case, and one rubric case. Use `ScriptedJudgeBackend` with candidate-first winner candidate with margin 0.6, and baseline-first winner baseline with margin 1. The observed accepted score is 0.25 with noise floor 0.75.
- Concurrent edit: use the same transaction entry point with only the exact case. Have the replay backend write an independent edit to the canonical file on its first call. The rejected proposal restores the original and loses the edit.

The pstack version comes from the local manifest. The vendor tree is Git-ignored and the local directory does not establish an upstream commit. Live host activation, end-to-end pstack workflow quality, and comparative model cost remain unmeasured. A higher form score or a passed scripted test supplies no evidence for those outcomes.

## Planning handoff across both repositories

The subsequent ideation pipelines created [Superskill G5](../features/G5_skill-lifecycle-integrity-and-evidence-based-compatibility.md) and [Spur I651](../../../spur-new/docs/features/I651_native-installed-skill-activation-and-outcome-evidence-pilot.md). Both reached terminal handoff on 2026-12-17 with all nine tasks planning-ready.

Spur already delivered I69 (enforce-over-prose), I63–I68 (measured improvement and campaigns), H85 (usage-driven reduction), and J8 (role/model pairing evidence). I65 qualifies loaded skill content and execution identity, while native discovery and action-trace assertions remain outside its stated contract. The additional Spur feature is therefore a bounded native activation and outcome pilot rather than a replacement for those capabilities. [I69](../../../spur-new/docs/features/I69_pstack-absorption-enforce-over-prose-harness.md), [I65 evaluator contract](../../../spur-new/docs/design/measured-improvement-evaluator-catalog.md#42-loaded-skill-behavior-version-1)

| Order | Owner | Work |
| --- | --- | --- |
| 1 | Superskill | 0174 recoverable installation and receipts; 0176 staged proposal writes |
| 2 | Superskill | 0175 update conflicts and original profile; 0177 mixed evaluation gate; 0178 resource and host capability fidelity |
| 3 | Superskill | 0179 qualify replay evidence and prepare representative cases |
| 4 | Spur | 1617 run the native activation/outcome pilot; 1618 assess existing receipt interoperability |
| 5 | Superskill | 0180 assess optional receipt consumption against the completed Spur evidence; plan any extension only if needed |

The final assessment has an external prerequisite because the two projects have independent task corpora. Execute it after the Spur pilot and receipt assessment are complete. Local ordering is recorded by Spur dependency edges. The pipeline handoffs are `.spur/run/pstack-review-superskill-host-20261217-idea-handoff.md` and the sibling project's `.spur/run/pstack-review-spur-host-20261217-idea-handoff.md`. Both runs used manual handoff for future implementation.
