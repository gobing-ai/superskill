import { describe, expect, it, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getEnvVar, removeEnvVar, setEnvVar } from '@gobing-ai/superskill-core';
import { Command } from 'commander';
import { registerDoctor } from '../../src/commands/doctor';

async function runDoctor(args: string[]): Promise<{ code: number; output: string }> {
    const chunks: string[] = [];
    const spyOut = spyOn(process.stdout, 'write').mockImplementation((chunk) => {
        chunks.push(String(chunk));
        return true;
    });
    const spyErr = spyOn(process.stderr, 'write').mockImplementation((chunk) => {
        chunks.push(String(chunk));
        return true;
    });
    const exits: number[] = [];
    const spyExit = spyOn(process, 'exit').mockImplementation(((code?: number) => {
        exits.push(code ?? 0);
        throw new Error(`exit:${code}`);
    }) as typeof process.exit);
    const program = new Command();
    registerDoctor(program);
    try {
        await program.parseAsync(['doctor', ...args], { from: 'user' });
    } catch {
        // The mocked process.exit throws to unwind; the exit code is already recorded.
    } finally {
        spyOut.mockRestore();
        spyErr.mockRestore();
        spyExit.mockRestore();
    }
    return { code: exits[0] ?? 0, output: chunks.join('') };
}

