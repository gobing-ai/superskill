import { describe, expect, it } from 'bun:test';
import type { EvalCase } from '@gobing-ai/superskill-core';
import type { AiRunner } from '@gobing-ai/ts-ai-runner';
import {
    alignReplaySplitCases,
    createReplayBackend,
    MockReplayBackend,
    normalizeReplayOutput,
    type ReplayBackend,
    replayCase,
    replaySplit,
    TsAiRunnerBackend,
} from '../../src/operations/replay-runner';

// ── Fixtures ──────────────────────────────────────────────────────────────────

const exactCase: EvalCase = {
    id: 'greet-fr',
    split: 'train',
    prompt: 'Say hello in French',
    reference_kind: 'exact',
    reference: 'Bonjour',
};

const ruleCase: EvalCase = {
    id: 'color-check',
    split: 'holdout',
    prompt: 'List colors',
    reference_kind: 'rule',
    reference: {
        checks: [
            { op: 'contains', arg: 'red' },
            { op: 'not_contains', arg: 'purple' },
        ],
    },
};

const allCases: EvalCase[] = [
    exactCase,
    { ...exactCase, id: 'greet-es', split: 'holdout', reference: 'Hola' },
    ruleCase,
    {
        id: 'greet-jp',
        split: 'train',
        prompt: 'Say hello in Japanese',
        reference_kind: 'exact',
        reference: 'Konnichiwa',
    },
];

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('MockReplayBackend', () => {
    it('returns scripted output for a known case id', async () => {
        const backend = new MockReplayBackend({ 'greet-fr': 'Bonjour' });
        const result = await backend.run('skill text', '[case:greet-fr] Say hello');
        expect(result).toBe('Bonjour');
    });

    it('returns a default message for unknown case id', async () => {
        const backend = new MockReplayBackend({});
        const result = await backend.run('skill text', '[case:unknown] Test');
        expect(result).toContain('mock: no output');
    });

    it('handles prompt without case prefix (uses raw prompt)', async () => {
        const backend = new MockReplayBackend({ 'bare prompt': 'got it' });
        const result = await backend.run('skill text', 'bare prompt');
        expect(result).toBe('got it');
    });
});

describe('replayCase', () => {
    it('scores exact match 1.0 when output matches reference', async () => {
        const backend = new MockReplayBackend({ 'greet-fr': 'Bonjour' });
        const result = await replayCase(backend, 'skill text', exactCase);
        expect(result.hard).toBe(1.0);
        expect(result.output).toBe('Bonjour');
    });

    it('scores exact match 0.0 when output differs', async () => {
        const backend = new MockReplayBackend({ 'greet-fr': 'Guten Tag' });
        const result = await replayCase(backend, 'skill text', exactCase);
        expect(result.hard).toBe(0.0);
    });

    it('scores rule match 1.0 when all checks pass', async () => {
        const backend = new MockReplayBackend({ 'color-check': 'red blue green' });
        const result = await replayCase(backend, 'skill text', ruleCase);
        expect(result.hard).toBe(1.0);
    });

    it('scores rule match 0.0 when a check fails', async () => {
        const backend = new MockReplayBackend({ 'color-check': 'red purple green' });
        const result = await replayCase(backend, 'skill text', ruleCase);
        expect(result.hard).toBe(0.0);
    });

    it('prefixes prompt with [case:<id>] for mock extraction', async () => {
        // We spy to verify the prefix is added — the mock extracts it
        const backend = new MockReplayBackend({ 'greet-fr': 'Bonjour' });
        const result = await replayCase(backend, 'skill text', exactCase);
        // The mock returns the output matching greet-fr, which proves
        // the prefix was correctly extracted
        expect(result.output).toBe('Bonjour');
    });
});

