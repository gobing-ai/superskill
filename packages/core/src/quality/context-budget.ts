import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFrontmatterSafe } from './heuristics';

/** Description text a plugin keeps in the model's context on every turn. */
export interface AlwaysOnBudget {
    /** Total description characters of model-invocable entries. */
    chars: number;
    /** Model-invocable skills, agents and commands counted. */
    entries: number;
    /** Entries excluded because they set `disable-model-invocation: true`. */
    userInvoked: number;
}

function capabilityFiles(pluginRoot: string): string[] {
    const files: string[] = [];
    const skillsDir = join(pluginRoot, 'skills');
    if (existsSync(skillsDir)) {
        for (const d of readdirSync(skillsDir, { withFileTypes: true })) {
            const f = join(skillsDir, d.name, 'SKILL.md');
            if (d.isDirectory() && existsSync(f)) files.push(f);
        }
    }
    for (const sub of ['agents', 'commands']) {
        const dir = join(pluginRoot, sub);
        if (!existsSync(dir)) continue;
        for (const name of readdirSync(dir)) if (name.endsWith('.md')) files.push(join(dir, name));
    }
    return files;
}

/**
 * Measure the always-on description cost of a plugin: every model-invocable skill, agent and
 * command description is listed to the model each turn, whether or not it is used. Entries with
 * `disable-model-invocation: true` load only when a user invokes them, so they are excluded.
 * Unparseable frontmatter is skipped — `validate` owns reporting it.
 */
export function measureAlwaysOnDescriptions(pluginRoot: string): AlwaysOnBudget {
    const budget: AlwaysOnBudget = { chars: 0, entries: 0, userInvoked: 0 };
    for (const file of capabilityFiles(pluginRoot)) {
        const data = parseFrontmatterSafe(readFileSync(file, 'utf-8'));
        if (!data) continue;
        if (data['disable-model-invocation'] === true) {
            budget.userInvoked++;
            continue;
        }
        if (typeof data.description !== 'string') continue;
        budget.chars += data.description.length;
        budget.entries++;
    }
    return budget;
}
