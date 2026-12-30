import { Command } from 'commander';
import { registerAgent } from './commands/agent';
import { registerCommand } from './commands/command';
import { registerDoctor } from './commands/doctor';
import { registerHook } from './commands/hook';
import { registerInstall } from './commands/install';
import { registerMagent } from './commands/magent';
import { registerMcp } from './commands/mcp';
import { registerScriptConvert } from './commands/script-convert';
import { registerScriptPath } from './commands/script-path';
import { registerScriptRun } from './commands/script-run';
import { registerScriptVerify } from './commands/script-verify';
import { registerSkill } from './commands/skill';
import { registerUpdate } from './commands/update';
import { cliVersion } from './version';

/** Create the superskill CLI program. */
export function createProgram(): Command {
    const program = new Command()
        .name('superskill')
        .description('Multi-agent skill/command/subagent sync and management')
        .version(cliVersion);

    registerInstall(program);
    registerUpdate(program);
    registerDoctor(program);

    registerAgent(program);
    registerSkill(program);
    registerCommand(program);
    registerHook(program);
    registerMagent(program);
    registerScriptRun(program);
    registerScriptPath(program);
    registerScriptVerify(program);
    registerScriptConvert(program);
    registerMcp(program);

    return program;
}
