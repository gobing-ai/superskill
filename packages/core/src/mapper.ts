import {
    chmodSync,
    cpSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { findFrontmatterBounds } from './content/frontmatter';
import { CLAUDE_TO_CANONICAL_EVENT } from './content/hook-events';
import { assertSafePathSegment } from './content/identity';
import { isLexicallyContained, pathIsOrUnder, pathsNestOrEqual } from './content/paths';
import { adaptCommandToSkill } from './pipeline/adapt-command';
import { adaptSubagentToSkill } from './pipeline/adapt-subagent';
import { rewritePluginTreeMarkdownLinks } from './pipeline/rewrite-plugin-tree-links';
import { rewriteSkillReferences } from './pipeline/rewrite-references';
import { quoteYaml } from './pipeline/yaml-utils';

type JsonObject = Record<string, unknown>;

/** Result summary from mapping a plugin to the canonical .rulesync/ layout. */
export interface MapResult {
    skills: number;
    commands: number;
    subagents: number;
    magents: number;
    hooks: boolean;
    mcp: boolean;
    /** Number of files staged from the plugin-level scripts/ tree. */
    scripts: number;
    /** Number of files staged from the plugin-level lib/ sibling (runtime assets). */
    scriptLibs: number;
}

/** Configurable plugin artifact classes accepted by `superskill.jsonc`. */
export type MapFeature = 'skills' | 'commands' | 'subagents' | 'hooks' | 'mcp';

/** Optional mapper feature filter; omitted means all artifact classes. */
export interface MapOptions {
    features?: readonly MapFeature[];
}

/**
 * Convert a Claude Code-format hooks object to the rulesync canonical format.
 *
 * Claude Code wraps hooks in `{ hooks: { PascalCase: [{ matcher, hooks: [...] }] } }`.
 * Rulesync expects `{ n: { camelCase: [{ type, command, matcher, timeout }] } }`.
 */
function convertClaudeHooksToCanonical(claudeJson: JsonObject): JsonObject {
    const claudeHooks = claudeJson.hooks as JsonObject | undefined;
    if (!claudeHooks || typeof claudeHooks !== 'object') return claudeJson;

    const canonical: Record<string, unknown[]> = {};
    for (const [claudeEvent, matcherEntries] of Object.entries(claudeHooks)) {
        const canonicalEvent = CLAUDE_TO_CANONICAL_EVENT[claudeEvent] ?? claudeEvent;
        if (!Array.isArray(matcherEntries)) continue;

        const defs: unknown[] = [];
        for (const entry of matcherEntries) {
            if (typeof entry !== 'object' || entry === null) continue;
            const e = entry as JsonObject;
            const hookList = e.hooks;
            if (Array.isArray(hookList)) {
                // Claude Code format: nested { matcher, hooks: [...] }
                const matcher = e.matcher;
                for (const hook of hookList) {
                    if (typeof hook !== 'object' || hook === null) continue;
                    const h = hook as JsonObject;
                    const def: JsonObject = { ...h };
                    if (matcher !== undefined && matcher !== '*') {
                        def.matcher = matcher;
                    }
                    defs.push(def);
                }
            } else {
                // Already-canonical flat format: { type, command, matcher } directly
                defs.push({ ...e });
            }
        }
        if (defs.length > 0) {
            canonical[canonicalEvent] = defs;
        }
    }
    // Preserve top-level metadata (e.g. minCliVersion) alongside the converted hooks block.
    const { hooks: _dropped, ...rest } = claudeJson;
    return { ...rest, hooks: canonical };
}

/** Update the `name:` frontmatter field to the prefixed canonical name.
 *  If no `name:` field exists, insert one after the opening `---`. Edits are
 *  scoped to the frontmatter block so a line-start `name:` in the body (e.g.
 *  inside a fenced example) is never clobbered. Uses {@link findFrontmatterBounds}
 *  so LF and CRLF delimiters match the rest of the frontmatter stack. */
function setSkillName(content: string, newName: string): string {
    const bounds = findFrontmatterBounds(content);
    if (!bounds) {
        // No frontmatter block — prepend one (mirrors the command/subagent stub path).
        return `---\nname: ${quoteYaml(newName)}\n---\n\n${content}`;
    }
    const opener = content.slice(0, bounds.rawStart);
    const raw = content.slice(bounds.rawStart, bounds.rawEnd);
    const eol = opener.includes('\r\n') || raw.includes('\r\n') ? '\r\n' : '\n';
    const lines = raw.length === 0 ? [] : raw.split(/\r?\n/);
    // Drop every existing name: line — the mapper owns the canonical name.
    const rest = lines.filter((line) => !/^name:\s*/.test(line));
    const newYaml = [`name: ${quoteYaml(newName)}`, ...rest].join(eol);
    return opener + newYaml + content.slice(bounds.rawEnd);
}

/**
 * Map a Claude Code plugin directory into the `.rulesync/skills/` canonical layout
 * for `rulesync.generate()`.
 *
 * All entities — skills, commands, and subagents — are mapped into skill
 * directories under `.rulesync/skills/<plugin>-<name>/SKILL.md`. Commands and
 * subagents are adapted (frontmatter injection, reference rewriting) before
 * writing. This "downgrade to skills" design is required because rulesync's
 * `commands`/`subagents` features have non-uniform target coverage (empirically
 * verified against rulesync 8.29.0), while `skills` emits uniformly.
 *
 * - Skills: `skills/<name>/SKILL.md` → `.rulesync/skills/<plugin>-<name>/SKILL.md` (+ subdirs)
 * - Commands: `commands/<name>.md` → `.rulesync/skills/<plugin>-<name>/SKILL.md` (adapted)
 * - Subagents: `agents/<name>.md` → `.rulesync/skills/<plugin>-<name>/SKILL.md` (adapted)
 * - hooks.json is converted from Claude Code format to rulesync canonical format and
 *   written directly (no cross-plugin merge — output dir is cleaned before mapping)
 * - mcp.json is deep-merged with existing output files (if any remain after cleanup)
 *
 * Missing optional directories (e.g. no `agents/`, no `hooks.json`) are handled
 * gracefully — nothing is created for absent inputs.
 * Pi and Codex additionally receive native agent files at install time (adapted from
 * `agents/*.md` in `install.ts`, not via this mapper) - the skill floor here is the
 * universal base; the native dispatch is an additive overlay for those two targets.
 */
export function mapPluginToRulesync(
    pluginPath: string,
    pluginName: string,
    outputDir: string,
    options: MapOptions = {},
): MapResult {
    assertSafePathSegment(pluginName, 'plugin name');
    // Guard against destructive recursive deletes: reject paths that resolve
    // to filesystem root, home dir, or cwd — a CLI bug or bad --output could
    // otherwise destroy user data irrecoverably.
    assertSafeOutputDir(outputDir);
    // Same class as packageSkill bug-038: clean-before-write of an output that
    // nests with the plugin tree deletes the source before anything is mapped.
    const resolvedOut = resolve(outputDir);
    const resolvedPlugin = resolve(pluginPath);
    if (pathsNestOrEqual(resolvedOut, resolvedPlugin)) {
        throw new Error(
            `Refusing to map plugin '${pluginName}': output directory '${resolvedOut}' overlaps the source ` +
                `plugin directory '${resolvedPlugin}' — cleaning it would delete the source. ` +
                `Pass an outputDir outside the plugin directory.`,
        );
    }
    // Clean the output directory to prevent stale data from previous installs
    // leaking into this plugin's mapping.
    if (existsSync(outputDir)) {
        rmSync(outputDir, { recursive: true, force: true });
    }
    mkdirSync(outputDir, { recursive: true });
    const result: MapResult = {
        skills: 0,
        commands: 0,
        subagents: 0,
        magents: 0,
        hooks: false,
        mcp: false,
        scripts: 0,
        scriptLibs: 0,
    };
    const features = new Set<MapFeature>(options.features ?? ['skills', 'commands', 'subagents', 'hooks', 'mcp']);

    // Skills: two layouts are supported — flat (`skills/<name>.md`) and the
    // Claude Code standard directory layout (`skills/<name>/SKILL.md`).
    // All safe in-tree files and subdirectories (e.g. playbooks/, worker.md,
    // scripts/, references/, templates/, assets/) are copied and reference-rewritten
    // alongside SKILL.md, while protecting canonical SKILL.md and skipping VCS/cache metadata.
    const skillsDir = join(pluginPath, 'skills');
    if (features.has('skills') && existsSync(skillsDir)) {
        const skillsOut = join(outputDir, 'skills');
        interface SkillSourceEntry {
            skillName: string;
            sourcePath: string;
            sourceDir: string | null;
        }
        const collectedSkills: SkillSourceEntry[] = [];
        const siblingSkillNames = new Set<string>();

        for (const entry of readdirSync(skillsDir)) {
            const entryPath = join(skillsDir, entry);
            const entryStat = lstatSync(entryPath);
            if (entryStat.isSymbolicLink()) {
                throw new Error(`Refusing symbolic link in plugin tree: ${entryPath}`);
            }

            if (entryStat.isFile() && entry.endsWith('.md')) {
                const skillName = entry.replace(/\.md$/, '');
                collectedSkills.push({ skillName, sourcePath: entryPath, sourceDir: null });
                siblingSkillNames.add(skillName);
            } else if (entryStat.isDirectory()) {
                const dirSkillPath = join(entryPath, 'SKILL.md');
                if (!existsSync(dirSkillPath)) continue;
                const skillStat = lstatSync(dirSkillPath);
                if (skillStat.isSymbolicLink()) {
                    throw new Error(`Refusing symbolic link in plugin tree: ${dirSkillPath}`);
                }
                if (!skillStat.isFile()) {
                    throw new Error(`Refusing special (non-regular) file in plugin tree: ${dirSkillPath}`);
                }
                collectedSkills.push({ skillName: entry, sourcePath: dirSkillPath, sourceDir: entryPath });
                siblingSkillNames.add(entry);
            } else if (!entryStat.isFile()) {
                throw new Error(`Refusing special (non-regular) file in plugin tree: ${entryPath}`);
            }
        }

        for (const { skillName, sourcePath, sourceDir } of collectedSkills) {
            const expectedName = `${pluginName}-${skillName}`;
            const dir = join(skillsOut, expectedName);
            mkdirSync(dir, { recursive: true });
            const rawContent = readFileSync(sourcePath, 'utf-8');
            const content = rewritePluginTreeMarkdownLinks(
                rewriteSkillReferences(setSkillName(rawContent, expectedName), pluginName),
                pluginName,
                siblingSkillNames,
                0,
            );
            writeFileSync(join(dir, 'SKILL.md'), content);

            if (sourceDir) {
                copyAndRewriteDirectory(sourceDir, dir, pluginName, {
                    skipRootFiles: new Set(['SKILL.md']),
                    skipDirs: SKIP_RESOURCE_DIRS,
                    skipFiles: SKIP_RESOURCE_FILES,
                    siblingSkillNames,
                    resourceDepth: 0,
                    sourceRoot: sourceDir,
                    destRoot: dir,
                });
            }
            result.skills++;
        }
    }

    // Commands: adapt each .md into a skill directory → skills/<plugin>-<cmd>/SKILL.md,
    // and publish it to rulesync's canonical commands/ tree as well. The skills
    // copy is what codex/pi/antigravity slash-expose (via ~/.agents/skills); the
    // commands/ copy is what a target with no slash form in its skills adaptation
    // needs — opencode reads ~/.config/opencode/commands/<name>.md for `/name`.
    // rulesync decides per target whether to emit it, so writing the tree is safe
    // for every rulesync target (the install passes `commands` to opencode only).
    const commandsDir = join(pluginPath, 'commands');
    if (features.has('commands') && existsSync(commandsDir)) {
        const skillsOut = join(outputDir, 'skills');
        const commandsOut = join(outputDir, 'commands');
        for (const entry of readdirSync(commandsDir)) {
            if (!entry.endsWith('.md')) continue;
            const cmdName = entry.replace(/\.md$/, '');
            const expectedName = `${pluginName}-${cmdName}`;
            const dir = join(skillsOut, expectedName);
            mkdirSync(dir, { recursive: true });
            const source = readFileSync(join(commandsDir, entry), 'utf-8');
            const adapted = adaptCommandToSkill(source, expectedName, pluginName);
            writeFileSync(join(dir, 'SKILL.md'), adapted);
            // rulesync strips the skill-only `name:` / `disable-model-invocation:`
            // fields and keys the emitted command off this filename.
            mkdirSync(commandsOut, { recursive: true });
            writeFileSync(join(commandsOut, `${expectedName}.md`), adapted);
            result.commands++;
        }
    }

    // Subagents: adapt each agent .md into a skill directory → skills/<plugin>-<agent>/SKILL.md
    const agentsDir = join(pluginPath, 'agents');
    if (features.has('subagents') && existsSync(agentsDir)) {
        const skillsOut = join(outputDir, 'skills');
        for (const entry of readdirSync(agentsDir)) {
            if (!entry.endsWith('.md')) continue;
            const agentName = entry.replace(/\.md$/, '');
            const expectedName = `${pluginName}-${agentName}`;
            const dir = join(skillsOut, expectedName);
            mkdirSync(dir, { recursive: true });
            const source = readFileSync(join(agentsDir, entry), 'utf-8');
            const adapted = adaptSubagentToSkill(source, expectedName, pluginName);
            writeFileSync(join(dir, 'SKILL.md'), adapted);
            result.subagents++;
        }
    }

    // Magents from the plugin tree (optional) — the only discovery root (ADR-041).
    result.magents += stageMagentsFromDir(join(pluginPath, 'magents'), pluginName, outputDir);

    // hooks.json — convert from Claude Code format to rulesync canonical format.
    const hooksRootPath = join(pluginPath, 'hooks.json');
    const hooksSubdirPath = join(pluginPath, 'hooks', 'hooks.json');
    const hooksPath = existsSync(hooksRootPath) ? hooksRootPath : hooksSubdirPath;
    if (existsSync(hooksPath)) {
        if (features.has('hooks')) {
            const claudeHooks = readJsonObject(hooksPath);
            const canonical = convertClaudeHooksToCanonical(claudeHooks);
            writeFileSync(join(outputDir, 'hooks.json'), `${JSON.stringify(canonical, null, 4)}\n`);
            result.hooks = true;
        } else {
            // Preserve an explicit empty desired state so surrogate emitters can prune
            // hooks previously owned by this plugin during a feature-disabled reinstall.
            writeFileSync(join(outputDir, 'hooks.json'), `${JSON.stringify({ hooks: {} }, null, 4)}\n`);
        }
    }

    // mcp.json — check both the plugin root and `mcp/mcp.json` for symmetry.
    const mcpRootPath = join(pluginPath, 'mcp.json');
    const mcpSubdirPath = join(pluginPath, 'mcp', 'mcp.json');
    const mcpPath = existsSync(mcpRootPath) ? mcpRootPath : mcpSubdirPath;
    if (features.has('mcp') && existsSync(mcpPath)) {
        deepMergeJsonFile(mcpPath, join(outputDir, 'mcp.json'));
        result.mcp = true;
    }

    // Plugin-level scripts — staged into .rulesync/scripts/<plugin>/ for rulesync +
    // hermes target classes. Native targets (claude/omp/grok) receive the full plugin
    // tree including scripts/ through their own plugin install CLIs — no staging needed.
    // See task 0090 + Entrypoint Contract v1 (task 0089).
    //
    // Staging drops the `scripts/` level (`scripts/<rest>` → `<plugin>/<rest>`), so a relative
    // specifier that climbs out of scripts/ must climb one level less — see
    // {@link rewriteStagedScriptReferences}.
    const pluginScriptsDir = join(pluginPath, 'scripts');
    if (existsSync(pluginScriptsDir)) {
        const scriptsOut = join(outputDir, 'scripts', pluginName);
        copyAndRewriteDirectory(pluginScriptsDir, scriptsOut, pluginName, 0);
        result.scripts = countFilesInDir(scriptsOut);
    }

    // Plugin-level runtime library — a plugin may ship a `lib/` sibling next to `scripts/` that
    // its entrypoints import relatively (`../lib/<file>` from `scripts/`, `../../lib/<file>` from
    // `scripts/<feature>/`). Stage it inside the plugin's own staged root so those imports resolve
    // without a shared `scripts/lib/` leaf that two plugins would collide in. Verbatim copy: lib
    // output is generated, and the skill-reference rewrite could corrupt bundle content.
    const pluginLibDir = join(pluginPath, 'lib');
    if (existsSync(pluginLibDir)) {
        const libOut = join(outputDir, 'scripts', pluginName, 'lib');
        cpSync(pluginLibDir, libOut, { recursive: true });
        result.scriptLibs = countFilesInDir(libOut);
    }

    return result;
}

/**
 * Rewrite one staged script file for the `scripts/` → `<plugin>/` collapse.
 *
 * `plugins/<p>/scripts/<rest>` stages to `<plugin>/<rest>`, dropping one directory level. A
 * specifier that climbs `P` levels from a file `D` levels deep inside `scripts/` therefore lands
 * one level lower than the source did whenever `P > D`, so it loses exactly one climb (`./` when
 * that reaches zero). Climbs that stay inside the scripts tree (`P <= D`) are untouched.
 */
function rewriteStagedScriptReferences(content: string, pluginName: string, depth: number): string {
    return rewriteSkillReferences(content, pluginName).replace(
        /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(['"])((?:\.\.\/)+)([^'"]*)\2/g,
        (match, prefix: string, quote: string, climbs: string, rest: string) => {
            const levels = climbs.split('../').length - 1;
            if (levels <= depth) return match;
            const next = levels - 1;
            const target = next === 0 ? `./${rest}` : `${'../'.repeat(next)}${rest}`;
            return `${prefix}${quote}${target}${quote}`;
        },
    );
}

function deepMergeJsonFile(sourcePath: string, targetPath: string): void {
    const source = readJsonObject(sourcePath);
    const target = existsSync(targetPath) ? readJsonObject(targetPath) : {};
    const merged = deepMerge(target, source);

    writeFileSync(targetPath, `${JSON.stringify(merged, null, 4)}\n`);
}

function readJsonObject(path: string): JsonObject {
    let value: unknown;
    try {
        value = JSON.parse(readFileSync(path, 'utf-8'));
    } catch (e) {
        throw new Error(`Failed to parse JSON in ${path}: ${e instanceof Error ? e.message : String(e)}`);
    }

    if (!isJsonObject(value)) {
        throw new Error(`Expected JSON object in ${path}`);
    }

    return value;
}

/**
 * Recursive JSON-object merge. `source` keys win; nested objects merge per level.
 * A `__proto__` key in `source` is skipped — assignment would invoke the inherited
 * setter and hand the result an attacker-controlled prototype (mirrors the
 * ts-utils 0.4.15 `deepMerge` fix). Exported for direct unit testing.
 */
export function deepMerge(target: JsonObject, source: JsonObject): JsonObject {
    const merged: JsonObject = { ...target };

    for (const [key, value] of Object.entries(source)) {
        // Skip __proto__: assignment would invoke the inherited setter (mirrors ts-utils 0.4.15).
        if (key === '__proto__') continue;
        const existing = merged[key];
        merged[key] = isJsonObject(existing) && isJsonObject(value) ? deepMerge(existing, value) : value;
    }

    return merged;
}

function isJsonObject(value: unknown): value is JsonObject {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Resolve a path for safety comparison: `resolve`, then `realpath` when the
 * path exists so a symlink to home/cwd/root cannot bypass the protected-path
 * check via a benign path string.
 */
function resolveForSafety(path: string): string {
    const resolved = resolve(path);
    if (!existsSync(resolved)) return resolved;
    try {
        return realpathSync(resolved);
    } catch {
        // Broken symlink / race — compare with the non-real path (fail-closed only
        // when it still matches a protected string; missing realpath is not a pass).
        return resolved;
    }
}

/** Reject paths that would cause destructive recursive deletes if passed to rmSync. */
function assertSafeOutputDir(outputDir: string): void {
    const resolved = resolveForSafety(outputDir);
    const dangerous = [resolveForSafety(homedir()), resolveForSafety(process.cwd()), '/', '/home', '/Users'];
    for (const danger of dangerous) {
        if (resolved === danger) {
            throw new Error(
                `Refusing to delete output directory '${resolved}': resolves to a protected path ` +
                    `(home, cwd, or filesystem root). Use a subdirectory.`,
            );
        }
    }
}

/**
 * Stage `<pluginRoot>/magents/<kebab-name>/` packages into `.rulesync/magents/` as
 * `<plugin>-<name>` (ADR-041: the plugin tree is the only discovery root, and the prefix keeps
 * two plugins' personas from colliding).
 *
 * Magents are NOT downgraded to skills. Trees are preserved (CLAUDE.md, layers,
 * overrides/, rules/). Returns the count of packages staged. Missing dir → 0.
 */
export function stageMagentsFromDir(magentsDir: string, pluginName: string, outputDir: string): number {
    if (!existsSync(magentsDir)) return 0;
    const magentsOut = join(outputDir, 'magents');
    let count = 0;
    for (const entry of readdirSync(magentsDir)) {
        const sourceDir = join(magentsDir, entry);
        if (!lstatSync(sourceDir).isDirectory()) continue;
        assertSafePathSegment(entry, 'magent directory name');
        if (!/^[a-z][a-z0-9-]*$/.test(entry)) {
            throw new Error(`Invalid magent directory name '${entry}': must be kebab-case (lowercase, hyphens).`);
        }
        const stagedName = `${pluginName}-${entry}`;
        copyAndRewriteDirectory(sourceDir, join(magentsOut, stagedName), pluginName);
        count++;
    }
    return count;
}

/** VCS and runtime cache directories excluded when enumerating in-tree skill resources. */
const SKIP_RESOURCE_DIRS = new Set([
    '.git',
    '.hg',
    '.svn',
    '__pycache__',
    '.pytest_cache',
    '.mypy_cache',
    '.ruff_cache',
    'node_modules',
]);

/** OS/editor metadata files excluded when enumerating in-tree skill resources. */
const SKIP_RESOURCE_FILES = new Set(['.DS_Store', 'Thumbs.db']);

interface CopyRewriteOptions {
    stagedDepth?: number;
    skipRootFiles?: ReadonlySet<string>;
    skipDirs?: ReadonlySet<string>;
    skipFiles?: ReadonlySet<string>;
    siblingSkillNames?: ReadonlySet<string>;
    resourceDepth?: number;
    sourceRoot?: string;
    destRoot?: string;
}

/** Recursively copy a directory, rewriting skill references in text files.
 *  Binary files are copied byte-for-byte; symlinks and special files are rejected
 *  via `lstatSync` before reading, and path containment is enforced on both sides.
 *
 *  `stagedDepth` is the collapsing case only: plugin-level `scripts/` staging maps
 *  `scripts/<rest>` → `<plugin>/<rest>` and loses one directory level, so relative specifiers are
 *  retargeted with {@link rewriteStagedScriptReferences}. Skill resources and magents keep
 *  their depth and pass nothing for `stagedDepth`. */
function copyAndRewriteDirectory(
    source: string,
    destination: string,
    pluginName: string,
    depthOrOpts?: number | CopyRewriteOptions,
): void {
    const opts: CopyRewriteOptions =
        typeof depthOrOpts === 'number' ? { stagedDepth: depthOrOpts } : (depthOrOpts ?? {});
    const sourceRoot = opts.sourceRoot ?? source;
    const destRoot = opts.destRoot ?? destination;
    const resourceDepth = opts.resourceDepth ?? 0;

    mkdirSync(destination, { recursive: true });
    for (const entry of readdirSync(source)) {
        const srcPath = join(source, entry);
        const destPath = join(destination, entry);
        const stat = lstatSync(srcPath);
        if (stat.isSymbolicLink()) {
            throw new Error(`Refusing symbolic link in plugin tree: ${srcPath}`);
        }
        if (!isLexicallyContained(destRoot, destPath) || !pathIsOrUnder(sourceRoot, srcPath)) {
            throw new Error(`Path traversal detected while mapping: ${srcPath}`);
        }
        if (stat.isDirectory()) {
            if (opts.skipDirs?.has(entry)) continue;
            copyAndRewriteDirectory(srcPath, destPath, pluginName, {
                ...opts,
                stagedDepth: opts.stagedDepth === undefined ? undefined : opts.stagedDepth + 1,
                skipRootFiles: undefined,
                resourceDepth: resourceDepth + 1,
                sourceRoot,
                destRoot,
            });
        } else if (stat.isFile()) {
            if (opts.skipFiles?.has(entry)) continue;
            if (opts.skipRootFiles?.has(entry)) continue;
            const bytes = readFileSync(srcPath);
            // Only rewrite text files; copy binaries (images, fonts, archives) verbatim.
            if (isTextFile(entry, bytes)) {
                let content = bytes.toString('utf-8');
                content =
                    opts.stagedDepth === undefined
                        ? rewriteSkillReferences(content, pluginName)
                        : rewriteStagedScriptReferences(content, pluginName, opts.stagedDepth);
                if (opts.siblingSkillNames) {
                    content = rewritePluginTreeMarkdownLinks(
                        content,
                        pluginName,
                        opts.siblingSkillNames,
                        resourceDepth,
                    );
                }
                writeFileSync(destPath, content);
            } else {
                writeFileSync(destPath, bytes);
            }
            chmodSync(destPath, stat.mode & 0o777);
        } else {
            throw new Error(`Refusing special (non-regular) file in plugin tree: ${srcPath}`);
        }
    }
}

/** Heuristic: file is text if extension is known-text or content has no NUL bytes. */
const TEXT_EXTENSIONS = new Set([
    '.md',
    '.ts',
    '.js',
    '.json',
    '.yaml',
    '.yml',
    '.txt',
    '.sh',
    '.bash',
    '.py',
    '.rb',
    '.go',
    '.rs',
    '.java',
    '.c',
    '.cpp',
    '.h',
    '.css',
    '.html',
    '.xml',
    '.toml',
    '.ini',
    '.cfg',
    '.env',
    '.gitignore',
    '.dockerfile',
]);
function isTextFile(filename: string, bytes: Buffer): boolean {
    // lastIndexOf returns -1 for a dotless name, and slice(-1) would yield its last
    // character ('e' for `Makefile`) rather than an extension.
    const dot = filename.lastIndexOf('.');
    const ext = dot === -1 ? '' : filename.slice(dot);
    if (ext && TEXT_EXTENSIONS.has(ext)) return true;
    // Binary detection: NUL byte in first 8KB means binary.
    if (bytes.subarray(0, 8192).includes(0)) return false;
    // Undeclared extension: the caller rewrites text by decoding to UTF-8 and re-encoding,
    // so only claim text when that round-trip is lossless. A NUL-free binary (no early NUL,
    // no known extension) would otherwise be silently corrupted by the rewrite.
    return Buffer.from(bytes.toString('utf-8'), 'utf-8').equals(bytes);
}

/** Recursively count regular files in a directory. */
function countFilesInDir(root: string): number {
    let count = 0;
    const stack = [root];
    while (stack.length > 0) {
        const dir = stack.pop();
        if (!dir) continue;
        for (const entry of readdirSync(dir)) {
            const fullPath = join(dir, entry);
            const stat = lstatSync(fullPath);
            if (stat.isSymbolicLink()) continue;
            if (stat.isDirectory()) {
                stack.push(fullPath);
            } else {
                count++;
            }
        }
    }
    return count;
}
