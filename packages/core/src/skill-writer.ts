/**
 * Native skill and command writer (task 0193, ADR-048).
 *
 * Replaces the rulesync dependency for the only features superskill still delegated to it:
 * skills for Codex/Pi, OpenCode and both Antigravity targets, and OpenCode commands. The writer
 * keeps the exact output of rulesync 8.29.0 (golden fixtures in
 * `packages/core/tests/fixtures/skill-writer-golden.json`): frontmatter is filtered to the keys a
 * target reads and re-serialised with the `yaml` package, other files are copied byte-for-byte,
 * and `disable-model-invocation: true` is restored (plus Codex's `agents/openai.yaml` policy).
 *
 * One plan function computes every output file and its bytes; the writer writes exactly that plan,
 * so a dry-run records the same paths without touching the filesystem.
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { getEnvVar } from './env';
import { TARGET_GLOBAL_SKILLS_RELDIR, TARGET_SKILLS_RELDIR, type Target } from './targets';

/** Feature classes the skill writer emits. */
export type SkillWriterFeature = 'skills' | 'commands';

/** Options for {@link planSkillWrites} / {@link runSkillWriter}. */
export interface SkillWriterOptions {
    global: boolean;
    dryRun?: boolean;
    /** Accepted for call-site parity; the writer has no verbose output of its own. */
    verbose?: boolean;
    /** Override the output root. When omitted, global → HOME_DIR/homedir, project → cwd. */
    outputRoot?: string;
    /** Explicit root that keeps `global`'s scope layout (used by update planning). */
    root?: string;
    /** Optional home directory override for global planning. */
    homeDir?: string;
}

/** One planned output file. */
export interface PlannedSkillWrite {
    target: Target;
    /** Absolute output path. */
    path: string;
    /** Output path relative to the resolved root. */
    relPath: string;
    bytes: Buffer;
    /** Permission bits to apply when the file is executable. */
    mode: number;
}

/** Planned output of one skill-writer run. */
export interface SkillWriterPlan {
    root: string;
    effectiveGlobal: boolean;
    files: PlannedSkillWrite[];
    byTarget: Map<Target, string[]>;
}

/** Result of a skill-writer run — the fields callers read. */
export interface SkillWriterResult {
    skillsCount: number;
    skillsPaths: string[];
    commandsCount: number;
    commandsPaths: string[];
    subagentsCount: number;
    subagentsPaths: string[];
    hooksCount: number;
    hooksPaths: string[];
    mcpCount: number;
    mcpPaths: string[];
    rulesCount: number;
    rulesPaths: string[];
    ignoreCount: number;
    ignorePaths: string[];
    permissionsCount: number;
    permissionsPaths: string[];
    skills: string[];
    hasDiff: boolean;
}

/** Frontmatter keys each target keeps in `SKILL.md` (golden: skill-writer-golden.json). */
const SKILL_FRONTMATTER_KEYS: Record<string, readonly string[]> = {
    codex: ['name', 'description'],
    pi: ['name', 'description'],
    opencode: ['name', 'description', 'license', 'metadata'],
    'antigravity-cli': ['name', 'description'],
    'antigravity-ide': ['name', 'description'],
};

/** Frontmatter keys OpenCode keeps in a command `.md`. */
const COMMAND_FRONTMATTER_KEYS: readonly string[] = ['description'];

/** Targets whose skills carry Codex's explicit-only policy file (`agents/openai.yaml`). */
const CODEX_SKILL_TARGETS: ReadonlySet<string> = new Set(['codex', 'pi']);

/** Codex's per-skill policy file, relative to the skill directory. */
const CODEX_SKILL_POLICY_REL = 'agents/openai.yaml';
const CODEX_SKILL_POLICY = 'policy:\n  allow_implicit_invocation: false\n';

/** Split `---`-fenced frontmatter from the rest, or null when there is none. */
export function splitFrontmatter(content: string): { head: string; rest: string } | null {
    const match = /^---\r?\n([\s\S]*?)^---\s*(?:\r?\n|$)/m.exec(content);
    return match && match.index === 0 ? { head: match[1] ?? '', rest: content.slice(match[0].length) } : null;
}

function pickKeys(parsed: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key of keys) {
        if (Object.hasOwn(parsed, key) && parsed[key] !== undefined) out[key] = parsed[key];
    }
    return out;
}

/**
 * Rewrite a markdown file's frontmatter: keep only `keys` (target order), re-serialise with
 * `yaml`, and restore `disable-model-invocation: true` when the staged file declared it.
 * Returns null when the file has no parseable frontmatter (left untouched).
 */
