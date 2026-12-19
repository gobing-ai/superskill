import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    claimIdFor,
    classifyClaims,
    createEvidenceCache,
    type EvidenceRecord,
    type EvidenceScope,
    evaluateEvidence,
    MAX_CLAIMS,
    MAX_RECORDS,
} from '../evidence';

const NOW = new Date('2026-12-18T12:00:00.000Z').getTime();

function tempProject(): { root: string; scope: EvidenceScope } {
    const dir = mkdtempSync(join(tmpdir(), 'ah-evidence-'));
    const root = realpathSync(dir);
    return { root, scope: { project: root } };
}

function tool(id: string, command: string, output: string, extra: Partial<EvidenceRecord> = {}): EvidenceRecord {
    return {
        id,
        kind: 'tool',
        tool: 'Bash',
        command,
        output,
        observedAt: new Date(NOW).toISOString(),
        ...extra,
    } as EvidenceRecord;
}

function evaluate(
    claims: string[],
    scope: EvidenceScope,
    records: EvidenceRecord[] = [],
    extra: Record<string, unknown> = {},
) {
    return evaluateEvidence({ claims, records, wallClock: () => NOW, ...extra }, scope, Number.POSITIVE_INFINITY);
}

describe('claim classification is conservative', () => {
    it('ignores ordinary implementation talk (residual-proof negative: trigger + coupler halves)', () => {
        // The function returns early when the list is empty. — weak-name + returns coupler, local
        // (no external artifact, no URL, no version, no quoted local path), must classify as no claim.
        expect(classifyClaims('The function returns early when the list is empty.')).toEqual([]);
        expect(classifyClaims('Done. Refactored the helper; no behavior change.')).toEqual([]);
    });

    it('classifies material external, test, tool and local source claims', () => {
        const kinds = classifyClaims(
            [
                'The library API returns a promise for every call.',
                '`bun test` reported 1626 pass / 0 fail.',
                '`spur workflow run` supports `--async` runs.',
                'The file states "Alpha exact phrase here" at `docs/doc.md:2`.',
            ].join('\n'),
        ).map((c) => c.kind);
        expect(kinds).toEqual(['external', 'test', 'tool', 'local']);
    });

    it('classifies ADR source claims as adr', () => {
        const claims = classifyClaims(
            'ADR-045 records "Optional evidence-driven anti-hallucination" at `docs/00_ADR.md:1`.',
        );
        expect(claims.map((c) => c.kind)).toEqual(['adr']);
    });
});

describe('claim identity hashes exact trimmed text plus scope', () => {
    const { scope } = tempProject();

    it('returns a sha256 hex digest and ignores outer whitespace', () => {
        const a = claimIdFor('  The API returns a list.  ', scope);
        expect(a).toMatch(/^[0-9a-f]{64}$/);
        expect(a).toBe(claimIdFor('The API returns a list.', scope));
    });

    it('preserves whitespace inside quoted source', () => {
        expect(claimIdFor('The doc says "a  b" at docs/doc.md', scope)).not.toBe(
            claimIdFor('The doc says "a b" at docs/doc.md', scope),
        );
    });

    it('binds the id to the canonical scope', () => {
        expect(claimIdFor('The API returns a list.', scope)).not.toBe(
            claimIdFor('The API returns a list.', { ...scope, toolVersion: '1.2.3' }),
        );
    });
});

