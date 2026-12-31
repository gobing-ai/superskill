import { afterEach, describe, expect, it } from 'bun:test';
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseFrontmatter } from '../src/content/frontmatter';
import { deepMerge, mapPluginToCanonical, mapPluginToRulesync } from '../src/mapper';

const FIXTURE_DIR = join(import.meta.dir, 'fixtures', 'plugin-min');

describe('mapPluginToCanonical', () => {
    it('keeps the original mapper export for existing callers', () => {
        expect(mapPluginToRulesync).toBe(mapPluginToCanonical);
    });
    let tmpDir: string;

    afterEach(() => {
        if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
    });

    it('maps skills → .superskill-stage/skills/<plugin>-<name>/SKILL.md', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const outDir = join(tmpDir, '.superskill-stage');
        const result = mapPluginToCanonical(FIXTURE_DIR, 'demo', outDir);

        expect(result.skills).toBe(2);
        expect(existsSync(join(outDir, 'skills', 'demo-a', 'SKILL.md'))).toBe(true);
        expect(existsSync(join(outDir, 'skills', 'demo-b', 'SKILL.md'))).toBe(true);
    });

    it('copies an extensionless binary asset verbatim instead of mangling it through UTF-8', () => {
        // A binary with no known extension and no NUL in the first 8KB reaches the text
        // heuristic; rewriting it decodes to UTF-8 and re-encodes, which is lossy. The copy
        // must be byte-identical or the installed plugin ships a corrupted asset.
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const pluginDir = join(tmpDir, 'plugin');
        const assetsDir = join(pluginDir, 'skills', 'a', 'assets');
        mkdirSync(assetsDir, { recursive: true });
        writeFileSync(join(pluginDir, 'skills', 'a', 'SKILL.md'), '---\nname: a\n---\n# A\n');
        const binary = Buffer.from([0xff, 0xfe, 0x41, 0x80, 0x90, 0xc3, 0x28, 0xa0]);
        writeFileSync(join(assetsDir, 'helper'), binary);

        const outDir = join(tmpDir, '.superskill-stage');
        mapPluginToCanonical(pluginDir, 'demo', outDir);

        const copied = readFileSync(join(outDir, 'skills', 'demo-a', 'assets', 'helper'));
        expect(copied.equals(binary)).toBe(true);
    });

    it('maps commands → .superskill-stage/skills/<plugin>-<name>/SKILL.md (adapted as skill)', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const outDir = join(tmpDir, '.superskill-stage');
        const result = mapPluginToCanonical(FIXTURE_DIR, 'demo', outDir);

        expect(result.commands).toBe(1);
        expect(existsSync(join(outDir, 'skills', 'demo-run', 'SKILL.md'))).toBe(true);
        // Commands are ALSO published to the canonical commands/ tree: the
        // skills copy has no slash form for opencode, which reads
        // ~/.config/opencode/commands/<name>.md for `/name`.
        expect(existsSync(join(outDir, 'commands', 'demo-run.md'))).toBe(true);
    });

    it('maps agents → .superskill-stage/skills/<plugin>-<name>/SKILL.md (adapted as skill)', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const outDir = join(tmpDir, '.superskill-stage');
        const result = mapPluginToCanonical(FIXTURE_DIR, 'demo', outDir);

        expect(result.subagents).toBe(1);
        expect(existsSync(join(outDir, 'skills', 'demo-coder', 'SKILL.md'))).toBe(true);
        // No separate subagents/ directory
        expect(existsSync(join(outDir, 'subagents'))).toBe(false);
    });

    it('maps only configured artifact classes when a feature filter is provided', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const outDir = join(tmpDir, '.superskill-stage');
        const result = mapPluginToCanonical(FIXTURE_DIR, 'demo', outDir, { features: ['commands'] });

        expect(result.skills).toBe(0);
        expect(result.commands).toBe(1);
        expect(result.subagents).toBe(0);
        expect(result.hooks).toBe(false);
        expect(result.mcp).toBe(false);
        expect(existsSync(join(outDir, 'skills', 'demo-run', 'SKILL.md'))).toBe(true);
        expect(existsSync(join(outDir, 'skills', 'demo-a', 'SKILL.md'))).toBe(false);
        expect(existsSync(join(outDir, 'skills', 'demo-coder', 'SKILL.md'))).toBe(false);
    });

    it('also publishes commands to the canonical commands/ tree OpenCode reads', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const outDir = join(tmpDir, '.superskill-stage');
        const result = mapPluginToCanonical(FIXTURE_DIR, 'demo', outDir, { features: ['commands'] });

        expect(result.commands).toBe(1);
        // Without this tree, the writer emits no command files and
        // opencode gets no /demo-run — its skills adaptation has no slash form.
        const commandPath = join(outDir, 'commands', 'demo-run.md');
        expect(existsSync(commandPath)).toBe(true);
        expect(readFileSync(commandPath, 'utf-8')).toBe(
            readFileSync(join(outDir, 'skills', 'demo-run', 'SKILL.md'), 'utf-8'),
        );
    });

    it('returns zero counts for missing hooks.json and mcp.json', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const outDir = join(tmpDir, '.superskill-stage');
        const result = mapPluginToCanonical(FIXTURE_DIR, 'demo', outDir);

        expect(result.hooks).toBe(false);
        expect(result.mcp).toBe(false);
    });

    it('copies hooks.json when present', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        // Create a plugin with hooks.json
        const pluginDir = join(tmpDir, 'plugin-with-hooks');
        mkdirSync(pluginDir, { recursive: true });
        writeFileSync(join(pluginDir, 'hooks.json'), '{"hooks":{}}');
        writeFileSync(join(pluginDir, 'plugin.json'), '{"name":"with-hooks"}');

        const outDir = join(tmpDir, '.superskill-stage');
        const result = mapPluginToCanonical(pluginDir, 'has-hooks', outDir);

        expect(result.hooks).toBe(true);
        expect(existsSync(join(outDir, 'hooks.json'))).toBe(true);
    });

    it('writes hooks in canonical format (no cross-plugin deep-merge)', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const pluginDir = join(tmpDir, 'plugin-with-hooks');
        mkdirSync(pluginDir, { recursive: true });
        writeFileSync(
            join(pluginDir, 'hooks.json'),
            JSON.stringify({
                hooks: {
                    PreToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'plugin-hook' }] }],
                    Stop: [{ hooks: [{ type: 'command', command: 'plugin-stop' }] }],
                },
            }),
        );

        const outDir = join(tmpDir, '.superskill-stage');
        // Pre-existing hooks.json should be cleaned up, not merged
        mkdirSync(outDir, { recursive: true });
        writeFileSync(
            join(outDir, 'hooks.json'),
            JSON.stringify({ n: { preToolUse: [{ type: 'command', command: 'stale' }] } }),
        );

        mapPluginToCanonical(pluginDir, 'has-hooks', outDir);

        const written = JSON.parse(readFileSync(join(outDir, 'hooks.json'), 'utf-8'));
        // Only the plugin's hooks, converted to canonical format, not merged with stale
        expect(written.hooks.preToolUse[0].command).toBe('plugin-hook');
        expect(written.hooks.preToolUse[0].matcher).toBe('Write');
        expect(written.hooks.stop[0].command).toBe('plugin-stop');
        expect(written.hooks.stop[0].matcher).toBeUndefined();
    });

    it('copies mcp.json when present', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const pluginDir = join(tmpDir, 'plugin-with-mcp');
        mkdirSync(pluginDir, { recursive: true });
        writeFileSync(join(pluginDir, 'mcp.json'), '{"mcpServers":{}}');
        writeFileSync(join(pluginDir, 'plugin.json'), '{"name":"with-mcp"}');

        const outDir = join(tmpDir, '.superskill-stage');
        const result = mapPluginToCanonical(pluginDir, 'has-mcp', outDir);

        expect(result.mcp).toBe(true);
        expect(existsSync(join(outDir, 'mcp.json'))).toBe(true);
    });

    it('writes mcp.json directly (no cross-plugin deep-merge)', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const pluginDir = join(tmpDir, 'plugin-with-mcp');
        mkdirSync(pluginDir, { recursive: true });
        writeFileSync(
            join(pluginDir, 'mcp.json'),
            JSON.stringify({
                mcpServers: {
                    plugin: { command: 'plugin-mcp' },
                },
            }),
        );

        const outDir = join(tmpDir, '.superskill-stage');
        mkdirSync(outDir, { recursive: true });
        writeFileSync(join(outDir, 'mcp.json'), JSON.stringify({ mcpServers: { stale: { command: 'stale-mcp' } } }));

        mapPluginToCanonical(pluginDir, 'has-mcp', outDir);

        const written = JSON.parse(readFileSync(join(outDir, 'mcp.json'), 'utf-8'));
        // Only the plugin's mcp, not merged with stale
        expect(written.mcpServers.plugin.command).toBe('plugin-mcp');
        expect(written.mcpServers.stale).toBeUndefined();
    });

    it('deepMerge skips a __proto__ key in source instead of polluting the prototype', () => {
        // Residual-proof negative: the source carries the full trigger (own `__proto__`
        // key with an object payload, as JSON.parse of a hostile plugin mcp.json yields)
        // alongside legitimate keys that must still merge. Mirrors the ts-utils 0.4.15 fix.
        const source = JSON.parse('{"__proto__":{"polluted":true},"mcpServers":{"plugin":{"command":"p"}}}');
        const merged = deepMerge({ mcpServers: { stale: { command: 's' } } }, source);

        expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
        expect(Object.keys(merged)).not.toContain('__proto__');
        expect((merged as Record<string, unknown>).polluted).toBeUndefined();
        expect(merged.mcpServers).toEqual({ stale: { command: 's' }, plugin: { command: 'p' } });
    });

    it('handles missing optional directories gracefully', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        // Plugin with only a plugin.json, no skills/commands/agents dirs
        const pluginDir = join(tmpDir, 'bare-plugin');
        mkdirSync(pluginDir, { recursive: true });
        writeFileSync(join(pluginDir, 'plugin.json'), '{"name":"bare"}');

        const outDir = join(tmpDir, '.superskill-stage');
        const result = mapPluginToCanonical(pluginDir, 'bare', outDir);

        expect(result.skills).toBe(0);
        expect(result.commands).toBe(0);
        expect(result.subagents).toBe(0);
        expect(result.hooks).toBe(false);
        expect(result.mcp).toBe(false);
    });

    it('preserves content of mapped files', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const outDir = join(tmpDir, '.superskill-stage');
        mapPluginToCanonical(FIXTURE_DIR, 'demo', outDir);

        const skillA = readFileSync(join(outDir, 'skills', 'demo-a', 'SKILL.md'), 'utf-8');
        expect(skillA).toContain('name: "demo-a"');
        expect(skillA).toContain('# demo-a');
        expect(skillA).toContain('This is skill A.');

        // Commands are now adapted as skills — content preserved in skills/ dir
        const cmd = readFileSync(join(outDir, 'skills', 'demo-run', 'SKILL.md'), 'utf-8');
        expect(cmd).toContain('Run a task.');
    });
    it('preserves plugin prefix in canonical names', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const outDir = join(tmpDir, '.superskill-stage');
        mapPluginToCanonical(FIXTURE_DIR, 'rd3', outDir);

        expect(existsSync(join(outDir, 'skills', 'rd3-a', 'SKILL.md'))).toBe(true);
        // Commands and agents now live in skills/ with adapted frontmatter
        expect(existsSync(join(outDir, 'skills', 'rd3-run', 'SKILL.md'))).toBe(true);
        expect(existsSync(join(outDir, 'skills', 'rd3-coder', 'SKILL.md'))).toBe(true);
    });

    it('injects the canonical name without clobbering a body `name:` line (fenced example)', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const pluginDir = join(tmpDir, 'plugin');
        const skillDir = join(pluginDir, 'skills', 'authoring');
        mkdirSync(skillDir, { recursive: true });
        // Frontmatter WITHOUT a name field; body contains a line-start `name:` inside
        // a fenced example — the canonical name must land in frontmatter, not there.
        writeFileSync(
            join(skillDir, 'SKILL.md'),
            [
                '---',
                'description: teaches skill authoring',
                '---',
                '',
                'Example frontmatter:',
                '',
                '```yaml',
                'name: my-example-skill',
                'description: example',
                '```',
            ].join('\n'),
        );

        const outDir = join(tmpDir, '.superskill-stage');
        mapPluginToCanonical(pluginDir, 'cc', outDir);

        const written = readFileSync(join(outDir, 'skills', 'cc-authoring', 'SKILL.md'), 'utf-8');
        expect(written).toContain('name: "cc-authoring"');
        expect(written).toContain('name: my-example-skill');
        expect(written.indexOf('name: "cc-authoring"')).toBeLessThan(written.indexOf('description: teaches'));
    });

    it('converts UserPromptSubmit (Claude Code native) to canonical beforeSubmitPrompt', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const pluginDir = join(tmpDir, 'plugin-with-hooks');
        mkdirSync(pluginDir, { recursive: true });
        writeFileSync(
            join(pluginDir, 'hooks.json'),
            JSON.stringify({
                hooks: {
                    UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'prompt-guard' }] }],
                },
            }),
        );

        const outDir = join(tmpDir, '.superskill-stage');
        mapPluginToCanonical(pluginDir, 'has-hooks', outDir);

        const written = JSON.parse(readFileSync(join(outDir, 'hooks.json'), 'utf-8'));
        // Un-normalized PascalCase would be silently dropped by the hook emitters.
        expect(written.hooks.beforeSubmitPrompt[0].command).toBe('prompt-guard');
        expect(written.hooks.UserPromptSubmit).toBeUndefined();
    });

    it('maps the real cc recovery skill to the installed id cc-grok-bot-register (task 0132)', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        // Regression for the double-prefix bug: the recovery skill's source directory was
        // named cc-grok-bot-register, which the existing plugin-prefix convention mapped to
        // cc-cc-grok-bot-register. R2 normalizes only that source name to grok-bot-register;
        // this exercises the actual plugins/cc source, not a fixture.
        const ccPluginDir = join(import.meta.dir, '..', '..', '..', 'plugins', 'cc');
        const outDir = join(tmpDir, '.superskill-stage');
        const result = mapPluginToCanonical(ccPluginDir, 'cc', outDir, { features: ['skills'] });
        const mapped = existsSync(join(outDir, 'skills', 'cc-grok-bot-register', 'SKILL.md'));
        expect(result.skills).toBeGreaterThan(0);
        expect(mapped).toBe(true);
        expect(existsSync(join(outDir, 'skills', 'cc-cc-grok-bot-register'))).toBe(false);
        const frontmatter = parseFrontmatter(
            readFileSync(join(outDir, 'skills', 'cc-grok-bot-register', 'SKILL.md'), 'utf-8'),
        );
        expect(frontmatter.data.name).toBe('cc-grok-bot-register');
        expect(String(frontmatter.data.description ?? '').length).toBeGreaterThan(20);
    });

    it('rejects plugin names that are not a single path segment', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const outDir = join(tmpDir, '.superskill-stage');

        expect(() => mapPluginToCanonical(FIXTURE_DIR, '../escape', outDir)).toThrow('single path segment');
        expect(() => mapPluginToCanonical(FIXTURE_DIR, 'nested/name', outDir)).toThrow('single path segment');
    });

    it('refuses an outputDir that equals the plugin path (would wipe the source)', () => {
        // Same failure class as packageSkill bug-038: clean-before-write of the
        // source tree itself deletes skills/ before anything is mapped.
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const pluginDir = join(tmpDir, 'plugin');
        mkdirSync(join(pluginDir, 'skills', 'alpha'), { recursive: true });
        writeFileSync(join(pluginDir, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\n---\n# A\n');

        expect(() => mapPluginToCanonical(pluginDir, 'demo', pluginDir)).toThrow('overlaps the source');
        // Source must survive the refused call.
        expect(existsSync(join(pluginDir, 'skills', 'alpha', 'SKILL.md'))).toBe(true);
    });

    it('refuses an outputDir that is an ancestor of the plugin path', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const pluginDir = join(tmpDir, 'plugin');
        mkdirSync(join(pluginDir, 'skills', 'alpha'), { recursive: true });
        writeFileSync(join(pluginDir, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\n---\n# A\n');

        expect(() => mapPluginToCanonical(pluginDir, 'demo', tmpDir)).toThrow('overlaps the source');
        expect(existsSync(join(pluginDir, 'skills', 'alpha', 'SKILL.md'))).toBe(true);
    });

    it('refuses an outputDir nested inside the plugin path', () => {
        // Even plugin/.superskill-stage nests under the source tree; clean-before-write of a
        // nested path is refused so a future scripts/ or skills/ collision cannot
        // silently destroy source content (matches packageSkill nesting policy).
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const pluginDir = join(tmpDir, 'plugin');
        mkdirSync(join(pluginDir, 'skills', 'alpha'), { recursive: true });
        writeFileSync(join(pluginDir, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\n---\n# A\n');
        const nestedOut = join(pluginDir, '.superskill-stage');

        expect(() => mapPluginToCanonical(pluginDir, 'demo', nestedOut)).toThrow('overlaps the source');
        expect(existsSync(join(pluginDir, 'skills', 'alpha', 'SKILL.md'))).toBe(true);
    });

    it('refuses outputDir that resolves to cwd (protected path)', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        expect(() => mapPluginToCanonical(FIXTURE_DIR, 'demo', process.cwd())).toThrow('protected path');
    });

    it('refuses outputDir that is a symlink to cwd (realpath protected path)', () => {
        // resolve() alone would accept a symlink whose string path is not cwd; realpath must catch it.
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const linkPath = join(tmpDir, 'cwd-link');
        try {
            symlinkSync(process.cwd(), linkPath);
        } catch {
            // Platforms that cannot create dir symlinks — skip without failing the suite.
            return;
        }
        expect(() => mapPluginToCanonical(FIXTURE_DIR, 'demo', linkPath)).toThrow('protected path');
    });

    it('setSkillName via map preserves CRLF frontmatter when rewriting the skill name', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const pluginDir = join(tmpDir, 'plugin');
        mkdirSync(join(pluginDir, 'skills'), { recursive: true });
        // CRLF skill with an existing name — rewrite must keep CRLF and not touch body `name:`.
        writeFileSync(
            join(pluginDir, 'skills', 'a.md'),
            '---\r\nname: old\r\ndescription: d\r\n---\r\n\r\n```\r\nname: example\r\n```\r\n',
        );
        const outDir = join(tmpDir, '.superskill-stage');
        mapPluginToCanonical(pluginDir, 'demo', outDir);
        const out = readFileSync(join(outDir, 'skills', 'demo-a', 'SKILL.md'), 'utf-8');
        expect(out).toContain('---\r\nname: "demo-a"\r\n');
        expect(out).toContain('name: example');
        expect(out.includes('name: old')).toBe(false);
    });

    // ── Directory layout (Claude Code standard) ──

    const DIR_FIXTURE_DIR = join(import.meta.dir, 'fixtures', 'plugin-dir');

    it('maps directory-layout skills (skills/<name>/SKILL.md)', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const outDir = join(tmpDir, '.superskill-stage');
        const result = mapPluginToCanonical(DIR_FIXTURE_DIR, 'demo', outDir);

        expect(result.skills).toBe(2);
        expect(existsSync(join(outDir, 'skills', 'demo-alpha', 'SKILL.md'))).toBe(true);
        expect(existsSync(join(outDir, 'skills', 'demo-beta', 'SKILL.md'))).toBe(true);
        const alpha = readFileSync(join(outDir, 'skills', 'demo-alpha', 'SKILL.md'), 'utf-8');
        expect(alpha).toContain('name: "demo-alpha"');
        expect(alpha).toContain('# alpha');
        expect(alpha).toContain('This is skill Alpha in directory layout.');
    });

    it('maps hooks from hooks/hooks.json subdirectory', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const outDir = join(tmpDir, '.superskill-stage');
        const result = mapPluginToCanonical(DIR_FIXTURE_DIR, 'demo', outDir);

        expect(result.hooks).toBe(true);
        const hooks = JSON.parse(readFileSync(join(outDir, 'hooks.json'), 'utf-8'));
        expect(hooks.hooks.stop).toBeDefined();
        expect(hooks.hooks.stop[0].command).toBe('echo stop');
        expect(hooks.hooks.stop[0].timeout).toBe(5);
    });

    it('maps directory-layout commands and agents as skills', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const outDir = join(tmpDir, '.superskill-stage');
        const result = mapPluginToCanonical(DIR_FIXTURE_DIR, 'demo', outDir);

        expect(result.commands).toBe(1);
        expect(result.subagents).toBe(1);
        // Commands and agents now adapted into skills/ directories
        expect(existsSync(join(outDir, 'skills', 'demo-run', 'SKILL.md'))).toBe(true);
        expect(existsSync(join(outDir, 'skills', 'demo-coder', 'SKILL.md'))).toBe(true);
    });

    it('copies skill subdirectories (references/) with reference rewriting', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const pluginDir = join(tmpDir, 'plugin');
        const skillDir = join(pluginDir, 'skills', 'my-skill');
        mkdirSync(join(skillDir, 'references'), { recursive: true });
        mkdirSync(join(skillDir, 'scripts', 'nested'), { recursive: true });
        writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: my-skill\n---\nUses cc:cc-skills here.');
        writeFileSync(join(skillDir, 'references', 'guide.md'), 'See cc:cc-agents for details.');
        writeFileSync(join(skillDir, 'scripts', 'nested', 'helper.ts'), 'console.log("cc:cc-hooks");');

        const outDir = join(tmpDir, '.superskill-stage');
        const result = mapPluginToCanonical(pluginDir, 'cc', outDir);

        expect(result.skills).toBe(1);
        // SKILL.md rewritten
        const skill = readFileSync(join(outDir, 'skills', 'cc-my-skill', 'SKILL.md'), 'utf-8');
        expect(skill).toContain('cc-cc-skills');
        // references/ subdir copied and rewritten
        const ref = readFileSync(join(outDir, 'skills', 'cc-my-skill', 'references', 'guide.md'), 'utf-8');
        expect(ref).toContain('cc-cc-agents');
        // scripts/ subdir (nested) copied and rewritten
        const script = readFileSync(join(outDir, 'skills', 'cc-my-skill', 'scripts', 'nested', 'helper.ts'), 'utf-8');
        expect(script).toContain('cc-cc-hooks');
    });

    // ── Plugin-level scripts staging (task 0090) ──

    it('stages plugin-level scripts/ into .superskill-stage/scripts/<plugin>/', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const pluginDir = join(tmpDir, 'plugin');
        const scriptsDir = join(pluginDir, 'scripts', 'anti-hallucination');
        mkdirSync(scriptsDir, { recursive: true });
        writeFileSync(join(scriptsDir, 'validate.ts'), '// validation logic');
        writeFileSync(join(scriptsDir, 'check.sh'), '#!/usr/bin/env bash\necho ok');

        const outDir = join(tmpDir, '.superskill-stage');
        const result = mapPluginToCanonical(pluginDir, 'cc', outDir);

        expect(result.scripts).toBe(2);
        const staged = join(outDir, 'scripts', 'cc', 'anti-hallucination');
        expect(readFileSync(join(staged, 'validate.ts'), 'utf-8')).toBe('// validation logic');
        expect(readFileSync(join(staged, 'check.sh'), 'utf-8')).toBe('#!/usr/bin/env bash\necho ok');
        // Tree shape preserved — not flattened into skill dirs
        expect(existsSync(join(outDir, 'scripts', 'cc', 'anti-hallucination', 'validate.ts'))).toBe(true);
        // No per-skill duplication
        expect(existsSync(join(outDir, 'skills', 'cc-anti-hallucination'))).toBe(false);
    });

    it('stages a plugin-level lib/ inside the plugin tree and retargets a scripts-root import', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const pluginDir = join(tmpDir, 'plugin');
        mkdirSync(join(pluginDir, 'scripts'), { recursive: true });
        writeFileSync(join(pluginDir, 'scripts', 'entry.mjs'), 'import "../lib/run.generated.mjs";');
        // Content a skill-reference rewrite would alter if the copy were not verbatim.
        const libBody = 'export const ref = "cc:cc-hooks stays untouched";\n';
        mkdirSync(join(pluginDir, 'lib'), { recursive: true });
        writeFileSync(join(pluginDir, 'lib', 'run.generated.mjs'), libBody);

        const outDir = join(tmpDir, '.superskill-stage');
        const result = mapPluginToCanonical(pluginDir, 'sp', outDir);

        expect(result.scripts).toBe(1);
        expect(result.scriptLibs).toBe(1);
        // Inside the plugin's own root, so two lib-shipping plugins cannot collide.
        expect(readFileSync(join(outDir, 'scripts', 'sp', 'lib', 'run.generated.mjs'), 'utf-8')).toBe(libBody);
        // `scripts/` collapses, so a climb out of it loses exactly one level.
        expect(readFileSync(join(outDir, 'scripts', 'sp', 'entry.mjs'), 'utf-8')).toBe(
            'import "./lib/run.generated.mjs";',
        );
        expect(existsSync(join(outDir, 'scripts', 'lib'))).toBe(false);
    });

    it('retargets deep climbs out of scripts/ for the staged plugin root', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const pluginDir = join(tmpDir, 'plugin');
        mkdirSync(join(pluginDir, 'scripts', 'hooks'), { recursive: true });
        mkdirSync(join(pluginDir, 'scripts', 'feature', 'tests'), { recursive: true });
        writeFileSync(
            join(pluginDir, 'scripts', 'hooks', 'session.ts'),
            [
                "import { a } from '../../lib/env';",
                "export const b = await import('../../lib/session');",
                'export * from "../../lib/policy";',
            ].join('\n'),
        );
        writeFileSync(join(pluginDir, 'scripts', 'feature', 'deep.ts'), "import { c } from '../../../lib/env';");
        // Residual-proof negative: a climb that stays inside the scripts tree must not move.
        writeFileSync(
            join(pluginDir, 'scripts', 'feature', 'tests', 'unit.test.ts'),
            "import { d } from '../lib/env';",
        );
        mkdirSync(join(pluginDir, 'lib'), { recursive: true });
        writeFileSync(join(pluginDir, 'lib', 'env.ts'), 'export const a = 1;');

        const outDir = join(tmpDir, '.superskill-stage');
        mapPluginToCanonical(pluginDir, 'sp', outDir);

        const hooksStaged = readFileSync(join(outDir, 'scripts', 'sp', 'hooks', 'session.ts'), 'utf-8');
        expect(hooksStaged).toContain("from '../lib/env'");
        expect(hooksStaged).toContain("import('../lib/session')");
        expect(hooksStaged).toContain('from "../lib/policy"');
        expect(readFileSync(join(outDir, 'scripts', 'sp', 'feature', 'deep.ts'), 'utf-8')).toBe(
            "import { c } from '../../lib/env';",
        );
        expect(readFileSync(join(outDir, 'scripts', 'sp', 'feature', 'tests', 'unit.test.ts'), 'utf-8')).toBe(
            "import { d } from '../lib/env';",
        );
    });

    it('returns scripts: 0 when plugin has no scripts/ directory', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const pluginDir = join(tmpDir, 'plugin');
        mkdirSync(join(pluginDir, 'skills', 'a'), { recursive: true });
        writeFileSync(join(pluginDir, 'skills', 'a', 'SKILL.md'), '---\nname: a\n---\nok');

        const outDir = join(tmpDir, '.superskill-stage');
        const result = mapPluginToCanonical(pluginDir, 'cc', outDir);

        expect(result.scripts).toBe(0);
        expect(result.scriptLibs).toBe(0);
        // No scripts/ dir created in output
        expect(existsSync(join(outDir, 'scripts'))).toBe(false);
    });

    it('maps hostile flat filenames to one YAML name scalar with or without frontmatter', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-'));
        const pluginDir = join(tmpDir, 'plugin');
        const skillsDir = join(pluginDir, 'skills');
        mkdirSync(skillsDir, { recursive: true });
        const names = ['bad:\nallowed-tools: [Bash] # "one" \\tail', 'raw:\nallowed-tools: [Bash] # "two" \\tail'];
        writeFileSync(join(skillsDir, `${names[0]}.md`), '---\ndescription: Existing\n---\n\nBody.');
        writeFileSync(join(skillsDir, `${names[1]}.md`), '# No frontmatter\n\nBody.');

        const outDir = join(tmpDir, '.superskill-stage');
        mapPluginToCanonical(pluginDir, 'demo', outDir);

        for (const name of names) {
            const expectedName = `demo-${name}`;
            const content = readFileSync(join(outDir, 'skills', expectedName, 'SKILL.md'), 'utf-8');
            const parsed = parseFrontmatter(content);
            expect(parsed.data.name).toBe(expectedName);
            expect(parsed.data['allowed-tools']).toBeUndefined();
        }
    });

    it('preserves pstack-shaped skill resource closure (playbooks, worker.md, scripts mode, binary) and rewrites sibling links', () => {
        // Pinned upstream snapshot: pstack@0.15.51 (643 files, sha256: d2c0b6f69d82f89060e16f856e6ee8f5f2b850a25342c772c93e2c4d92fbd2bd)
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-pstack-'));
        const pluginDir = join(tmpDir, 'pstack');
        const potetoDir = join(pluginDir, 'skills', 'poteto-mode');
        const noProseDir = join(pluginDir, 'skills', 'no-prose');
        mkdirSync(join(potetoDir, 'playbooks'), { recursive: true });
        mkdirSync(join(potetoDir, 'references'), { recursive: true });
        mkdirSync(join(potetoDir, 'scripts'), { recursive: true });
        mkdirSync(join(potetoDir, '.git'), { recursive: true });
        mkdirSync(join(potetoDir, '__pycache__'), { recursive: true });
        mkdirSync(noProseDir, { recursive: true });

        writeFileSync(join(pluginDir, 'plugin.json'), JSON.stringify({ name: 'pstack', version: '0.15.51' }));
        writeFileSync(
            join(potetoDir, 'SKILL.md'),
            '---\nname: poteto-mode\ndescription: Rigorous workflow\ndisable-model-invocation: true\n---\n\n' +
                'Read `worker.md` before anything else. Follow `playbooks/eval.md`.\n',
        );
        writeFileSync(join(potetoDir, 'worker.md'), 'Worker rules: Read <path>/worker.md before anything else.\n');
        writeFileSync(join(potetoDir, 'playbooks', 'eval.md'), '# Eval Playbook\nBlinded grading.\n');
        writeFileSync(
            join(potetoDir, 'playbooks', 'babysit.md'),
            'Verify each claim per `../references/bugbot-triage.md`.\n',
        );
        writeFileSync(join(potetoDir, 'references', 'bugbot-triage.md'), '# Bugbot Triage\n');
        const auditScript = join(potetoDir, 'scripts', 'worktree-audit.sh');
        writeFileSync(auditScript, '#!/usr/bin/env sh\necho ok\n');
        chmodSync(auditScript, 0o755);
        const binaryAsset = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]);
        writeFileSync(join(potetoDir, 'references', 'diagram.png'), binaryAsset);
        // VCS / OS / cache metadata must be skipped
        writeFileSync(join(potetoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
        writeFileSync(join(potetoDir, '__pycache__', 'mod.pyc'), 'junk');
        writeFileSync(join(potetoDir, '.DS_Store'), 'junk');

        writeFileSync(
            join(noProseDir, 'SKILL.md'),
            '---\nname: no-prose\ndescription: Minimal prose skill\n---\n\n' +
                'Follow the [Eval playbook](../poteto-mode/playbooks/eval.md) and [Worker](../poteto-mode/worker.md).\n',
        );

        const outDir = join(tmpDir, '.superskill-stage');
        const result = mapPluginToCanonical(pluginDir, 'pstack', outDir);

        expect(result.skills).toBe(2);
        const outPoteto = join(outDir, 'skills', 'pstack-poteto-mode');
        const outSkill = readFileSync(join(outPoteto, 'SKILL.md'), 'utf-8');
        expect(parseFrontmatter(outSkill).data.name).toBe('pstack-poteto-mode');
        expect(parseFrontmatter(outSkill).data['disable-model-invocation']).toBe(true);
        expect(readFileSync(join(outPoteto, 'worker.md'), 'utf-8')).toContain('Read <path>/worker.md');
        expect(readFileSync(join(outPoteto, 'playbooks', 'eval.md'), 'utf-8')).toContain('Eval Playbook');
        expect(readFileSync(join(outPoteto, 'playbooks', 'babysit.md'), 'utf-8')).toContain(
            '../references/bugbot-triage.md',
        );
        expect(readFileSync(join(outPoteto, 'references', 'diagram.png')).equals(binaryAsset)).toBe(true);
        expect(statSync(join(outPoteto, 'scripts', 'worktree-audit.sh')).mode & 0o111).toBe(0o111);
        expect(existsSync(join(outPoteto, '.git'))).toBe(false);
        expect(existsSync(join(outPoteto, '__pycache__'))).toBe(false);
        expect(existsSync(join(outPoteto, '.DS_Store'))).toBe(false);

        const outNoProse = readFileSync(join(outDir, 'skills', 'pstack-no-prose', 'SKILL.md'), 'utf-8');
        expect(outNoProse).toContain('../pstack-poteto-mode/playbooks/eval.md');
        expect(outNoProse).toContain('../pstack-poteto-mode/worker.md');
    });

    it('rejects symbolic links inside a skill directory instead of reading or copying them', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-sym-'));
        const outside = join(tmpDir, 'outside.txt');
        writeFileSync(outside, 'secret');
        const pluginDir = join(tmpDir, 'plugin');
        const skillDir = join(pluginDir, 'skills', 'a');
        mkdirSync(join(skillDir, 'playbooks'), { recursive: true });
        writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: a\n---\nok');
        symlinkSync(outside, join(skillDir, 'playbooks', 'escape.md'));

        expect(() => mapPluginToCanonical(pluginDir, 'demo', join(tmpDir, '.superskill-stage'))).toThrow(
            'symbolic link',
        );
    });

    it('rejects special (non-regular) files such as FIFOs inside a skill directory', () => {
        tmpDir = mkdtempSync(join(tmpdir(), 'superskill-mapper-fifo-'));
        const pluginDir = join(tmpDir, 'plugin');
        const skillDir = join(pluginDir, 'skills', 'a');
        mkdirSync(skillDir, { recursive: true });
        writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: a\n---\nok');
        const fifoPath = join(skillDir, 'pipe.fifo');
        const mkfifo = Bun.spawnSync(['mkfifo', fifoPath]);
        if (mkfifo.exitCode !== 0) return;

        expect(() => mapPluginToCanonical(pluginDir, 'demo', join(tmpDir, '.superskill-stage'))).toThrow(
            'special (non-regular) file',
        );
    });
});