export function filterFrontmatter(
    content: string,
    keys: readonly string[],
    options: { restoreExplicitOnly?: boolean } = {},
): { text: string; explicitOnly: boolean } | null {
    const front = splitFrontmatter(content);
    if (!front) return null;
    const parsed = parseFrontmatter(front.head);
    if (!parsed) return null;
    const explicitOnly =
        options.restoreExplicitOnly === true && /^disable-model-invocation:\s*true\s*$/m.test(front.head);
    let yaml = stringifyYaml(pickKeys(parsed, keys));
    if (explicitOnly) yaml += 'disable-model-invocation: true\n';
    return { text: `---\n${yaml}---\n${front.rest}`, explicitOnly };
}

function parseFrontmatter(head: string): Record<string, unknown> | null {
    try {
        const parsed = parseYaml(head);
        return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null;
    } catch {
        return null;
    }
}

/** Resolve the skills base directory relative to the root for one target. */
export function skillBaseRel(target: Target, effectiveGlobal: boolean): string | null {
    const rel = effectiveGlobal
        ? (TARGET_GLOBAL_SKILLS_RELDIR[target] ?? TARGET_SKILLS_RELDIR[target])
        : TARGET_SKILLS_RELDIR[target];
    return rel ?? null;
}

/** Resolve the OpenCode commands directory relative to the root. */
export function commandBaseRel(effectiveGlobal: boolean): string {
    return effectiveGlobal ? '.config/opencode/commands' : '.opencode/commands';
}

function listFilesSorted(dir: string): string[] {
    if (!existsSync(dir)) return [];
    const out: string[] = [];
    const walk = (current: string): void => {
        for (const entry of readdirSync(current).sort()) {
            const full = join(current, entry);
            let st: ReturnType<typeof lstatSync>;
            try {
                st = lstatSync(full);
            } catch {
                continue;
            }
            if (st.isSymbolicLink()) continue;
            if (st.isDirectory()) walk(full);
            else if (st.isFile()) out.push(full);
        }
    };
    walk(dir);
    return out;
}

function resolveRoot(options: SkillWriterOptions): string {
    return resolve(
        options.root ??
            options.outputRoot ??
            (options.global ? (options.homeDir ?? getEnvVar('HOME_DIR') ?? homedir()) : process.cwd()),
    );
}

/**
 * Compute every file a writer run would emit, without touching the filesystem. `outputRoot`
 * forces the project layout for backward compatibility with the previous planner; `root` keeps
 * `global`'s real layout (update planning passes the live root directly).
 */