describe('replaySplit', () => {
    it('replays only holdout cases', async () => {
        const backend = new MockReplayBackend({
            'greet-es': 'Hola',
            'color-check': 'red blue green',
        });
        const result = await replaySplit(backend, 'skill text', allCases, 'holdout');
        expect(result.n).toBe(2);
    });

    it('replays only train cases', async () => {
        const backend = new MockReplayBackend({
            'greet-fr': 'Bonjour',
            'greet-jp': 'Konnichiwa',
        });
        const result = await replaySplit(backend, 'skill text', allCases, 'train');
        expect(result.n).toBe(2);
    });

    it('returns 0.0 hard for empty split', async () => {
        const backend = new MockReplayBackend({});
        const result = await replaySplit(backend, 'skill text', [], 'holdout');
        expect(result.hard).toBe(0.0);
        expect(result.n).toBe(0);
    });

    it('aggregates scores correctly', async () => {
        const backend = new MockReplayBackend({
            'greet-es': 'Hola', // matches
            'color-check': 'wrong output', // fails rule check
        });
        const result = await replaySplit(backend, 'skill text', allCases, 'holdout');
        expect(result.hard).toBe(0.5); // 1 match, 1 fail → 0.5
    });

    it('returns 1.0 when all cases match', async () => {
        const backend = new MockReplayBackend({
            'greet-es': 'Hola',
            'color-check': 'red blue green',
        });
        const result = await replaySplit(backend, 'skill text', allCases, 'holdout');
        expect(result.hard).toBe(1.0);
        expect(result.cases).toEqual([
            { id: 'greet-es', hard: 1.0, output: 'Hola' },
            { id: 'color-check', hard: 1.0, output: 'red blue green' },
        ]);
    });

    it('rejects duplicate case ids in the same split', async () => {
        const backend = new MockReplayBackend({ 'greet-es': 'Hola' });
        const dupCases: EvalCase[] = [
            { ...exactCase, id: 'greet-es', split: 'holdout', reference: 'Hola' },
            { ...exactCase, id: 'greet-es', split: 'holdout', reference: 'Hola' },
        ];
        await expect(replaySplit(backend, 'skill text', dupCases, 'holdout')).rejects.toThrow(
            'Duplicate eval case id "greet-es"',
        );
    });
});

describe('alignReplaySplitCases', () => {
    it('aligns baseline and candidate outcomes by case id', () => {
        const aligned = alignReplaySplitCases(
            {
                hard: 1,
                n: 2,
                cases: [
                    { id: 'a', hard: 1, output: 'ok' },
                    { id: 'b', hard: 1, output: 'ok' },
                ],
            },
            {
                hard: 0.5,
                n: 2,
                cases: [
                    { id: 'b', hard: 0, output: 'bad' },
                    { id: 'a', hard: 1, output: 'ok' },
                ],
            },
        );
        expect(aligned.map((c) => ({ id: c.id, base: c.baseline.hard, cand: c.candidate.hard }))).toEqual([
            { id: 'a', base: 1, cand: 1 },
            { id: 'b', base: 1, cand: 0 },
        ]);
    });

    it('rejects ambiguous or mismatched case id mappings', () => {
        expect(() =>
            alignReplaySplitCases(
                { hard: 1, n: 1, cases: [{ id: 'a', hard: 1, output: 'ok' }] },
                { hard: 1, n: 1, cases: [{ id: 'b', hard: 1, output: 'ok' }] },
            ),
        ).toThrow('Missing candidate outcome for eval case "a"');
    });
});

// ── TsAiRunnerBackend (DI seam) ────────────────────────────────────────────

/** Minimal stub matching the `PromptRunner` signature (F5 extends it with `signal`). */
interface RunnerStub {
    runPromptCommand(
        agent: string,
        opts: { input: string; systemPrompt: string },
    ): Promise<{
        exitCode?: number | null;
        stdout: string;
        stderr: string;
        signal?: string;
        durationMs: number;
    }>;
}

