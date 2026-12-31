import { describe, expect, it, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
        // mocked exit
    } finally {
        spyOut.mockRestore();
        spyErr.mockRestore();
        spyExit.mockRestore();
    }
    return { code: exits[0] ?? 0, output: chunks.join('') };
}

describe('doctor SkillSpector scan listing', () => {
    it('lists unscanned, stale-hash, and new CRITICAL/HIGH installed plugins', async () => {
        const home = mkdtempSync(join(tmpdir(), 'superskill-doctor-scan-'));
        const savedHome = getEnvVar('HOME_DIR');
        setEnvVar('HOME_DIR', home);
        try {
            const pluginRoot = join(home, 'src', 'demo');
            mkdirSync(pluginRoot, { recursive: true });
            writeFileSync(join(pluginRoot, 'plugin.json'), '{"name":"demo"}\n');
            mkdirSync(join(home, '.superskill', 'manifests', 'codex', 'demo'), { recursive: true });
            writeFileSync(join(home, '.superskill', 'manifests', 'codex', 'demo', '.superskill-manifest.json'), '{}\n');

            const unscanned = await runDoctor([]);
            expect(unscanned.code).toBe(1);
            expect(unscanned.output).toContain('scan: demo: unscanned');

            mkdirSync(join(home, '.superskill', 'scans', 'demo'), { recursive: true });
            writeFileSync(
                join(home, '.superskill', 'scans', 'demo', 'record.json'),
                JSON.stringify({
                    schemaVersion: 1,
                    plugin: 'demo',
                    pluginRoot,
                    contentHash: 'oldhash',
                    status: 'scanned',
                    counts: { critical: 1, high: 0, medium: 0, low: 0, other: 0 },
                }),
            );
            const stale = await runDoctor([]);
            expect(stale.output).toContain('stale-hash');
            expect(stale.output).toContain('new-findings');
        } finally {
            if (savedHome === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', savedHome);
            rmSync(home, { recursive: true, force: true });
        }
    });

    it('lists an unscanned grok-bot install whose Sand root is outside HOME and CWD', async () => {
        const home = mkdtempSync(join(tmpdir(), 'superskill-doctor-scan-home-'));
        const sand = mkdtempSync(join(tmpdir(), 'superskill-doctor-scan-sand-'));
        const savedHome = getEnvVar('HOME_DIR');
        const savedSand = getEnvVar('SAND_DATA');
        setEnvVar('HOME_DIR', home);
        setEnvVar('SAND_DATA', sand);
        try {
            mkdirSync(join(sand, '.superskill', 'manifests', 'grok-bot', 'demo'), { recursive: true });
            writeFileSync(
                join(sand, '.superskill', 'manifests', 'grok-bot', 'demo', '.superskill-manifest.json'),
                '{}\n',
            );
            const result = await runDoctor([]);
            expect(result.code).toBe(1);
            expect(result.output).toContain('scan: demo: unscanned');
        } finally {
            if (savedHome === undefined) removeEnvVar('HOME_DIR');
            else setEnvVar('HOME_DIR', savedHome);
            if (savedSand === undefined) removeEnvVar('SAND_DATA');
            else setEnvVar('SAND_DATA', savedSand);
            rmSync(home, { recursive: true, force: true });
            rmSync(sand, { recursive: true, force: true });
        }
    });
});
