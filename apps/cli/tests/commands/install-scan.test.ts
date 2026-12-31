import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getEnvVar, removeEnvVar, setEnvVar } from '@gobing-ai/superskill-core';
import { Command } from 'commander';
import { executeInstall, registerInstall } from '../../src/commands/install';
import {
    hashPluginSource,
    listScanDoctorRows,
    pluginScanDir,
    SCAN_BLOCKED_EXIT,
    ScanBlockedError,
} from '../../src/skillspector-scan';

const FAKE_SRC = join(import.meta.dir, '..', 'fixtures', 'fake-skillspector');

let home: string;
let workspace: string;
let fakeBin: string;
let fakeLog: string;
const saved: Record<string, string | undefined> = {};

function remember(name: string): void {
    saved[name] = getEnvVar(name);
}

function restore(name: string): void {
    const value = saved[name];
    if (value === undefined) removeEnvVar(name);
    else setEnvVar(name, value);
}

function writeMarketplace(root: string, plugin = 'demo'): string {
    const pluginRoot = join(root, 'plugins', plugin);
    mkdirSync(join(pluginRoot, 'skills'), { recursive: true });
    writeFileSync(join(pluginRoot, 'plugin.json'), JSON.stringify({ name: plugin, version: '0.0.1' }));
    writeFileSync(join(pluginRoot, 'skills', 'a.md'), '---\nname: a\ndescription: Skill a\n---\n# skill a\n');
    const manifestDir = join(root, '.claude-plugin');
    mkdirSync(manifestDir, { recursive: true });
    const marketplacePath = join(manifestDir, 'marketplace.json');
    writeFileSync(
        marketplacePath,
        JSON.stringify({ name: 'third-party', plugins: [{ name: plugin, source: `./plugins/${plugin}` }] }),
    );
    return marketplacePath;
}

function installFake(onPath: boolean): void {
    mkdirSync(fakeBin, { recursive: true });
    const dest = join(fakeBin, 'skillspector');
    writeFileSync(dest, readFileSync(FAKE_SRC));
    chmodSync(dest, 0o755);
    if (onPath) setEnvVar('PATH', `${fakeBin}:/usr/bin:/bin`);
    else setEnvVar('PATH', '/usr/bin:/bin');
}

function readLog(): string[][] {
    if (!existsSync(fakeLog)) return [];
    return readFileSync(fakeLog, 'utf-8')
        .trim()
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as string[]);
}

async function installDemo(scan: Parameters<typeof executeInstall>[2]['scan']) {
    const marketplacePath = writeMarketplace(workspace);
    return executeInstall('demo', ['codex'], {
        marketplacePath,
        global: false,
        dryRun: false,
        verbose: false,
        outputRoot: workspace,
        scan,
    });
}

let restoreOutput: () => void;

beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'superskill-scan-home-'));
    workspace = mkdtempSync(join(tmpdir(), 'superskill-scan-ws-'));
    fakeBin = mkdtempSync(join(tmpdir(), 'superskill-scan-bin-'));
    fakeLog = join(home, 'skillspector.log');
    remember('SAND_DATA');
    remember('HOME_DIR');
    remember('PATH');
    remember('SKILLSPECTOR_FAKE_LOG');
    remember('SKILLSPECTOR_FAKE_SLEEP');
    remember('SKILLSPECTOR_FAKE_EXIT');
    remember('SKILLSPECTOR_FAKE_PAYLOAD');
    remember('SKILLSPECTOR_FAKE_FINDING');
    remember('BUN_INSTALL');
    setEnvVar('HOME_DIR', home);
    setEnvVar('SKILLSPECTOR_FAKE_LOG', fakeLog);
    setEnvVar('BUN_INSTALL', join(home, 'bun'));
    const out = spyOn(process.stdout, 'write').mockImplementation(() => true);
    const err = spyOn(process.stderr, 'write').mockImplementation(() => true);
    restoreOutput = () => {
        out.mockRestore();
        err.mockRestore();
    };
});