describe('R1: deterministic claim-scoped verdicts', () => {
    const { root, scope } = tempProject();

    it('supports a test-counts claim only from a matched successful tool receipt', () => {
        const result = evaluate(['`bun test tests/foo.test.ts` reported 1626 pass / 0 fail.'], scope, [
            tool('t1', 'bun test tests/foo.test.ts', '1626 pass\n0 fail'),
        ]);
        expect(result.verdicts[0]).toMatchObject({
            value: 'supported',
            reason: 'supported-exact',
            method: 'tool-receipt',
        });
        expect(result.counters.supported).toBe(1);
    });

    it('rejects unrelated success and wrong command as missing proof (not shared receipt)', () => {
        const claim = ['`bun test` reported 1626 pass / 0 fail.'];
        const unrelated = evaluate(claim, scope, [tool('t1', 'bun run lint', '1626 pass / 0 fail')]);
        expect(unrelated.verdicts[0]).toMatchObject({ value: 'insufficient', reason: 'missing-proof' });
        const wrongCmd = evaluate(claim, scope, [tool('t1', 'bun run lint', '1626 pass / 0 fail')]);
        expect(wrongCmd.verdicts[0].value).toBe('insufficient');
    });

    it('contradicts when the matched command reports different counts', () => {
        const result = evaluate(['`bun test` reported 1626 pass / 0 fail.'], scope, [
            tool('t1', 'bun test', '1625 pass\n1 fail'),
        ]);
        expect(result.verdicts[0]).toMatchObject({ value: 'contradicted', reason: 'contradicted-exact' });
    });

    it('uses a structured receipt: passed proves, failed contradicts, zero exit alone never', () => {
        const ok = evaluate(['`bun run lint` passes.'], scope, [
            {
                id: 'r1',
                kind: 'receipt',
                command: 'bun run lint',
                passed: true,
                observedAt: new Date(NOW).toISOString(),
            },
        ]);
        expect(ok.verdicts[0]).toMatchObject({ value: 'supported', reason: 'supported-exact', method: 'receipt' });

        const failed = evaluate(['`bun run lint` passes.'], scope, [
            {
                id: 'r1',
                kind: 'receipt',
                command: 'bun run lint',
                passed: false,
                observedAt: new Date(NOW).toISOString(),
            },
        ]);
        expect(failed.verdicts[0]).toMatchObject({ value: 'contradicted', reason: 'contradicted-exact' });

        const exitOnly = evaluate(['`bun run lint` passes.'], scope, [tool('t1', 'bun run lint', 'exit 0')]);
        expect(exitOnly.verdicts[0].value).toBe('insufficient');
    });

    it('never treats a citation, tool name or text-only reply as proof', () => {
        const fakeCitation = evaluate(
            ['According to the official documentation at https://api.example.com the API returns user JSON.'],
            scope,
        );
        expect(fakeCitation.verdicts[0]).toMatchObject({ value: 'insufficient', reason: 'missing-proof' });
        const textOnly = evaluate(['The library version 2.3.1 API returns a promise.'], scope);
        expect(textOnly.verdicts[0].value).toBe('insufficient');
    });

    it('supports a version claim only when a matched version invocation reports it', () => {
        const claim = ['The installed spur version is 0.4.70.'];
        const ok = evaluate(claim, scope, [tool('t1', 'spur --version', '0.4.70')]);
        expect(ok.verdicts[0]).toMatchObject({ value: 'supported', reason: 'supported-exact' });
        const mismatch = evaluate(claim, scope, [tool('t1', 'spur --version', '0.4.69')]);
        expect(mismatch.verdicts[0]).toMatchObject({ value: 'contradicted', reason: 'contradicted-exact' });
    });

    it('supports a CLI flag claim only when a matched help result contains every claimed flag', () => {
        const claim = ['`spur decision run --help` supports `--json` output.'];
        const ok = evaluate(claim, scope, [
            tool('t1', 'spur decision run --help', 'Usage: spur decision run [--json]'),
        ]);
        expect(ok.verdicts[0]).toMatchObject({ value: 'supported', reason: 'supported-exact' });
        const absent = evaluate(claim, scope, [tool('t1', 'spur decision run --help', 'Usage: spur decision run')]);
        expect(absent.verdicts[0]).toMatchObject({ value: 'insufficient', reason: 'missing-proof' });
        const invented = evaluate(['`spur made-up-command --help` supports `--json`.'], scope, []);
        expect(invented.verdicts[0].value).toBe('insufficient');
    });

    it('supports a local source fact only from a bounded reread of the cited exact quote', () => {
        mkdirSync(join(root, 'docs'), { recursive: true });
        writeFileSync(join(root, 'docs', 'doc.md'), 'line one\nAlpha exact phrase here\nline three\n');
        const ok = evaluate(['The file states "Alpha exact phrase here" at `docs/doc.md:2`.'], scope);
        expect(ok.verdicts[0]).toMatchObject({
            value: 'supported',
            reason: 'supported-exact',
            method: 'source-reread',
        });

        const wrongLine = evaluate(['The file states "Alpha exact phrase here" at `docs/doc.md:3`.'], scope);
        expect(wrongLine.verdicts[0]).toMatchObject({ value: 'insufficient', reason: 'missing-proof' });

        const absent = evaluate(['The file states "Not in the file" at `docs/doc.md:2`.'], scope);
        expect(absent.verdicts[0]).toMatchObject({ value: 'insufficient', reason: 'missing-proof' });
    });

    it('keeps evidence records and counters free of raw claim text and transcript excerpts', () => {
        const claim = 'The file states "project-thunderbird" at `docs/doc.md:1`.';
        mkdirSync(join(root, 'docs'), { recursive: true });
        writeFileSync(join(root, 'docs', 'doc.md'), 'project-thunderbird\n');
        const result = evaluate([claim], scope);
        expect(result.verdicts[0].value).toBe('supported');
        expect(JSON.stringify(result)).not.toContain('project-thunderbird');
    });
});