describe('doctor command (task 0128 / R6)', () => {
    it('exits 2 on usage errors and 1 when no root resolves, 0 when healthy', async () => {
        const scanHome = mkdtempSync(join(tmpdir(), 'superskill-doctor-scan-empty-'));
        const savedScanHome = getEnvVar('HOME_DIR');
        setEnvVar('HOME_DIR', scanHome);
        try {
            const missing = await runDoctor([]);
            expect(missing.code).toBe(0);
            expect(missing.output).toContain('scan: no unscanned, stale, or new CRITICAL/HIGH plugin findings');
        } finally {
            if (savedScanHome === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', savedScanHome);
            rmSync(scanHome, { recursive: true, force: true });
        }
        const other = await runDoctor(['--targets', 'codex']);
        expect(other.code).toBe(2);
        expect(other.output).toContain('only inspects the grok-bot target');
        const help = await runDoctor(['--help']);
        expect(help.output.replace(/\s+/g, ' ')).toContain('grok-bot');

        const home = mkdtempSync(join(tmpdir(), 'superskill-doctor-home-'));
        const savedHome = getEnvVar('HOME_DIR');
        const savedSand = getEnvVar('SAND_DATA');
        setEnvVar('HOME_DIR', home);
        removeEnvVar('SAND_DATA');
        try {
            expect((await runDoctor(['--targets', 'grok-bot'])).code).toBe(1);
            const sand = join(home, 'sand-data');
            mkdirSync(sand, { recursive: true });
            const unrelated = join(home, '.superskill', 'manifests', 'codex', 'demo');
            mkdirSync(unrelated, { recursive: true });
            writeFileSync(join(unrelated, '.superskill-manifest.json'), '{}');
            const healthy = await runDoctor(['--targets', 'grok-bot', '--json']);
            expect(healthy.code).toBe(0);
            const report = JSON.parse(healthy.output) as { available: boolean; source: string; dataRoot: string };
            expect(report.available).toBe(true);
            expect(report.source).toBe('sand-data');
            expect(report.dataRoot).toBe(realpathSync(sand));
            const humanHealthy = await runDoctor(['--targets', 'grok-bot']);
            expect(humanHealthy.code).toBe(0);
            expect(humanHealthy.output).toContain('OK');
            expect(humanHealthy.output).not.toContain('scan:');
        } finally {
            if (savedHome === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', savedHome);
            if (savedSand === undefined) removeEnvVar('SAND_DATA');
            else setEnvVar('SAND_DATA', savedSand);
            if (savedSand === undefined) removeEnvVar('SAND_DATA');
            else setEnvVar('SAND_DATA', savedSand);
            rmSync(home, { recursive: true, force: true });
        }
    });

    it('reports issues for invalid workflows in the catalog', async () => {
        const home = mkdtempSync(join(tmpdir(), 'superskill-doctor-home2-'));
        const savedHome = getEnvVar('HOME_DIR');
        const savedSand = getEnvVar('SAND_DATA');
        setEnvVar('HOME_DIR', home);
        removeEnvVar('SAND_DATA');
        try {
            const sand = join(home, 'sand-data');
            mkdirSync(join(sand, 'workflows', 'broken'), { recursive: true });
            writeFileSync(join(sand, 'workflows', 'broken', 'SKILL.md'), '---\nname: other\ndescription: d\n---\nx');
            const result = await runDoctor(['--targets', 'grok-bot', '--json']);
            expect(result.code).toBe(1);
            const report = JSON.parse(result.output) as { available: boolean; issues: { code: string }[] };
            expect(report.available).toBe(false);
            expect(report.issues.some((i) => i.code === 'frontmatter')).toBe(true);
            const human = await runDoctor(['--targets', 'grok-bot']);
            expect(human.code).toBe(1);
            expect(human.output).toContain('[frontmatter]');
        } finally {
            if (savedHome === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', savedHome);
            if (savedSand === undefined) removeEnvVar('SAND_DATA');
            else setEnvVar('SAND_DATA', savedSand);
            rmSync(home, { recursive: true, force: true });
        }
    });

    it('reports slash registry unknown with handoff guidance without changing exit semantics (task 0130)', async () => {
        const home = mkdtempSync(join(tmpdir(), 'superskill-doctor-home3-'));
        const savedHome = getEnvVar('HOME_DIR');
        const savedSand = getEnvVar('SAND_DATA');
        setEnvVar('HOME_DIR', home);
        removeEnvVar('SAND_DATA');
        try {
            const sand = join(home, 'sand-data');
            mkdirSync(sand, { recursive: true });
            const json = await runDoctor(['--targets', 'grok-bot', '--json']);
            expect(json.code).toBe(0); // guidance never breaks a healthy root
            const report = JSON.parse(json.output) as {
                slashRegistry: { status: string; handoffDir: string | null; guidance: string[] };
            };
            expect(report.slashRegistry.status).toBe('unknown');
            expect(report.slashRegistry.handoffDir).toBe(
                join(realpathSync(sand), '.superskill', 'grok-bot', 'register'),
            );
            expect(report.slashRegistry.guidance.join(' ')).toMatch(
                /slash-registry status stays unknown|canonical hashes/i,
            );
            const human = await runDoctor(['--targets', 'grok-bot']);
            expect(human.code).toBe(0);
            expect(human.output).toContain('slash registry: unknown');
            expect(human.output).toContain('verified registration method');
            // Unresolved root still surfaces the caveat.
            removeEnvVar('SAND_DATA');
            setEnvVar('HOME_DIR', join(home, 'missing-home'));
            const unresolved = await runDoctor(['--targets', 'grok-bot']);
            expect(unresolved.output).toContain('slash registry: unknown');
        } finally {
            if (savedHome === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', savedHome);
            if (savedSand === undefined) removeEnvVar('SAND_DATA');
            else setEnvVar('SAND_DATA', savedSand);
            rmSync(home, { recursive: true, force: true });
        }
    });

    it('reports probe receipts without changing exit semantics (task 0160 / AC3, AC4)', async () => {
        const home = mkdtempSync(join(tmpdir(), 'superskill-doctor-home4-'));
        const savedHome = getEnvVar('HOME_DIR');
        const savedSand = getEnvVar('SAND_DATA');
        setEnvVar('HOME_DIR', home);
        removeEnvVar('SAND_DATA');
        const sand = join(home, 'sand-data');
        mkdirSync(sand, { recursive: true });
        const receiptDir = join(realpathSync(sand), '.superskill', 'grok-bot', 'probe');
        const validReceipt = (generatedAt: string): string =>
            JSON.stringify({
                schemaVersion: 1,
                kind: 'superskill.grok-bot.probe',
                generatedAt,
                capabilities: [{ id: 'host-os-arch', status: 'observed', value: 'darwin-arm64', evidence: 'uname' }],
            });
        try {
            // Default path under SAND_DATA when --receipt is omitted.
            const defaults = await runDoctor(['--targets', 'grok-bot', '--json']);
            expect(defaults.code).toBe(0);
            const defaultReport = JSON.parse(defaults.output) as {
                capabilities: { state: string; path: string; missingIds: string[] };
            };
            expect(defaultReport.capabilities.state).toBe('missing');
            expect(defaultReport.capabilities.path).toBe(join(receiptDir, 'receipt.json'));
            expect(defaultReport.capabilities.missingIds).toEqual([]);

            const freshIso = new Date(Date.now()).toISOString(); // within the 30-day window regardless of the wall clock
            const outside = join(home, 'copied-receipt.json');
            writeFileSync(outside, validReceipt(freshIso));
            const override = await runDoctor(['--targets', 'grok-bot', '--json', '--receipt', outside]);
            expect(override.code).toBe(0);
            const overrideReport = JSON.parse(override.output) as {
                available: boolean;
                capabilities: {
                    state: string;
                    generatedAt: string | null;
                    entries: { id: string; status: string; value: string }[];
                    missingIds: string[];
                };
            };
            expect(overrideReport.available).toBe(true);
            expect(overrideReport.capabilities.state).toBe('valid');
            expect(overrideReport.capabilities.generatedAt).toBe(freshIso);
            expect(overrideReport.capabilities.entries[0]).toMatchObject({
                id: 'host-os-arch',
                status: 'observed',
                value: 'darwin-arm64',
            });
            expect(overrideReport.capabilities.missingIds).toContain('mcp-command');

            const humanValid = await runDoctor(['--targets', 'grok-bot', '--receipt', outside]);
            expect(humanValid.code).toBe(0);
            expect(humanValid.output).toContain(`probe receipt: valid — ${outside}`);
            expect(humanValid.output).toContain('probe host-os-arch: observed = darwin-arm64');
            expect(humanValid.output).toContain('probe not reported: ');
            expect(humanValid.output).toContain('probe guidance: have the Bot read and follow');

            writeFileSync(outside, validReceipt('2020-06-01T00:00:00.000Z'));
            const humanStale = await runDoctor(['--targets', 'grok-bot', '--receipt', outside]);
            expect(humanStale.code).toBe(0);
            expect(humanStale.output).toContain('(2020-06-01T00:00:00.000Z, stale)');

            writeFileSync(outside, '{not json');
            const humanInvalid = await runDoctor(['--targets', 'grok-bot', '--receipt', outside]);
            expect(humanInvalid.code).toBe(0);
            expect(humanInvalid.output).toContain('probe receipt: invalid');
            expect(humanInvalid.output).toContain('— receipt is not valid JSON');

            // Unresolvable root: exit 1 regardless of receipt state, no guidance line.
            removeEnvVar('SAND_DATA');
            setEnvVar('HOME_DIR', join(home, 'missing-home'));
            const unresolved = await runDoctor(['--targets', 'grok-bot']);
            expect(unresolved.code).toBe(1);
            const unresolvedReport = JSON.parse((await runDoctor(['--targets', 'grok-bot', '--json'])).output) as {
                capabilities: { state: string; path: string | null };
            };
            expect(unresolvedReport.capabilities.state).toBe('missing');
            expect(unresolvedReport.capabilities.path).toBeNull();
        } finally {
            if (savedHome === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', savedHome);
            if (savedSand === undefined) removeEnvVar('SAND_DATA');
            else setEnvVar('SAND_DATA', savedSand);
            rmSync(home, { recursive: true, force: true });
        }
    });
});

async function runDoctorSplit(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    let stdout = '';
    let stderr = '';
    const spyOut = spyOn(process.stdout, 'write').mockImplementation((chunk) => {
        stdout += String(chunk);
        return true;
    });
    const spyErr = spyOn(process.stderr, 'write').mockImplementation((chunk) => {
        stderr += String(chunk);
        return true;
    });
    const exits: number[] = [];
    const spyExit = spyOn(process, 'exit').mockImplementation(((code?: number) => {
        exits.push(code ?? 0);
        throw new Error(`exit:${code}`);
    }) as typeof process.exit);
    const program = new Command();
    registerDoctor(program);
    try {
        await program.parseAsync(['doctor', ...args], { from: 'user' });
    } catch {
        // process.exit is mocked to unwind.
    } finally {
        spyOut.mockRestore();
        spyErr.mockRestore();
        spyExit.mockRestore();
    }
    return { code: exits[0] ?? 0, stdout, stderr };
}

describe('doctor --report-only (H24 / ADR-044)', () => {
    it('registers --report-only and documents its requirements', () => {
        const program = new Command();
        registerDoctor(program);
        const cmd = program.commands.find((c) => c.name() === 'doctor');
        expect(cmd?.options.map((o) => o.long)).toContain('--report-only');
        expect(cmd?.helpInformation().replace(/\s+/g, ' ')).toContain('requires --targets grok-bot --json');
    });

    it('rejects report-only misuse with nonzero exit and stderr diagnostics', async () => {
        const cases: string[][] = [
            ['--report-only'],
            ['--targets', 'grok-bot', '--report-only'],
            ['--targets', 'codex', '--json', '--report-only'],
            ['--targets', 'grok-bot', '--json', '--receipt', '/tmp/receipt.json', '--report-only'],
        ];
        for (const args of cases) {
            const res = await runDoctorSplit(args);
            expect(res.code).not.toBe(0);
            expect(res.stderr.length).toBeGreaterThan(0);
        }
    });

    it('returns process success with available and unavailable complete reports', async () => {
        const home = mkdtempSync(join(tmpdir(), 'superskill-doctor-report-'));
        const savedHome = getEnvVar('HOME_DIR');
        const savedSand = getEnvVar('SAND_DATA');
        setEnvVar('HOME_DIR', home);
        removeEnvVar('SAND_DATA');
        try {
            const unavailable = await runDoctorSplit(['--targets', 'grok-bot', '--json', '--report-only']);
            expect(unavailable.code).toBe(0);
            expect(unavailable.stderr).toBe('');
            expect((JSON.parse(unavailable.stdout) as { available: boolean }).available).toBe(false);

            const ordinaryUnavailable = await runDoctorSplit(['--targets', 'grok-bot', '--json']);
            expect(ordinaryUnavailable.code).toBe(1);

            mkdirSync(join(home, 'sand-data'), { recursive: true });
            const available = await runDoctorSplit(['--targets', 'grok-bot', '--json', '--report-only']);
            expect(available.code).toBe(0);
            const report = JSON.parse(available.stdout) as { available: boolean; issues: unknown[] };
            expect(report.available).toBe(true);
            expect(Array.isArray(report.issues)).toBe(true);
            expect((await runDoctorSplit(['--targets', 'grok-bot', '--json'])).code).toBe(0);
        } finally {
            if (savedHome === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', savedHome);
            if (savedSand === undefined) removeEnvVar('SAND_DATA');
            else setEnvVar('SAND_DATA', savedSand);
            rmSync(home, { recursive: true, force: true });
        }
    });
});
