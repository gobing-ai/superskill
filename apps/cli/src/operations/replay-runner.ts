import type { EvalCase, RuleJudge, Target } from '@gobing-ai/superskill-core';
import {
    aggregateHard,
    requiresToolTrace,
    scoreExact,
    scoreRule,
    TARGET_TO_AGENT_NAME,
} from '@gobing-ai/superskill-core';
import { type AgentName, AiRunner } from '@gobing-ai/ts-ai-runner';

// ── Backend Interface ────────────────────────────────────────────────────────

/**
 * Structured output returned by a replay backend, optionally including an observed tool trace.
 */
export interface ReplayOutput {
    /** Raw agent text output. */
    output: string;
    /**
     * Observed tool names invoked during replay.
     * `undefined` means the backend cannot observe tool traces (text-only);
     * `[]` means the backend observed the run and zero tools were invoked.
     */
    toolsCalled?: string[];
}

/**
 * Abstraction over the agent runtime for replay evaluation.
 * The mock implementation makes the gate CI-able at zero token cost;
 * the real implementation delegates to ts-ai-runner.
 */
export interface ReplayBackend {
    /**
     * Run a skill text against a prompt and return the agent's output text or structured {@link ReplayOutput}.
     *
     * @param systemPrompt  The candidate skill text (injected as system prompt).
     * @param userPrompt    The evaluation case prompt.
     * @returns             The agent's text output or structured {@link ReplayOutput}.
     */
    run(systemPrompt: string, userPrompt: string): Promise<string | ReplayOutput>;
}

/**
 * Normalize a {@link ReplayBackend.run} return value into a {@link ReplayOutput}.
 * Legacy string returns normalize to `{ output: raw }` with `toolsCalled: undefined` (trace unsupported).
 */
export function normalizeReplayOutput(raw: string | ReplayOutput): ReplayOutput {
    return typeof raw === 'string' ? { output: raw } : raw;
}

// ── Mock Backend ─────────────────────────────────────────────────────────────

/**
 * Deterministic mock backend that returns scripted outputs keyed by case id.
 * Inject this in tests/offline callers to mirror SkillOpt's mock discipline.
 */
export class MockReplayBackend implements ReplayBackend {
    private outputs: Map<string, string>;

    /**
     * @param outputs  Map from case id to the exact output text to return.
     */
    constructor(outputs: Record<string, string> = {}) {
        this.outputs = new Map(Object.entries(outputs));
    }

    /**
     * The mock ignores the prompt and returns the pre-scripted output
     * for the case id extracted from the user prompt. The convention is
     * that the replay runner prefixes each prompt with `[case:<id>]`.
     */
    async run(_systemPrompt: string, userPrompt: string): Promise<string> {
        // Extract case id from the bracketed prefix
        const match = userPrompt.match(/^\[case:([^\]]+)\]/);
        const caseId: string = match?.[1] ?? userPrompt;

        const scripted = this.outputs.get(caseId);
        if (scripted !== undefined) return scripted;

        // Default: return the prompt itself (catches un-mocked cases)
        return `[mock: no output for case "${caseId}"]`;
    }
}

// ── Real Backend ─────────────────────────────────────────────────────────────

/**
 * Real backend that delegates to ts-ai-runner to invoke a coding agent.
 */
export class TsAiRunnerBackend implements ReplayBackend {
    private runner: AiRunner;
    private agent: AgentName;

    /**
     * @param agent   Target coding agent (default: claude).
     * @param runner  Optional pre-configured AiRunner for DI (test seam). When
     *                omitted, a default AiRunner is constructed.
     */
    constructor(agent: AgentName = 'claude', runner?: AiRunner) {
        this.runner = runner ?? new AiRunner();
        this.agent = agent;
    }

    async run(systemPrompt: string, userPrompt: string): Promise<string> {
        const result = await this.runner.runPromptCommand(this.agent, {
            input: userPrompt,
            systemPrompt,
        });
        // F5 (task 0127 R5): ts-ai-runner is fail-open by design (rejectOnError: false) — it
        // returns non-zero/null/signal statuses with partial stdout. A failed agent process
        // must never feed partial output into empirical scoring, so fail closed here.
        if (result.exitCode !== 0) {
            const where =
                result.exitCode === null
                    ? `terminated by signal ${result.signal ?? 'unknown'}`
                    : result.exitCode === undefined
                      ? 'missing status'
                      : `exit code ${String(result.exitCode)}`;
            const trimmed = (result.stderr ?? '').trim();
            const excerpt = trimmed.length > 500 ? `${trimmed.slice(0, 500)}…` : trimmed;
            throw new Error(`Replay backend: agent '${this.agent}' failed (${where}). stderr: ${excerpt || '(empty)'}`);
        }
        return result.stdout;
    }
}

/**
 * Build the replay backend for an empirical gate run.
 *
 * @param target    Superskill target whose agent shim should execute the replay.
 * @param injected  Optional backend used by deterministic tests/offline callers.
 * @returns         The injected backend, or a ts-ai-runner backend for `target`.
 */
export function createReplayBackend(target: Target, injected?: ReplayBackend): ReplayBackend {
    return injected ?? new TsAiRunnerBackend(TARGET_TO_AGENT_NAME[target]);
}

// ── Replay Functions ─────────────────────────────────────────────────────────

/** Result of replaying a single eval case. */
export interface ReplayCaseResult {
    /** Binary score (0.0 or 1.0). */
    hard: number;
    /** The raw agent output. */
    output: string;
    /** True when the backend cannot observe evidence required by the case (e.g. `tool_called`). */
    unsupported?: boolean;
    /** Explanation when `unsupported` is true. */
    unsupportedReason?: string;
}