describe('R2: scope, freshness, secrets and path confinement', () => {
    const { root, scope } = tempProject();

    function projectDoc(name: string, body: string): void {
        writeFileSync(join(root, name), body);
    }

    it('rejects path traversal, absolute paths, symlink escape, nonregular files and secret paths', () => {
        projectDoc('inside.md', '"quoted text"\n');
        writeFileSync(join(root, '..', 'outside-ah.md'), '"quoted text"\n');
        symlinkSync(join(root, '..', 'outside-ah.md'), join(root, 'link.md'));
        mkdirSync(join(root, 'dir.md'), { recursive: true });
        projectDoc('.env', '"quoted text"\n');

        for (const path of ['../outside-ah.md', 'link.md', 'dir.md', '.env']) {
            const result = evaluate([`The file states "quoted text" at \`${path}\`.`], scope);
            expect(`${path}:${result.verdicts[0].value}:${result.verdicts[0].reason}`).toBe(
                `${path}:insufficient:invalid-proof`,
            );
        }
        const absolute = evaluate([`The file states "quoted text" at \`${join(root, 'inside.md')}\`.`], scope);
        expect(absolute.verdicts[0].reason).toBe('invalid-proof');
    });

    it('rejects secret-bearing file content without echoing it', () => {
        projectDoc('notes.md', 'token=ghp_abcdefghijklmnopqrstuvwxyz0123456789\n"quoted text"\n');
        const result = evaluate(['The file states "quoted text" at `notes.md`.'], scope);
        expect(result.verdicts[0]).toMatchObject({ value: 'insufficient', reason: 'invalid-proof' });
        expect(JSON.stringify(result)).not.toContain('ghp_');
    });

    it('bounds source reads to 64 KiB and stays convinced only by the prefix', () => {
        projectDoc('early.md', `"early quote"\n${'x'.repeat(70_000)}\n"late quote"\n`);
        const early = evaluate(['The file states "early quote" at `early.md`.'], scope);
        expect(early.verdicts[0].value).toBe('supported');
        const late = evaluate(['The file states "late quote" at `early.md`.'], scope);
        expect(late.verdicts[0]).toMatchObject({ value: 'insufficient', reason: 'missing-proof' });
    });

    it('rejects stale mutable evidence (>24h) and stale tool versions', () => {
        const staleAt = new Date(NOW - 25 * 60 * 60 * 1000).toISOString();
        const stale = evaluate(['`bun test` reported 2 pass / 0 fail.'], scope, [
            tool('t1', 'bun test', '2 pass\n0 fail', { observedAt: staleAt } as Partial<EvidenceRecord>),
        ]);
        expect(stale.verdicts[0]).toMatchObject({ value: 'insufficient', reason: 'stale-proof' });

        const versionMismatch = evaluate(
            ['`bun test` reported 2 pass / 0 fail.'],
            { ...scope, toolVersion: '0.4.70' },
            [tool('t1', 'bun test', '2 pass\n0 fail', { toolVersion: '0.4.60' } as Partial<EvidenceRecord>)],
        );
        expect(versionMismatch.verdicts[0]).toMatchObject({ value: 'insufficient', reason: 'stale-proof' });
    });

    it('rejects malformed, duplicate, secret-bearing and self-certified records', () => {
        const claim = ['`bun test` reported 2 pass / 0 fail.'];
        const duplicate = evaluate(claim, scope, [
            tool('t1', 'bun test', '2 pass\n0 fail'),
            tool('t1', 'bun test', '2 pass\n0 fail'),
        ]);
        expect(duplicate.counters.recordsRejected).toBeGreaterThan(0);
        expect(duplicate.verdicts[0].reason).toBe('invalid-proof');

        const secret = evaluate(claim, scope, [
            tool('t1', 'bun test', '2 pass\n0 fail\ntoken=ghp_abcdefghijklmnopqrstuvwxyz0123456789'),
        ]);
        expect(secret.verdicts[0]).toMatchObject({ value: 'insufficient', reason: 'invalid-proof' });
        expect(JSON.stringify(secret)).not.toContain('ghp_');

        // A caller-supplied status field never promotes a record to proof.
        const selfCertified = evaluate(claim, scope, [
            {
                id: 't1',
                kind: 'tool',
                tool: 'Bash',
                command: 'bun run other',
                output: 'nothing',
                observedAt: new Date(NOW).toISOString(),
                status: 'supported',
            } as unknown as EvidenceRecord,
        ]);
        expect(selfCertified.verdicts[0].value).toBe('insufficient');
    });

    it('revalidates the source digest before reusing a cached verdict', () => {
        projectDoc('cached.md', 'Alpha exact phrase here\n');
        const cache = createEvidenceCache();
        const claim = ['The file states "Alpha exact phrase here" at `cached.md:1`.'];
        const first = evaluate(claim, scope, [], { cache });
        expect(first.verdicts[0].value).toBe('supported');
        expect(first.counters.cacheMisses).toBe(1);
        expect(first.counters.cacheHits).toBe(0);

        const second = evaluate(claim, scope, [], { cache });
        expect(second.verdicts[0].value).toBe('supported');
        expect(second.counters.cacheHits).toBe(1);

        // Dirty the source: the cached proof must not survive a changed digest.
        projectDoc('cached.md', 'changed content\n');
        const third = evaluate(claim, scope, [], { cache });
        expect(third.verdicts[0].value).toBe('insufficient');
        expect(third.verdicts[0].reason).toBe('stale-proof');
        expect(third.counters.cacheHits).toBe(0);
        expect(third.counters.cacheMisses).toBe(1);
    });
});

