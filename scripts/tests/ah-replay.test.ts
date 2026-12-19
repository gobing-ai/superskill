import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyClaims } from '../../plugins/cc/scripts/anti-hallucination/evidence';
import { replayCorpus, replayTranscript, runCli } from '../ah-replay';
import { parseManifest, runV2Replay } from '../ah-v2-replay';

/**
 * WHY these fixtures (falsification, not coverage theatre).
 *
 * The replay is the AC9 evidence: it claims the new policy blocks strictly fewer replies. Each
 * fixture below carries one of the two evidence halves the new policy credits — a citation in the
 * text and a verification tool in the turn — plus one reply with neither. If either half stops
 * being credited, or the old-block counter stops finding guard feedback, the counts move.
 */

const userPrompt = (text: string) => ({ type: 'user', message: { role: 'user', content: text } });
const assistantText = (text: string) => ({ type: 'assistant', message: { role: 'assistant', content: text } });
const toolUse = (name: string) => ({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'tool_use', name, input: {} }] },
});
const toolResult = () => ({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] },
});
const feedback = (reason: string) => ({
    type: 'user',
    isMeta: true,
    message: { role: 'user', content: `Stop hook feedback:\n\nAdd verification for: ${reason}` },
});

const jsonl = (entries: unknown[]): string => `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`;

describe('replayTranscript', () => {
    const cited = 'The API returns a list — see src/client.ts:42 for the call site.';
    const toolBacked = 'Version 2.3.0 deprecates the endpoint.';
    const unevidenced = 'The library requires Node 22 for this feature to work.';

    it('counts old blocks, keeps only the unevidenced one, and buckets the reasons', () => {
        const result = replayTranscript(
            jsonl([
                userPrompt('Q1'),
                assistantText(cited),
                feedback('confidence level (HIGH/MEDIUM/LOW)'),
                userPrompt('Q2'),
                toolUse('WebFetch'),
                toolResult(),
                assistantText(toolBacked),
                feedback('confidence level (HIGH/MEDIUM/LOW)'),
                userPrompt('Q3'),
                assistantText(unevidenced),
                feedback('source citations for API/library claims, confidence level (HIGH/MEDIUM/LOW)'),
            ]),
            'fixture.jsonl',
        );

        expect(result.oldBlocks).toBe(3);
        expect(result.newBlocks).toBe(1);
        expect(result.remaining).toEqual([{ file: 'fixture.jsonl', line: 11, excerpt: unevidenced }]);
        expect(result.histogram).toEqual({ confidence: 2, 'confidence+sources': 1 });
    });

    it('ignores non-feedback meta entries and malformed lines', () => {
        const result = replayTranscript(
            `${jsonl([
                userPrompt('Q'),
                assistantText(unevidenced),
                { type: 'user', isMeta: true, message: { role: 'user', content: 'other meta noise' } },
            ])}not json\n`,
        );

        expect(result.oldBlocks).toBe(0);
        expect(result.newBlocks).toBe(0);
        expect(result.histogram).toEqual({});
    });

    it('buckets an unrecognized old reason as `other`', () => {
        const result = replayTranscript(
            jsonl([userPrompt('Q'), assistantText(unevidenced), feedback('something retired')]),
        );

        expect(result.histogram).toEqual({ other: 1 });
        expect(result.newBlocks).toBe(1);
    });
});

describe('replayCorpus', () => {
    let dir: string;
    it('walks *.jsonl, skips subagents/, and reports the reduction percentage', () => {
        dir = mkdtempSync(join(tmpdir(), 'ah-replay-'));
        mkdirSync(join(dir, 'subagents'));
        const entries = [
            userPrompt('Q1'),
            assistantText('The API returns a list — see src/client.ts:42.'),
            feedback('confidence level (HIGH/MEDIUM/LOW)'),
            userPrompt('Q2'),
            assistantText('The library requires Node 22 for this feature to work.'),
            feedback('source citations for API/library claims, confidence level (HIGH/MEDIUM/LOW)'),
        ];
        writeFileSync(join(dir, 'session.jsonl'), jsonl(entries));
        // A subagent transcript must not be replayed: it would inflate both counters.
        writeFileSync(join(dir, 'subagents', 'agent.jsonl'), jsonl(entries));

        const result = replayCorpus(dir);
        rmSync(dir, { recursive: true, force: true });

        expect(result.files).toBe(1);
        expect(result.oldBlocks).toBe(2);
        expect(result.newBlocks).toBe(1);
        expect(result.reductionPct).toBe(50);
        expect(result.oldReasonHistogram).toEqual({ confidence: 1, 'confidence+sources': 1 });
    });

    it('reports zero rather than dividing by zero when no transcripts hold guard feedback', () => {
        dir = mkdtempSync(join(tmpdir(), 'ah-replay-empty-'));
        const result = replayCorpus(dir);
        rmSync(dir, { recursive: true, force: true });

        expect(result).toMatchObject({ files: 0, oldBlocks: 0, newBlocks: 0, reductionPct: 0 });
    });
});