/** Per-case outcome retained by `replaySplit`. */
export interface ReplaySplitCaseResult {
    /** Evaluation case identifier. */
    id: string;
    /** Binary score (0.0 or 1.0). */
    hard: number;
    /** The raw agent output. */
    output: string;
    /** True when the backend cannot observe evidence required by the case (e.g. `tool_called`). */
    unsupported?: boolean;
    /** Explanation when `unsupported` is true. */
    unsupportedReason?: string;
}

/** Result of replaying a split of eval cases. */
export interface ReplaySplitResult {
    /** Aggregate mean score over the split. */
    hard: number;
    /** Number of cases replayed. */
    n: number;
    /** Per-case outcomes in split order. */
    cases: ReplaySplitCaseResult[];
}

/** Baseline and candidate outcomes aligned by evaluation case ID. */
export interface AlignedReplayCase {
    /** Evaluation case identifier. */
    id: string;
    /** Baseline outcome for this case. */
    baseline: ReplaySplitCaseResult;
    /** Candidate outcome for this case. */
    candidate: ReplaySplitCaseResult;
}

/**
 * Run a single eval case against a candidate skill text and score the output.
 *
 * @param backend  The replay backend (mock or real).
 * @param skill    The candidate skill text (injected as system prompt).
 * @param ev       The eval case to replay.
 * @param toolsCalled  Optional tool names to make available to the rule judge.
 * @returns        The binary score and raw output.
 */
export async function replayCase(
    backend: ReplayBackend,
    skill: string,
    ev: EvalCase,
    toolsCalled?: string[],
): Promise<ReplayCaseResult> {
    // The mock backend extracts the case id from the prompt via [case:<id>] prefix
    const prompt = `[case:${ev.id}] ${ev.prompt}`;
    const normalized = normalizeReplayOutput(await backend.run(skill, prompt));
    const effectiveTools = normalized.toolsCalled ?? toolsCalled;

    if (ev.reference_kind === 'exact') {
        const hard = scoreExact(normalized.output, ev.reference as string);
        return { hard, output: normalized.output };
    }

    const judge = ev.reference as RuleJudge;
    if (requiresToolTrace(judge) && effectiveTools === undefined) {
        return {
            hard: 0,
            output: normalized.output,
            unsupported: true,
            unsupportedReason:
                'tool_called assertion requires an observed tool trace, but the replay backend is text-only (toolsCalled unavailable)',
        };
    }

    const hard = scoreRule(normalized.output, judge, effectiveTools);
    return { hard, output: normalized.output };
}

/**
 * Replay all cases in a given split and return the aggregate score.
 *
 * @param backend  The replay backend.
 * @param skill    The candidate skill text.
 * @param cases    All eval cases.
 * @param split    Which split to replay ('train' or 'holdout').
 * @param toolsCalled  Optional tool names for the rule judge.
 * @returns        Aggregate score and case count.
 */
export async function replaySplit(
    backend: ReplayBackend,
    skill: string,
    cases: EvalCase[],
    split: 'train' | 'holdout',
    toolsCalled?: string[],
): Promise<ReplaySplitResult> {
    const splitCases = cases.filter((c) => c.split === split);
    if (splitCases.length === 0) return { hard: 0.0, n: 0, cases: [] };

    const seen = new Set<string>();
    for (const c of splitCases) {
        if (seen.has(c.id)) {
            throw new Error(`Duplicate eval case id "${c.id}" in split "${split}".`);
        }
        seen.add(c.id);
    }

    const caseResults: ReplaySplitCaseResult[] = await Promise.all(
        splitCases.map(async (c) => {
            const r = await replayCase(backend, skill, c, toolsCalled);
            return {
                id: c.id,
                hard: r.hard,
                output: r.output,
                ...(r.unsupported ? { unsupported: true, unsupportedReason: r.unsupportedReason } : {}),
            };
        }),
    );
    const scores = caseResults.map((r) => r.hard);

    return { hard: aggregateHard(scores), n: splitCases.length, cases: caseResults };
}

/**
 * Align baseline and candidate split results by case ID.
 * Rejects duplicate IDs, missing cases, or mismatched case sets.
 *
 * @param baseline   Replayed baseline split result.
 * @param candidate  Replayed candidate split result.
 * @returns          Per-case pairs aligned in baseline order.
 */
export function alignReplaySplitCases(baseline: ReplaySplitResult, candidate: ReplaySplitResult): AlignedReplayCase[] {
    const baseById = new Map<string, ReplaySplitCaseResult>();
    for (const item of baseline.cases) {
        if (baseById.has(item.id)) {
            throw new Error(`Duplicate baseline outcome for eval case "${item.id}".`);
        }
        baseById.set(item.id, item);
    }

    const candById = new Map<string, ReplaySplitCaseResult>();
    for (const item of candidate.cases) {
        if (candById.has(item.id)) {
            throw new Error(`Duplicate candidate outcome for eval case "${item.id}".`);
        }
        candById.set(item.id, item);
    }

    if (baseById.size !== candById.size) {
        throw new Error(
            `Ambiguous replay split alignment: baseline has ${baseById.size} case(s), candidate has ${candById.size}.`,
        );
    }

    const aligned: AlignedReplayCase[] = [];
    for (const [id, baseItem] of baseById) {
        const candItem = candById.get(id);
        if (!candItem) {
            throw new Error(`Missing candidate outcome for eval case "${id}".`);
        }
        aligned.push({ id, baseline: baseItem, candidate: candItem });
    }
    return aligned;
}