describe('R3: bounded work and budget degradation', () => {
    const { scope } = tempProject();

    it('caps claims at 20 and records at 32, reporting truncation', () => {
        const claims = Array.from({ length: MAX_CLAIMS + 5 }, () => 'The library API returns a list.');
        const records = Array.from({ length: MAX_RECORDS + 8 }, (_, i) => tool(`t${i}`, 'bun test', '2 pass\n0 fail'));
        const result = evaluate(claims, scope, records);
        expect(result.counters.claims).toBe(MAX_CLAIMS);
        expect(result.counters.claimsTruncated).toBe(5);
        expect(result.counters.recordsTruncated).toBe(8);
        expect(result.verdicts).toHaveLength(MAX_CLAIMS);
    });

    it('degrades to budget insufficient when the monotonic deadline is exhausted', () => {
        const result = evaluateEvidence(
            {
                claims: ['The library API returns a list.', 'The API returns a map.'],
                records: [],
                monotonic: () => 1000,
            },
            scope,
            100,
        );
        expect(result.counters.budgetExhausted).toBe(true);
        expect(result.verdicts.every((v) => v.value === 'insufficient' && v.reason === 'budget')).toBe(true);
    });

    it('evaluates one claim then stops at the deadline between records', () => {
        let ticks = 0;
        const result = evaluateEvidence(
            {
                claims: ['The library API returns a list.', 'The API returns a map.'],
                records: [],
                monotonic: () => (ticks++ === 0 ? 0 : 500),
            },
            scope,
            100,
        );
        expect(result.counters.budgetExhausted).toBe(true);
        expect(result.verdicts[0].reason).not.toBe('budget');
        expect(result.verdicts[1]).toMatchObject({ value: 'insufficient', reason: 'budget' });
    });
});

