/**
 * End-to-end check of what each host actually loads after `superskill install cc`.
 *
 * Runs the real CLI in a subprocess against a throwaway home. HOME must be set before Bun starts
 * (the writer's global mode reads os.homedir()), and the host CLIs are stubbed on PATH, so nothing
 * outside the temp directory is touched.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import {
    chmodSync,
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
    installManifestPath,
    MAGENT_LAYER_FILES,
    readInstallManifest,
    snapshotFiles,
    TARGETS,
    type Target,
    writeInstallManifest,
} from '@gobing-ai/superskill-core';

const REPO = join(import.meta.dir, '../../../..');
const PERSONA = readFileSync(join(REPO, 'plugins/cc/magents/team-stark-children/AGENTS.md'), 'utf-8').trimEnd();

let root: string | undefined;
afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
});

function makeHome(): string {
    root = mkdtempSync(join(tmpdir(), 'install-delivery-e2e-'));
    const bin = join(root, 'bin');
    mkdirSync(bin);
    for (const host of ['claude', 'omp', 'grok', 'pi', 'codex', 'opencode', 'hermes', 'superskill']) {
        writeFileSync(join(bin, host), '#!/bin/sh\n[ "$*" = "plugin list --json" ] && echo "[]"\nexit 0\n');
        chmodSync(join(bin, host), 0o755);
    }
    symlinkSync(process.execPath, join(bin, 'bun'));
    const home = join(root, 'home');
    mkdirSync(home);
    // The installer verifies Grok's result through `grok plugin list --json`, so this stub reports one.
    const grokPlugin = join(home, '.grok/installed-plugins/cc');
    mkdirSync(grokPlugin, { recursive: true });
    writeFileSync(join(grokPlugin, 'plugin.json'), '{"name":"cc"}\n');
    const listing = JSON.stringify([{ status: 'installed', name: 'cc', path: grokPlugin }]);
    writeFileSync(join(bin, 'grok'), `#!/bin/sh\n[ "$*" = "plugin list --json" ] && echo '${listing}'\nexit 0\n`);
    return home;
}

function run(home: string, ...args: string[]): { exitCode: number; output: string } {
    const proc = Bun.spawnSync([process.execPath, 'apps/cli/src/index.ts', ...args], {
        cwd: REPO,
        env: { HOME: home, HOME_DIR: home, PATH: `${join(dirname(home), 'bin')}:/usr/bin:/bin` },
        stdout: 'pipe',
        stderr: 'pipe',
    });
    return { exitCode: proc.exitCode, output: proc.stdout.toString() + proc.stderr.toString() };
}

function cli(home: string, ...args: string[]): string {
    const { exitCode, output } = run(home, ...args);
    if (exitCode !== 0) throw new Error(`superskill ${args.join(' ')} exited ${exitCode}\n${output}`);
    return output;
}

const GEMINI = '.gemini/config';

/** Global instruction files each host reads when started in a project under home, per its own docs or source. */
const HOST_READS: Record<Target, string[]> = {
    claude: ['.claude/CLAUDE.md', '.claude/rules'],
    codex: ['.codex/AGENTS.md'],
    pi: ['.pi/agent/AGENTS.md', 'AGENTS.md'],
    omp: ['.omp/agent/AGENTS.md'],
    opencode: ['.config/opencode/AGENTS.md', 'AGENTS.md'],
    'antigravity-cli': [`${GEMINI}/AGENTS.md`, `${GEMINI}/rules`],
    'antigravity-ide': [`${GEMINI}/AGENTS.md`, `${GEMINI}/rules`],
    hermes: ['.hermes/SOUL.md'],
    grok: ['.grok/AGENTS.md', '.claude/AGENTS.md', '.claude/CLAUDE.md', '.claude/rules'],
};

/** Contents of every existing instruction file `host` loads, rules directories expanded. */
function loadedBy(host: Target, home: string): string[] {
    return HOST_READS[host].flatMap((rel) => {
        const path = join(home, rel);
        if (!existsSync(path)) return [];
        const files = rel.endsWith('.md') ? [path] : readdirSync(path).map((name) => join(path, name));
        return files.map((file) => readFileSync(file, 'utf-8').trimEnd());
    });
}

/** Files that releases before ADR-046 left behind, by the target whose receipt recorded them. */
const LEGACY: Partial<Record<Target, string[]>> = {
    claude: [
        ...MAGENT_LAYER_FILES.map((name) => `.claude/${name}`),
        '.claude/rules/01-discipline.md',
        '.claude/rules/03-safety.md',
    ],
    omp: ['AGENTS.md'],
    grok: ['AGENTS.md'],
    'antigravity-cli': ['.gemini/antigravity-cli/AGENTS.md', '.gemini/antigravity-cli/rules/01-discipline.md'],
    'antigravity-ide': [`${GEMINI}/rules/01-discipline.md`],
    hermes: ['.hermes/AGENTS.md'],
};

/** Recreate a pre-ADR-046 install: legacy files on disk, recorded in each target's receipt. */
function plantLegacyInstall(home: string): void {
    for (const [target, rels] of Object.entries(LEGACY)) {
        for (const rel of rels) {
            mkdirSync(dirname(join(home, rel)), { recursive: true });
            writeFileSync(join(home, rel), `legacy ${rel}\n`);
        }
        const manifest = readInstallManifest(installManifestPath(home, target, 'cc'));
        const recorded = [...Object.keys(manifest.installed.files), ...rels];
        writeInstallManifest(home, target, 'cc', { ...manifest, installed: snapshotFiles(home, recorded) });
    }
}