export function planSkillWrites(
    targets: Target[],
    features: string[],
    inputRoot: string,
    options: SkillWriterOptions,
): SkillWriterPlan {
    const effectiveGlobal = options.root !== undefined ? options.global : options.outputRoot ? false : options.global;
    const root = resolveRoot(options);
    const stagedRoot = join(inputRoot, '.rulesync');
    const files: PlannedSkillWrite[] = [];
    const byTarget = new Map<Target, string[]>();

    const stagedSkillsDir = join(stagedRoot, 'skills');
    const skillDirs =
        features.includes('skills') && existsSync(stagedSkillsDir)
            ? readdirSync(stagedSkillsDir)
                  .sort()
                  .filter((entry) => {
                      try {
                          const st = lstatSync(join(stagedSkillsDir, entry));
                          return st.isDirectory() && !st.isSymbolicLink();
                      } catch {
                          return false;
                      }
                  })
            : [];
    const stagedCommandsDir = join(stagedRoot, 'commands');
    const commandFiles =
        features.includes('commands') && existsSync(stagedCommandsDir)
            ? readdirSync(stagedCommandsDir)
                  .sort()
                  .filter((entry) => {
                      if (!entry.endsWith('.md')) return false;
                      try {
                          const st = lstatSync(join(stagedCommandsDir, entry));
                          return st.isFile() && !st.isSymbolicLink();
                      } catch {
                          return false;
                      }
                  })
            : [];

    for (const target of targets) {
        const base = skillBaseRel(target, effectiveGlobal);
        const planned: string[] = [];
        if (base && skillDirs.length > 0) {
            const keys = SKILL_FRONTMATTER_KEYS[target] ?? ['name', 'description'];
            for (const skill of skillDirs) {
                const stagedSkillDir = join(stagedSkillsDir, skill);
                for (const source of listFilesSorted(stagedSkillDir)) {
                    const rel = relative(stagedSkillDir, source).split(sep).join('/');
                    // Codex/Pi exclude a skill's own `agents/` sidecars: Codex reads only our generated
                    // `agents/openai.yaml` policy, so a source sidecar is never copied there.
                    if (CODEX_SKILL_TARGETS.has(target) && rel.startsWith('agents/')) continue;
                    const relPath = `${base}/${skill}/${rel}`;
                    const st = lstatSync(source);
                    if (rel === 'SKILL.md') {
                        const content = readFileSync(source, 'utf8');
                        const filtered = filterFrontmatter(content, keys, { restoreExplicitOnly: true });
                        files.push({
                            target,
                            path: join(root, ...relPath.split('/')),
                            relPath,
                            bytes: Buffer.from(filtered?.text ?? content, 'utf8'),
                            mode: st.mode & 0o777,
                        });
                        if (filtered?.explicitOnly && CODEX_SKILL_TARGETS.has(target)) {
                            const policyRel = `${base}/${skill}/${CODEX_SKILL_POLICY_REL}`;
                            files.push({
                                target,
                                path: join(root, ...policyRel.split('/')),
                                relPath: policyRel,
                                bytes: Buffer.from(CODEX_SKILL_POLICY, 'utf8'),
                                mode: 0o644,
                            });
                            planned.push(policyRel);
                        }
                    } else {
                        files.push({
                            target,
                            path: join(root, ...relPath.split('/')),
                            relPath,
                            bytes: readFileSync(source),
                            mode: st.mode & 0o777,
                        });
                    }
                    planned.push(relPath);
                }
            }
        }
        if (target === 'opencode' && commandFiles.length > 0) {
            const base = commandBaseRel(effectiveGlobal);
            for (const entry of commandFiles) {
                const source = join(stagedCommandsDir, entry);
                const relPath = `${base}/${entry}`;
                const content = readFileSync(source, 'utf8');
                const filtered = filterFrontmatter(content, COMMAND_FRONTMATTER_KEYS);
                files.push({
                    target,
                    path: join(root, ...relPath.split('/')),
                    relPath,
                    bytes: Buffer.from(filtered?.text ?? content, 'utf8'),
                    mode: lstatSync(source).mode & 0o777,
                });
                planned.push(relPath);
            }
        }
        byTarget.set(target, planned.sort());
    }

    return { root, effectiveGlobal, files, byTarget };
}

function writePlan(plan: SkillWriterPlan): void {
    for (const file of plan.files) {
        mkdirSync(dirname(file.path), { recursive: true });
        writeFileSync(file.path, file.bytes);
        if (file.mode & 0o111) {
            try {
                chmodSync(file.path, file.mode);
            } catch {
                // best-effort: the executable bit is preserved when the filesystem allows it
            }
        }
    }
}

function resultFromPlan(plan: SkillWriterPlan): SkillWriterResult {
    const commandBase = `${commandBaseRel(plan.effectiveGlobal)}/`;
    const isCommandFile = (file: PlannedSkillWrite): boolean =>
        file.target === 'opencode' && file.relPath.startsWith(commandBase);
    const skillsPaths = plan.files.filter((file) => !isCommandFile(file)).map((file) => file.path);
    const commandsPaths = plan.files.filter(isCommandFile).map((file) => file.path);
    const countSkills = new Set(
        plan.files
            .filter((file) => !isCommandFile(file))
            .map((file) => `${file.target}:${file.relPath.split('/').slice(0, -1).join('/')}`),
    ).size;
    return {
        skillsCount: countSkills,
        skillsPaths,
        commandsCount: commandsPaths.length,
        commandsPaths,
        subagentsCount: 0,
        subagentsPaths: [],
        hooksCount: 0,
        hooksPaths: [],
        mcpCount: 0,
        mcpPaths: [],
        rulesCount: 0,
        rulesPaths: [],
        ignoreCount: 0,
        ignorePaths: [],
        permissionsCount: 0,
        permissionsPaths: [],
        skills: [],
        hasDiff: false,
    };
}

/** Write a planned skill/command output to disk unless `dryRun`. */
export function writeSkillWrites(plan: SkillWriterPlan, options: { dryRun?: boolean } = {}): SkillWriterResult {
    if (!options.dryRun) writePlan(plan);
    return resultFromPlan(plan);
}

/** Plan and (unless `dryRun`) write the skill and command outputs for `targets`. */
export async function runSkillWriter(
    targets: Target[],
    features: string[],
    inputRoot: string,
    options: SkillWriterOptions,
): Promise<SkillWriterResult> {
    const plan = planSkillWrites(targets, features, inputRoot, options);
    return writeSkillWrites(plan, { dryRun: options.dryRun });
}