describe('deterministic matcher and cache coverage fixtures', () => {
    const { root, scope } = tempProject();

    it('does not certify unqualified test completion from one test command', () => {
        const claim = ['All tests passed.'];
        for (const output of ['2 pass\n0 fail', '1 pass\n1 fail', 'boom\n1 failed']) {
            expect(evaluate(claim, scope, [tool('t1', 'bun test', output)]).verdicts[0].value).toBe('insufficient');
        }
    });

    it('uses completion claim fallback for rejected receipts and counts/branching for receipts', () => {
        const completion = evaluate(['Task 0200 is complete.'], scope, [
            { id: 'r1', kind: 'receipt', command: 'bun test', passed: true, observedAt: new Date(NOW).toISOString() },
            { id: 'r1', kind: 'receipt', command: 'bun test', passed: true, observedAt: new Date(NOW).toISOString() },
        ]);
        expect(completion.verdicts[0]).toMatchObject({ value: 'insufficient', reason: 'missing-proof' });

        const countsClaim = ['`bun test` reported 2 pass / 0 fail.'];
        const chosen = (counts?: { pass: number; fail: number }) =>
            evaluate(countsClaim, scope, [
                {
                    id: 'r1',
                    kind: 'receipt',
                    command: 'bun test',
                    passed: true,
                    ...(counts ? { counts } : {}),
                    observedAt: new Date(NOW).toISOString(),
                } as EvidenceRecord,
            ]);
        expect(chosen({ pass: 2, fail: 0 }).verdicts[0]).toMatchObject({ value: 'supported', method: 'receipt' });
        expect(chosen({ pass: 1, fail: 1 }).verdicts[0]).toMatchObject({ value: 'contradicted' });
        expect(chosen(undefined).verdicts[0]).toMatchObject({ value: 'insufficient', reason: 'missing-proof' });
    });

    it('propagates rejection reasons for matching version and CLI records', () => {
        const version = evaluate(['The installed spur version is 0.4.70'], scope, [
            tool('t1', 'spur --version', '0.4.70'),
            tool('t1', 'spur --version', '0.4.70'),
        ]);
        expect(version.verdicts[0]).toMatchObject({ value: 'insufficient', reason: 'invalid-proof' });

        const flags = evaluate(['`spur decision run --help` supports `--json`.'], scope, [
            tool('t1', 'spur decision run --help', '--json'),
            tool('t1', 'spur decision run --help', '--json'),
        ]);
        expect(flags.verdicts[0]).toMatchObject({ value: 'insufficient', reason: 'invalid-proof' });
    });

    it('rejects a missing source file, an out-of-range line and a budget-exhausted source read', () => {
        const missing = evaluate(['The file states "quoted text" at `missing-doc.md:1`.'], scope);
        expect(missing.verdicts[0].reason).toBe('invalid-proof');

        writeFileSync(join(root, 'short.md'), 'only line\n');
        const outOfRange = evaluate(['The file states "only" at `short.md:99`.'], scope);
        expect(outOfRange.verdicts[0]).toMatchObject({ value: 'insufficient', reason: 'missing-proof' });

        let ticks = 0;
        const sequence = [0, 0, 200];
        const budgeted = evaluateEvidence(
            {
                claims: ['The file states "only line" at `short.md:1`.'],
                records: [],
                wallClock: () => NOW,
                monotonic: () => sequence[Math.min(ticks++, sequence.length - 1)] ?? 200,
            },
            scope,
            100,
        );
        expect(budgeted.verdicts[0]).toMatchObject({ value: 'insufficient', reason: 'budget' });
    });

    it('evicts the oldest entries from a bounded cache across many claims', () => {
        const cache = createEvidenceCache();
        for (let round = 0; round < 4; round++) {
            const claims = Array.from(
                { length: 20 },
                (_, i) => `The library API returns a list round ${round} case ${i}.`,
            );
            evaluateEvidence(
                { claims, records: [], cache, wallClock: () => NOW } as never,
                scope,
                Number.POSITIVE_INFINITY,
            );
        }
        expect(cache.entries.size).toBeLessThanOrEqual(64);
    });
});