describe('superskill install cc — what each host loads', () => {
    it('delivers the persona exactly once to every host on a fresh install', () => {
        const home = makeHome();
        cli(home, 'install', 'cc', '--targets', 'all');
        for (const host of TARGETS) {
            expect({ host, loaded: loadedBy(host, home) }).toEqual({ host, loaded: [PERSONA] });
        }

        // Command wrappers stay out of the model's always-loaded skill list.
        const command = join(home, '.agents/skills/cc-agent-add');
        expect(readFileSync(join(command, 'SKILL.md'), 'utf-8')).toMatch(/^disable-model-invocation: true$/m);
        expect(readFileSync(join(command, 'agents/openai.yaml'), 'utf-8')).toContain(
            'allow_implicit_invocation: false',
        );
        expect(existsSync(join(home, '.agents/skills/cc-cc-magents/agents/openai.yaml'))).toBe(false);
    }, 60_000);

    it('cleans up an older install on upgrade, keeps edited files, and previews both', () => {
        const home = makeHome();
        cli(home, 'install', 'cc', '--targets', 'all');
        plantLegacyInstall(home);
        const edited = '.claude/rules/03-safety.md';
        writeFileSync(join(home, edited), 'my own rule\n');
        writeFileSync(join(home, '.claude/rules/mine.md'), 'never recorded\n');
        const legacy = [...new Set(Object.values(LEGACY).flat())];

        const preview = cli(home, 'install', 'cc', '--targets', 'all', '--dry-run');
        for (const rel of legacy) {
            expect(existsSync(join(home, rel))).toBe(true);
            if (rel !== edited)
                expect(preview).toMatch(new RegExp(`would remove superseded \\S*/${RegExp.escape(rel)}\\n`));
        }

        // One target alone must not delete a file another target's receipt still claims.
        cli(home, 'install', 'cc', '--targets', 'omp');
        expect(existsSync(join(home, 'AGENTS.md'))).toBe(true);

        const output = cli(home, 'install', 'cc', '--targets', 'all');
        expect(legacy.filter((rel) => existsSync(join(home, rel)))).toEqual([edited]);
        expect(readFileSync(join(home, edited), 'utf-8')).toBe('my own rule\n');
        expect(existsSync(join(home, '.claude/rules/mine.md'))).toBe(true);
        expect(existsSync(join(home, `${GEMINI}/rules`))).toBe(false);
        expect(output).toContain('edited since install');
        for (const host of [
            'codex',
            'pi',
            'omp',
            'opencode',
            'antigravity-cli',
            'antigravity-ide',
            'hermes',
        ] as const) {
            expect({ host, loaded: loadedBy(host, home) }).toEqual({ host, loaded: [PERSONA] });
        }
    }, 120_000);

    it('keeps the persona on every reinstall when host config folders are symlinks', () => {
        const home = makeHome();
        for (const dir of ['.claude', '.codex', '.pi', '.omp', '.config/opencode', '.gemini']) {
            const real = join(home, 'dotfiles', dir);
            mkdirSync(real, { recursive: true });
            mkdirSync(dirname(join(home, dir)), { recursive: true });
            symlinkSync(real, join(home, dir));
        }
        for (const attempt of [1, 2]) {
            cli(home, 'install', 'cc', '--targets', 'all');
            for (const host of TARGETS) {
                expect({ attempt, host, loaded: loadedBy(host, home) }).toEqual({ attempt, host, loaded: [PERSONA] });
            }
        }
    }, 60_000);

    it('never overwrites a Hermes SOUL.md it did not write', () => {
        const home = makeHome();
        mkdirSync(join(home, '.hermes'));
        writeFileSync(join(home, '.hermes/SOUL.md'), 'my soul\n');
        expect(cli(home, 'install', 'cc', '--targets', 'hermes')).toContain('main-agent file not written');
        expect(readFileSync(join(home, '.hermes/SOUL.md'), 'utf-8')).toBe('my soul\n');
        // Exit code is not asserted: Hermes' merged hooks.json reports stale on its own, before and after ADR-046.
        const check = run(home, 'update', 'cc', '--check').output;
        expect(check).toContain('cc:');
        expect(check).not.toContain('SOUL.md');
        expect(check).not.toContain('conflict');
    }, 60_000);

    it('updates Codex and Pi together when a shared command skill changes', () => {
        // Both write ~/.agents/skills but render invocations differently ($cc-x vs /skill:cc-x).
        const home = makeHome();
        const market = join(dirname(home), 'market');
        for (const dir of ['.claude-plugin', 'plugins/cc']) {
            cpSync(join(REPO, dir), join(market, dir), { recursive: true });
        }
        cli(
            home,
            'install',
            'cc',
            '--targets',
            'codex,pi',
            '--marketplace',
            join(market, '.claude-plugin/marketplace.json'),
        );
        const source = join(market, 'plugins/cc/commands/agent-add.md');
        writeFileSync(source, `${readFileSync(source, 'utf-8')}\nUpstream change.\n`);

        cli(home, 'update', 'cc');
        expect(readFileSync(join(home, '.agents/skills/cc-agent-add/SKILL.md'), 'utf-8')).toContain('Upstream change.');
    }, 60_000);

    it('gives Grok its own file only while Claude is absent', () => {
        const home = makeHome();
        cli(home, 'install', 'cc', '--targets', 'grok');
        expect(loadedBy('grok', home)).toEqual([PERSONA]);
        expect(existsSync(join(home, '.grok/AGENTS.md'))).toBe(true);

        cli(home, 'install', 'cc', '--targets', 'claude');
        cli(home, 'install', 'cc', '--targets', 'grok');
        expect(existsSync(join(home, '.grok/AGENTS.md'))).toBe(false);
        expect(loadedBy('grok', home)).toEqual([PERSONA]);
    }, 90_000);
});