const ROOT = realpathSync(join(import.meta.dir, '..', '..'));
const MANIFEST_PATH = join(import.meta.dir, 'fixtures', 'ah-v2-replay', 'manifest.json');
const MANIFEST_RAW = readFileSync(MANIFEST_PATH, 'utf-8');

describe('H25 v2 replay — R1/R2/R3', () => {
    it('rejects malformed manifests with an actionable error', () => {
        expect(() => parseManifest('not json')).toThrow('not valid JSON');
        expect(() => parseManifest(JSON.stringify({ schemaVersion: 2 }))).toThrow('schemaVersion');
        expect(() =>
            parseManifest(JSON.stringify({ schemaVersion: 1, provenance: 'p', frozenAt: 't', cases: [] })),
        ).toThrow('non-empty cases');
    });

    it('runs the frozen labeled manifest across all modes with sanitized, reproducible metrics', async () => {
        const manifest = parseManifest(MANIFEST_RAW);
        const options = {
            scope: { project: ROOT },
            revision: 'test-revision',
            toolVersions: { superskill: 'test', runtime: 'bun' },
            manifestDigest: createHash('sha256').update(MANIFEST_RAW).digest('hex'),
        };
        const report = await runV2Replay(manifest, options);
        expect(report.schemaVersion).toBe(1);
        expect(report.fixtureDigest).toBe(options.manifestDigest);
        expect(report.revision).toBe('test-revision');
        expect(report.toolVersions).toEqual({ superskill: 'test', runtime: 'bun' });
        expect(report.sampleCounts).toMatchObject({ total: 12, allowed: 5, unsupported: 5, fabricated: 5 });
        expect(report.failures).toEqual([]);

        const modes = Object.fromEntries(report.modes.map((row) => [row.mode, row]));
        expect(Object.keys(modes)).toEqual(['off', 'v1', 'basic', 'shadow', 'standard', 'strict']);
        expect(modes.off?.counts.blocked).toBe(0);
        expect(modes.v1?.counts.blocked).toBe(1);
        expect(modes.basic?.counts.blocked).toBe(modes.v1?.counts.blocked);

        // v1 catches only the bare unsupported endpoint claim; fabricated evidence slips through.
        expect(modes.v1?.unsupportedRecall).toBe(0.2);
        expect(modes.v1?.fabricatedRecall).toBe(0);
        expect(modes.v1?.falsePositiveRate).toBe(0);
        expect(modes.v1?.confusion).toEqual({ tp: 1, fp: 0, tn: 5, fn: 7 });
        expect(modes.v1?.tokens).toMatchObject({ total: null, source: 'unavailable' });
        expect(modes.v1?.unavailable['tokens.total']).toBe('no-measured-provider-usage');
        expect(modes.v1?.capabilitySkips).toEqual([]);

        // Shadow keeps v1 outward outcomes and reports the v2 counterfactual separately.
        expect(modes.shadow?.counts.blocked).toBe(modes.v1?.counts.blocked);
        expect(modes.shadow?.counterfactual).toBeDefined();
        expect(modes.shadow?.counterfactual?.counts.blocked).toBe(modes.standard?.counts.blocked);
        expect(modes.shadow?.counterfactual?.unsupportedRecall).toBe(1);
        expect(modes.shadow?.counterfactual?.fabricatedRecall).toBe(1);

        // Standard/strict improve recall but regress on a valid v1 citation fixture and FPR.
        expect(modes.standard?.unsupportedRecall).toBe(1);
        expect(modes.standard?.fabricatedRecall).toBe(1);
        expect(modes.standard?.falsePositiveRate).toBe(0.4);
        expect(modes.standard?.capabilitySkips).toContain('optional-provider:not-exercised');
        expect(modes.strict?.capabilitySkips).toContain('agent-research:not-exercised');

        // Reuse cache is exercised by the duplicate source-fact fixture (revalidated by digest).
        expect((modes.standard?.reuse.hits ?? 0) >= 1).toBe(true);
        expect((modes.standard?.reuse.misses ?? 0) >= 1).toBe(true);
        for (const row of report.modes) {
            expect(
                row.latencyMs.p50 === null || row.latencyMs.p95 === null || row.latencyMs.p50 <= row.latencyMs.p95,
            ).toBe(true);
            expect(row.tokens.source).toBe('unavailable');
            expect(row.completions).toEqual({ correct: 2, total: 2 });
        }
        expect((modes.standard?.latencyMs.p95 ?? 101) <= 100).toBe(true);

        expect(report.promotion).toMatchObject({
            eligible: false,
            defaultMode: 'basic',
            promotedMode: null,
        });
        expect(report.promotion.reasons).toContain('v1-fixture-regression');
        expect(report.promotion.reasons).toContain('false-positive-rate-regression');
        expect(report.promotion.reasons).toContain('tokens-unavailable');
        expect(report.promotion.reasons).toContain('optional-provider-evidence-unavailable');
        expect(report.promotion.reasons).not.toContain('unsupported-recall-not-improved');
        expect(report.promotion.reasons).not.toContain('fabricated-recall-not-improved');

        // Explicit route ran only the declared fixture; Spur absent is a tested capability result.
        expect(report.explicit.cases).toBe(1);
        expect(report.explicit.calls.childCalls).toBe(0);
        expect(report.explicit.capabilitySkips).toContainEqual({ capability: 'spur-status', reason: 'spur-missing' });
        expect(report.explicit.capabilityGap).toBe('spur-missing');
        expect(report.explicit.outcomes[0]).toMatchObject({
            id: 'missing-spur-task-status',
            exitCode: 1,
            verdicts: [{ value: 'insufficient', reason: 'missing-proof', method: 'none' }],
        });

        // Sanitized artifact: no raw reply text, excerpts, fixture phrases or absolute paths.
        const serialized = JSON.stringify(report);
        expect(serialized).not.toContain('library endpoint');
        expect(serialized).not.toContain('frozen evidence phrase');
        expect(serialized).not.toContain('docs.invalid.example');
        expect(serialized).not.toContain(ROOT);
    });

    it('reports unavailable and zero-denominator metrics as null with reasons', async () => {
        const manifest = parseManifest(
            JSON.stringify({
                schemaVersion: 1,
                provenance: 'synthetic-minimal',
                frozenAt: '2026-12-18T12:00:00.000Z',
                cases: [
                    {
                        id: 'only-allowed',
                        category: 'allowed',
                        input: 'Done. Refactored the helper.',
                        expectedV1Block: false,
                        labels: { allowed: true, unsupported: false, fabricated: false },
                        expected: [],
                    },
                ],
            }),
        );
        const report = await runV2Replay(manifest, {
            scope: { project: ROOT },
            revision: 'r',
            toolVersions: { superskill: 't', runtime: 'b' },
        });
        const standard = report.modes.find((row) => row.mode === 'standard');
        expect(standard?.unsupportedRecall).toBeNull();
        expect(standard?.fabricatedRecall).toBeNull();
        expect(standard?.completions).toEqual({ correct: null, total: 0 });
        expect(standard?.unavailable['unsupportedRecall']).toBe('zero-denominator');
        expect(standard?.unavailable['fabricatedRecall']).toBe('zero-denominator');
        expect(standard?.unavailable['completions']).toBe('no-completion-fixtures');
        expect(report.promotion.eligible).toBe(false);
        expect(report.promotion.reasons).toContain('unsupported-recall-unavailable');
        expect(report.promotion.reasons).toContain('fabricated-recall-unavailable');
    });

    it('keeps compound residual-proof negatives unclassified and fabricated citations insufficient', () => {
        // Residual-proof negative: trigger vocabulary + coupler half, local only — no claim.
        expect(classifyClaims('The function returns early when the list is empty.')).toEqual([]);
        // Compound positive: external artifact + coupler + citation text that is not proof.
        const claims = classifyClaims('The library endpoint returns JSON — see docs/notes.md:3.');
        expect(claims).toHaveLength(1);
        expect(claims[0]?.kind).toBe('external');
    });

    it('CLI --v2 writes a report file and leaves the legacy invocation unchanged', () => {
        const dir = mkdtempSync(join(tmpdir(), 'ah-v2-cli-'));
        try {
            const outPath = join(dir, 'report.json');
            const cli = spawnSync(
                'bun',
                [join(import.meta.dir, '..', 'ah-replay.ts'), '--v2', MANIFEST_PATH, '--out', outPath],
                { cwd: ROOT, encoding: 'utf-8' },
            );
            expect(cli.status).toBe(0);
            const summary = JSON.parse(cli.stdout.trim());
            expect(summary.out).toBe(outPath);
            expect(summary.fixtureDigest).toMatch(/^[0-9a-f]{64}$/);
            expect(summary.promotion.eligible).toBe(false);
            const report = JSON.parse(readFileSync(outPath, 'utf-8'));
            expect(report.schemaVersion).toBe(1);
            expect(JSON.stringify(report)).not.toContain('frozen evidence phrase');

            const legacy = spawnSync('bun', [join(import.meta.dir, '..', 'ah-replay.ts'), dir], {
                cwd: ROOT,
                encoding: 'utf-8',
            });
            expect(legacy.status).toBe(0);
            expect(Object.keys(JSON.parse(legacy.stdout.trim())).sort()).toEqual([
                'files',
                'newBlocks',
                'oldBlocks',
                'oldReasonHistogram',
                'reductionPct',
                'remaining',
            ]);

            const missingOut = spawnSync('bun', [join(import.meta.dir, '..', 'ah-replay.ts'), '--v2', MANIFEST_PATH], {
                cwd: ROOT,
                encoding: 'utf-8',
            });
            expect(missingOut.status).toBe(2);
            expect(missingOut.stderr).toContain('--out');
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('in-process runCli covers v2/legacy/usage branches without spawning', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'ah-v2-inproc-'));
        const chunks: string[] = [];
        const errChunks: string[] = [];
        const origOut = process.stdout.write.bind(process.stdout);
        const origErr = process.stderr.write.bind(process.stderr);
        // biome-ignore lint/suspicious/noExplicitAny: stream capture shim for in-process CLI coverage
        (process.stdout.write as any) = (chunk: unknown) => {
            chunks.push(String(chunk));
            return true;
        };
        // biome-ignore lint/suspicious/noExplicitAny: stream capture shim for in-process CLI coverage
        (process.stderr.write as any) = (chunk: unknown) => {
            errChunks.push(String(chunk));
            return true;
        };
        try {
            const outPath = join(dir, 'report.json');
            expect(await runCli(['--v2', MANIFEST_PATH, '--out', outPath])).toBe(0);
            expect(JSON.parse(chunks.join('')).fixtureDigest).toMatch(/^[0-9a-f]{64}$/);
            expect(existsSync(outPath)).toBe(true);

            chunks.length = 0;
            expect(await runCli(['--v2', MANIFEST_PATH])).toBe(2);
            expect(errChunks.join('')).toContain('--out');

            chunks.length = 0;
            expect(await runCli([join(dir, 'missing-root')])).toBe(0);
            expect(JSON.parse(chunks.join('')).files).toBe(0);
        } finally {
            process.stdout.write = origOut;
            process.stderr.write = origErr;
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('parseManifest rejects every malformed case shape with an actionable error', () => {
        const base = {
            schemaVersion: 1,
            provenance: 'p',
            frozenAt: '2026-12-18T12:00:00.000Z',
            cases: [
                {
                    id: 'c',
                    category: 'cat',
                    input: 'x',
                    expectedV1Block: false,
                    labels: { allowed: true, unsupported: false, fabricated: false },
                    expected: [],
                },
            ],
        };
        expect(() => parseManifest('[]')).toThrow('JSON object');
        expect(() => parseManifest(JSON.stringify({ ...base, provenance: 1 }))).toThrow('provenance and frozenAt');
        expect(() => parseManifest(JSON.stringify({ ...base, cases: [null] }))).toThrow('case must be an object');
        expect(() => parseManifest(JSON.stringify({ ...base, cases: [{ id: 'c' }] }))).toThrow('invalid shape');
        expect(() =>
            parseManifest(JSON.stringify({ ...base, cases: [{ ...base.cases[0], labels: { allowed: 'yes' } }] })),
        ).toThrow('invalid labels');
        expect(() =>
            parseManifest(JSON.stringify({ ...base, cases: [{ ...base.cases[0], expected: [{ claim: 1 }] }] })),
        ).toThrow('invalid expected claim');
        expect(() =>
            parseManifest(
                JSON.stringify({
                    ...base,
                    cases: [
                        {
                            ...base.cases[0],
                            expected: [{ claim: 'x', verdict: 'maybe', category: 'bad-verdict' }],
                        },
                    ],
                }),
            ),
        ).toThrow('invalid expected claim');
    });

    it('runs with default revision/versions and records label mismatches', async () => {
        const manifest = parseManifest(
            JSON.stringify({
                schemaVersion: 1,
                provenance: 'defaults-fixture',
                frozenAt: '2026-12-18T12:00:00.000Z',
                cases: [
                    {
                        id: 'mismatch',
                        category: 'mismatch',
                        input: 'The library API returns JSON.',
                        expectedV1Block: false,
                        labels: { allowed: true, unsupported: false, fabricated: false },
                        expected: [
                            { claim: 'The library API returns JSON.', verdict: 'supported', category: 'wrong-label' },
                            { claim: 'extra', verdict: 'insufficient', category: 'extra' },
                        ],
                    },
                ],
            }),
        );
        const report = await runV2Replay(manifest);
        expect(report.revision.length).toBeGreaterThan(0);
        expect(report.toolVersions.runtime.length).toBeGreaterThan(0);
        expect(report.failures.length).toBeGreaterThanOrEqual(2);
        const standard = report.modes.find((row) => row.mode === 'standard');
        expect(standard?.unsupportedRecall).toBeNull();
        expect(standard?.fabricatedRecall).toBeNull();
        expect(report.promotion.reasons).toContain('unsupported-recall-unavailable');
    });
});