describe('TsAiRunnerBackend', () => {
    it('delegates to the injected runner and returns stdout', async () => {
        const stubRunner: RunnerStub = {
            runPromptCommand: async (_agent, opts) => ({
                exitCode: 0,
                stdout: `[system: ${opts.systemPrompt}] output for: ${opts.input}`,
                stderr: '',
                durationMs: 5,
            }),
        };
        const backend = new TsAiRunnerBackend('claude', stubRunner as unknown as AiRunner);

        const result = await backend.run('skill text', 'test prompt');
        expect(result).toBe('[system: skill text] output for: test prompt');
    });

    // F5 (task 0127 R5): ts-ai-runner is fail-open by design, so the adapter must fail
    // closed for every non-success exit shape — a failed agent process must never feed
    // partial stdout into empirical scoring.
    it('fails closed with the agent name and stderr excerpt on a non-zero exit', async () => {
        const stubRunner: RunnerStub = {
            runPromptCommand: async () => ({
                exitCode: 2,
                stdout: 'partial output',
                stderr: 'boom',
                durationMs: 5,
            }),
        };
        const backend = new TsAiRunnerBackend('claude', stubRunner as unknown as AiRunner);
        await expect(backend.run('skill text', 'test prompt')).rejects.toThrow(
            "Replay backend: agent 'claude' failed (exit code 2). stderr: boom",
        );
    });

    it('fails closed reporting the terminating signal on a null exit code', async () => {
        const stubRunner: RunnerStub = {
            runPromptCommand: async () => ({
                exitCode: null,
                stdout: '',
                stderr: 'killed',
                signal: 'SIGTERM',
                durationMs: 5,
            }),
        };
        const backend = new TsAiRunnerBackend('codex', stubRunner as unknown as AiRunner);
        await expect(backend.run('skill text', 'test prompt')).rejects.toThrow(
            "Replay backend: agent 'codex' failed (terminated by signal SIGTERM)",
        );
    });

    it('fails closed on a missing status before scoring plausible stdout', async () => {
        const stubRunner: RunnerStub = {
            runPromptCommand: async () => ({
                stdout: 'looks valid',
                stderr: 'no status',
                durationMs: 5,
            }),
        };
        const backend = new TsAiRunnerBackend('claude', stubRunner as unknown as AiRunner);
        await expect(backend.run('skill text', 'test prompt')).rejects.toThrow(
            "Replay backend: agent 'claude' failed (missing status). stderr: no status",
        );
    });

    it('truncates long stderr excerpts to 500 characters', async () => {
        const stubRunner: RunnerStub = {
            runPromptCommand: async () => ({
                exitCode: 1,
                stdout: '',
                stderr: 'x'.repeat(600),
                durationMs: 5,
            }),
        };
        const backend = new TsAiRunnerBackend('claude', stubRunner as unknown as AiRunner);
        await expect(backend.run('skill text', 'test prompt')).rejects.toThrow(/stderr: x{500}…$/);
    });
});

describe('createReplayBackend', () => {
    it('uses an injected backend when provided', () => {
        const injected = new MockReplayBackend({ 'case-1': 'ok' });
        expect(createReplayBackend('claude', injected)).toBe(injected);
    });

    it('creates a ts-ai-runner backend for the requested target by default', () => {
        expect(createReplayBackend('codex')).toBeInstanceOf(TsAiRunnerBackend);
    });
});

describe('ReplayOutput and tool_called trace qualification (task 0179)', () => {
    const toolCase: EvalCase = {
        id: 'tool-check',
        split: 'holdout',
        prompt: 'Read the file and summarize',
        reference_kind: 'rule',
        reference: {
            checks: [
                { op: 'contains', arg: 'done' },
                { op: 'tool_called', arg: 'Read' },
            ],
        },
    };

    it('normalizeReplayOutput wraps string outputs without toolsCalled and preserves structured outputs', () => {
        expect(normalizeReplayOutput('hello')).toEqual({ output: 'hello' });
        expect(normalizeReplayOutput({ output: 'hello', toolsCalled: [] })).toEqual({
            output: 'hello',
            toolsCalled: [],
        });
    });

    it('marks tool_called case as unsupported on a text-only MockReplayBackend', async () => {
        const backend = new MockReplayBackend({ 'tool-check': 'done (Read was called)' });
        const result = await replayCase(backend, 'skill text', toolCase);
        expect(result.unsupported).toBe(true);
        expect(result.hard).toBe(0);
        expect(result.unsupportedReason).toContain('text-only');
    });

    it('rejects tool_called case on TsAiRunnerBackend even when stdout claims the tool ran', async () => {
        const stubRunner: RunnerStub = {
            runPromptCommand: async () => ({
                exitCode: 0,
                stdout: 'done — invoked tool_called Read successfully',
                stderr: '',
                durationMs: 5,
            }),
        };
        const backend = new TsAiRunnerBackend('claude', stubRunner as unknown as AiRunner);
        const result = await replayCase(backend, 'skill text', toolCase);
        expect(result.unsupported).toBe(true);
        expect(result.hard).toBe(0);
    });

    it('distinguishes observed empty toolsCalled ([]) from unsupported (undefined)', async () => {
        const observedEmptyBackend: ReplayBackend = {
            run: async () => ({ output: 'done', toolsCalled: [] }),
        };
        const result = await replayCase(observedEmptyBackend, 'skill text', toolCase);
        expect(result.unsupported).toBeUndefined();
        expect(result.hard).toBe(0);
    });

    it('passes tool_called case when trace-capable backend observes the required tool', async () => {
        const traceBackend: ReplayBackend = {
            run: async () => ({ output: 'done', toolsCalled: ['Read'] }),
        };
        const splitResult = await replaySplit(traceBackend, 'skill text', [toolCase], 'holdout');
        expect(splitResult.hard).toBe(1.0);
        expect(splitResult.cases[0]?.unsupported).toBeUndefined();
    });
});