afterEach(() => {
    restoreOutput();
    restore('SAND_DATA');
    restore('HOME_DIR');
    restore('PATH');
    restore('SKILLSPECTOR_FAKE_LOG');
    restore('SKILLSPECTOR_FAKE_SLEEP');
    restore('SKILLSPECTOR_FAKE_EXIT');
    restore('SKILLSPECTOR_FAKE_PAYLOAD');
    restore('SKILLSPECTOR_FAKE_FINDING');
    restore('BUN_INSTALL');
    rmSync(home, { recursive: true, force: true });
    rmSync(workspace, { recursive: true, force: true });
    rmSync(fakeBin, { recursive: true, force: true });
});

describe('superskill install --scan', () => {
    const block = {
        enabled: true,
        llm: false,
        policy: 'block',
        failOn: 'critical',
        timeoutSeconds: 5,
        updateBaseline: false,
    } as const;

    it('never reuses output from a failed scan on retry', async () => {
        installFake(true);
        setEnvVar('SKILLSPECTOR_FAKE_EXIT', '2');
        await expect(installDemo(block)).rejects.toBeInstanceOf(ScanBlockedError);
        await expect(installDemo(block)).rejects.toBeInstanceOf(ScanBlockedError);
        expect(readLog()).toHaveLength(2);
    });

    for (const payload of ['{}', '{"execution_successful":false,"issues":[]}', 'invalid']) {
        it(`applies scan policy to unusable report ${payload}`, async () => {
            installFake(true);
            setEnvVar('SKILLSPECTOR_FAKE_PAYLOAD', payload);
            await expect(installDemo(block)).rejects.toBeInstanceOf(ScanBlockedError);
            await installDemo({ ...block, policy: 'warn' });
            expect(listScanDoctorRows([workspace])[0]?.issue).toBe('unscanned');
        });
    }

    it('leaves reports, cache and baseline untouched in a preview', async () => {
        installFake(true);
        await executeInstall('demo', ['codex'], {
            marketplacePath: writeMarketplace(workspace),
            global: false,
            dryRun: true,
            verbose: false,
            outputRoot: workspace,
            scan: { ...block, updateBaseline: true },
        });
        expect(existsSync(join(home, '.superskill', 'scan-baselines'))).toBe(false);
        expect(existsSync(join(home, '.cache', 'superskill', 'scans'))).toBe(false);
        expect(existsSync(pluginScanDir(workspace, 'demo'))).toBe(false);
    });

    it('does not trust an existing local marketplace named like GitHub shorthand', async () => {
        installFake(true);
        setEnvVar('SKILLSPECTOR_FAKE_FINDING', 'CRITICAL');
        const root = join(workspace, 'gobing-ai', 'local');
        writeMarketplace(root);
        writeFileSync(join(root, 'plugins', 'demo', '.skillspector-baseline.yaml'), 'version: 2');
        const cwd = process.cwd();
        try {
            process.chdir(workspace);
            await expect(
                executeInstall('demo', ['codex'], {
                    marketplacePath: 'gobing-ai/local',
                    global: false,
                    dryRun: false,
                    verbose: false,
                    outputRoot: workspace,
                    scan: block,
                }),
            ).rejects.toBeInstanceOf(ScanBlockedError);
        } finally {
            process.chdir(cwd);
        }
    });

    it('matches the scan to the installed content after a different source replaces it', async () => {
        installFake(true);
        setEnvVar('SKILLSPECTOR_FAKE_FINDING', 'NONE');
        await installDemo(block);
        expect(listScanDoctorRows([workspace])).toEqual([]);
        const other = join(workspace, 'other');
        const marketplacePath = writeMarketplace(other);
        writeFileSync(join(other, 'plugins', 'demo', 'extra.md'), 'changed');
        await executeInstall('demo', ['codex'], {
            marketplacePath,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: workspace,
        });
        expect(listScanDoctorRows([workspace])[0]?.issue).toBe('stale-hash');
    });

    it('does not count a global scan for an unscanned project install of the same plugin', async () => {
        installFake(true);
        setEnvVar('SKILLSPECTOR_FAKE_FINDING', 'NONE');
        await executeInstall('demo', ['codex'], {
            marketplacePath: writeMarketplace(workspace),
            global: true,
            dryRun: false,
            verbose: false,
            scan: block,
        });
        await installDemo(undefined);
        expect(listScanDoctorRows([home])).toEqual([]);
        expect(listScanDoctorRows([home, workspace])).toMatchObject([{ plugin: 'demo', issue: 'unscanned' }]);
    });

    it('discovers Bot-only installs and associates Sand receipts with scans across target selections', async () => {
        installFake(true);
        setEnvVar('SKILLSPECTOR_FAKE_FINDING', 'NONE');
        const sand = join(home, 'custom-sand');
        setEnvVar('SAND_DATA', sand);
        const options = { marketplacePath: writeMarketplace(workspace), global: true, dryRun: false, verbose: false };
        const doctor = (expectedExit: number) => {
            const result = Bun.spawnSync(
                [process.execPath, join(import.meta.dir, '../../src/index.ts'), 'doctor', '--json'],
                { cwd: workspace, env: { HOME: home, HOME_DIR: home, SAND_DATA: sand } },
            );
            expect(result.exitCode).toBe(expectedExit);
            return JSON.parse(result.stdout.toString()).scans;
        };
        await executeInstall('demo', ['grok-bot'], options);
        expect(doctor(1)).toMatchObject([{ plugin: 'demo', issue: 'unscanned' }]);
        await executeInstall('demo', ['grok-bot'], { ...options, scan: block });
        expect(doctor(0)).toEqual([]);
        expect(listScanDoctorRows([sand])).toEqual([]);
        writeFileSync(join(workspace, 'plugins', 'demo', 'extra.md'), 'changed');
        await executeInstall('demo', ['grok-bot', 'codex'], { ...options, scan: block });
        expect(listScanDoctorRows([home, sand])).toEqual([]);
        expect(doctor(0)).toEqual([]);
    });

    it('registers the scan flags and documents the defaults', () => {
        const program = new Command();
        registerInstall(program);
        const cmd = program.commands.find((c) => c.name() === 'install');
        const optionNames = cmd?.options.map((o) => o.long) ?? [];
        expect(optionNames).toContain('--scan');
        expect(optionNames).toContain('--scan-llm');
        expect(optionNames).toContain('--scan-policy');
        expect(optionNames).toContain('--scan-fail-on');
        expect(optionNames).toContain('--scan-timeout');
        expect(optionNames).toContain('--scan-baseline-dir');
        expect(optionNames).toContain('--scan-update-baseline');
        expect(cmd?.options.find((o) => o.long === '--scan')?.defaultValue).toBe(false);
    });

    it('does not invoke skillspector or write scan reports when --scan is off', async () => {
        installFake(true);
        writeFileSync(join(fakeBin, 'skillspector'), '#!/usr/bin/env python3\nraise SystemExit(99)\n');
        chmodSync(join(fakeBin, 'skillspector'), 0o755);
        await installDemo(undefined);
        expect(existsSync(fakeLog)).toBe(false);
        expect(existsSync(pluginScanDir(workspace, 'demo'))).toBe(false);
        expect(
            existsSync(join(workspace, '.superskill', 'manifests', 'codex', 'demo', '.superskill-manifest.json')),
        ).toBe(true);
    });

    it('warns and continues when skillspector is missing in warn mode', async () => {
        installFake(false);
        await installDemo({
            enabled: true,
            llm: false,
            policy: 'warn',
            failOn: 'critical',
            timeoutSeconds: 5,
            updateBaseline: false,
        });
        const record = JSON.parse(readFileSync(join(pluginScanDir(workspace, 'demo'), 'record.json'), 'utf-8')) as {
            status: string;
        };
        expect(record.status).toBe('unscanned');
        expect(existsSync(join(workspace, '.agents', 'skills', 'demo-a', 'SKILL.md'))).toBe(true);
    });

    it('fails with the scan-blocked exit path when skillspector is missing in block mode', async () => {
        installFake(false);
        await expect(
            installDemo({
                enabled: true,
                llm: false,
                policy: 'block',
                failOn: 'critical',
                timeoutSeconds: 5,
                updateBaseline: false,
            }),
        ).rejects.toBeInstanceOf(ScanBlockedError);
        expect(existsSync(join(workspace, '.agents', 'skills', 'demo-a', 'SKILL.md'))).toBe(false);
        expect(SCAN_BLOCKED_EXIT).toBe(3);
    });

    it('blocks install on a new CRITICAL finding that is not in the baseline', async () => {
        installFake(true);
        setEnvVar('SKILLSPECTOR_FAKE_FINDING', 'CRITICAL');
        await expect(
            installDemo({
                enabled: true,
                llm: false,
                policy: 'block',
                failOn: 'critical',
                timeoutSeconds: 5,
                updateBaseline: false,
            }),
        ).rejects.toThrow(/new CRITICAL/);
        expect(existsSync(join(workspace, '.agents', 'skills', 'demo-a', 'SKILL.md'))).toBe(false);
        const json = JSON.parse(readFileSync(join(pluginScanDir(workspace, 'demo'), 'report.json'), 'utf-8')) as {
            risk_assessment: { score: number };
        };
        expect(json.risk_assessment.score).toBe(100);
    });

    it('lets a local baseline suppress existing findings so block mode can install', async () => {
        installFake(true);
        setEnvVar('SKILLSPECTOR_FAKE_FINDING', 'CRITICAL');
        await installDemo({
            enabled: true,
            llm: false,
            policy: 'warn',
            failOn: 'critical',
            timeoutSeconds: 5,
            updateBaseline: true,
        });
        const baseline = join(home, '.superskill', 'scan-baselines', 'demo.skillspector-baseline.yaml');
        expect(existsSync(baseline)).toBe(true);
        rmSync(join(workspace, '.agents'), { recursive: true, force: true });
        rmSync(join(workspace, '.superskill'), { recursive: true, force: true });
        await installDemo({
            enabled: true,
            llm: false,
            policy: 'block',
            failOn: 'critical',
            timeoutSeconds: 5,
            updateBaseline: false,
        });
        const record = JSON.parse(readFileSync(join(pluginScanDir(workspace, 'demo'), 'record.json'), 'utf-8')) as {
            counts: { critical: number };
            baselinePath: string;
        };
        expect(record.counts.critical).toBe(0);
        expect(record.baselinePath).toBe(baseline);
        expect(existsSync(join(workspace, '.agents', 'skills', 'demo-a', 'SKILL.md'))).toBe(true);
    });

    it('skips the scanner on a cache hit for unchanged plugin content', async () => {
        installFake(true);
        const scan = {
            enabled: true,
            llm: false,
            policy: 'warn' as const,
            failOn: 'critical' as const,
            timeoutSeconds: 5,
            updateBaseline: false,
        };
        await installDemo(scan);
        const first = readLog().filter((argv) => argv[0] === 'scan');
        expect(first.length).toBe(1);
        await installDemo(scan);
        const second = readLog().filter((argv) => argv[0] === 'scan');
        expect(second.length).toBe(1);
        const record = JSON.parse(readFileSync(join(pluginScanDir(workspace, 'demo'), 'record.json'), 'utf-8')) as {
            cacheHit: boolean;
            contentHash: string;
        };
        expect(record.cacheHit).toBe(true);
        expect(record.contentHash).toBe(hashPluginSource(join(workspace, 'plugins', 'demo')));
    });

    it('records unscanned and continues when the scan times out in warn mode', async () => {
        installFake(true);
        setEnvVar('SKILLSPECTOR_FAKE_SLEEP', '3');
        await installDemo({
            enabled: true,
            llm: false,
            policy: 'warn',
            failOn: 'critical',
            timeoutSeconds: 1,
            updateBaseline: false,
        });
        const record = JSON.parse(readFileSync(join(pluginScanDir(workspace, 'demo'), 'record.json'), 'utf-8')) as {
            status: string;
            unscannedReason: string;
        };
        expect(record.status).toBe('unscanned');
        expect(record.unscannedReason).toContain('timeout');
        expect(existsSync(join(workspace, '.agents', 'skills', 'demo-a', 'SKILL.md'))).toBe(true);
    });

    it('fails block mode when the scan times out', async () => {
        installFake(true);
        setEnvVar('SKILLSPECTOR_FAKE_SLEEP', '3');
        await expect(
            installDemo({
                enabled: true,
                llm: false,
                policy: 'block',
                failOn: 'critical',
                timeoutSeconds: 1,
                updateBaseline: false,
            }),
        ).rejects.toBeInstanceOf(ScanBlockedError);
        expect(existsSync(join(workspace, '.agents', 'skills', 'demo-a', 'SKILL.md'))).toBe(false);
    });

    it('applies a shipped baseline only for a trusted first-party marketplace', async () => {
        installFake(true);
        writeMarketplace(workspace);
        writeFileSync(
            join(workspace, 'plugins', 'demo', '.skillspector-baseline.yaml'),
            'version: 2\nfingerprints: []\n',
        );
        const { runPreInstallScan } = await import('../../src/skillspector-scan');
        await runPreInstallScan({
            source: {
                plugin: 'demo',
                pluginRoot: join(workspace, 'plugins', 'demo'),
                marketplaceLocator: 'gobing-ai/superskill',
                marketplaceRoot: workspace,
                channel: 'marketplace',
            },
            options: {
                enabled: true,
                llm: false,
                policy: 'warn',
                failOn: 'critical',
                timeoutSeconds: 5,
                updateBaseline: false,
            },
            homeDir: home,
            scopeRoot: workspace,
            verbose: false,
        });
        const scanArgv = readLog().find((argv) => argv[0] === 'scan');
        expect(scanArgv).toContain('--use-shipped-baseline');
    });

    it('ignores a shipped baseline from a third-party marketplace', async () => {
        installFake(true);
        const marketplacePath = writeMarketplace(workspace);
        writeFileSync(
            join(workspace, 'plugins', 'demo', '.skillspector-baseline.yaml'),
            'version: 2\nfingerprints: []\n',
        );
        await executeInstall('demo', ['codex'], {
            marketplacePath,
            global: false,
            dryRun: false,
            verbose: false,
            outputRoot: workspace,
            scan: {
                enabled: true,
                llm: false,
                policy: 'warn',
                failOn: 'critical',
                timeoutSeconds: 5,
                updateBaseline: false,
            },
        });
        const scanArgv = readLog().find((argv) => argv[0] === 'scan');
        expect(scanArgv).toBeDefined();
        expect(scanArgv).not.toContain('--use-shipped-baseline');
        const record = JSON.parse(readFileSync(join(pluginScanDir(workspace, 'demo'), 'record.json'), 'utf-8')) as {
            trustedMarketplace: boolean;
            usedShippedBaseline: boolean;
        };
        expect(record.trustedMarketplace).toBe(false);
        expect(record.usedShippedBaseline).toBe(false);
    });

    it('always passes --no-llm unless --scan-llm is set', async () => {
        installFake(true);
        await installDemo({
            enabled: true,
            llm: false,
            policy: 'warn',
            failOn: 'critical',
            timeoutSeconds: 5,
            updateBaseline: false,
        });
        expect(readLog().find((argv) => argv[0] === 'scan')).toContain('--no-llm');
    });

    it('maps CLI scan-blocked failures to exit code 3', async () => {
        installFake(false);
        const marketplacePath = writeMarketplace(workspace);
        const previousCwd = process.cwd();
        process.chdir(workspace);
        const program = new Command();
        program.exitOverride();
        registerInstall(program);
        const exits: number[] = [];
        const spyExit = spyOn(process, 'exit').mockImplementation(((code?: number) => {
            exits.push(code ?? 0);
            throw new Error(`exit:${code}`);
        }) as typeof process.exit);
        try {
            await program.parseAsync(
                [
                    'install',
                    'demo',
                    '--marketplace',
                    marketplacePath,
                    '--targets',
                    'codex',
                    '--no-global',
                    '--scan',
                    '--scan-policy',
                    'block',
                ],
                { from: 'user' },
            );
        } catch {
            // mocked exit
        } finally {
            spyExit.mockRestore();
            process.chdir(previousCwd);
        }
        expect(exits).toContain(3);
    });
});