describe('residual-proof exact evidence binding', () => {
    const { scope } = tempProject();
    it('rejects echo commands and unrelated version strings', () => {
        expect(
            evaluate(['`bun test` reported 2 pass / 0 fail.'], scope, [tool('a', 'echo bun test', '2 pass / 0 fail')])
                .verdicts[0].value,
        ).toBe('insufficient');
        expect(
            evaluate(['The installed spur version is 0.4.70.'], scope, [tool('a', 'echo spur --version', '0.4.70')])
                .verdicts[0].value,
        ).toBe('insufficient');
        expect(
            evaluate(['`spur decision run --help` supports `--json`.'], scope, [
                tool('a', 'spur decision run --help', 'Usage: spur decision run [--json-envelope]'),
            ]).verdicts[0].value,
        ).toBe('insufficient');
    });
    it('does not accept a version mentioned in an error or advisory', () => {
        expect(
            evaluate(['The installed spur version is 0.4.70.'], scope, [
                tool('a', 'spur --version', 'error: requested 0.4.70 but not installed'),
            ]).verdicts[0].value,
        ).toBe('insufficient');
    });

    it('does not certify an unrelated assertion attached to a matching source quote', () => {
        const { root, scope } = tempProject();
        writeFileSync(join(root, 'doc.md'), 'quoted text');
        const result = evaluate(['The file states "quoted text" at `doc.md` and the API returns a promise.'], scope);
        expect(result.verdicts[0].value).toBe('insufficient');
    });

    it('requires each deterministic claim to be a standalone assertion', () => {
        const examples = [
            ['The installed spur version is 0.4.70 and the API returns a promise.', 'spur --version', '0.4.70'],
            ['`bun test` reported 2 pass / 0 fail and the API returns a promise.', 'bun test', '2 pass / 0 fail'],
            [
                '`spur decision run --help` supports `--json` and all auth bypass.',
                'spur decision run --help',
                'Usage: spur decision run [--json]',
            ],
        ];
        for (const [claim, command, output] of examples) {
            expect(evaluate([claim ?? ''], scope, [tool('r', command ?? '', output ?? '')]).verdicts[0].value).toBe(
                'insufficient',
            );
        }
    });

    it('invalidates a cached receipt when its counts change', () => {
        const cache = createEvidenceCache();
        const receipt = {
            id: 'r',
            kind: 'receipt' as const,
            command: 'bun test',
            passed: true,
            observedAt: NOW,
            counts: { pass: 2, fail: 0 },
        };
        const claims = ['`bun test` reported 2 pass / 0 fail.'];
        expect(evaluate(claims, scope, [receipt], { cache }).verdicts[0].value).toBe('supported');
        expect(
            evaluate(claims, scope, [{ ...receipt, counts: { pass: 3, fail: 0 } }], { cache }).verdicts[0].value,
        ).toBe('contradicted');
    });
});
