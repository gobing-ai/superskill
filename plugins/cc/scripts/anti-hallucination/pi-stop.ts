import { AH_MODE_ENV, type AhMode, ahModeDiagnostic, resolveAhMode, runStopGuard } from './ah_guard';
import { createEvidenceCache } from './evidence';
import { getEnvVar } from './lib/env';
import { logger } from './logger';

interface SettleEvent {
    outcome: string;
    entries: unknown[];
    context: { pendingMessages: unknown[]; llmMessages: unknown[] };
}

interface SettleResult {
    continue: true;
    entries: unknown[];
}

/** Structural subset of Pi 0.99.1's native extension API; no SDK runtime dependency. */
export interface PiStopHost {
    on(event: 'session_start', handler: () => void): unknown;
    on(event: 'input', handler: (event: { source: string }) => void): unknown;
    on(event: 'agent_before_settle', handler: (event: SettleEvent) => SettleResult | undefined): unknown;
}

/** Enforce the shared guard at Pi's actionable settlement boundary, once per user input. */
export default function installGuard(pi: PiStopHost): void {
    let continued = false;
    // Session-scoped proof cache: bounded and revalidated by digest/scope on every reuse.
    const cache = createEvidenceCache();
    pi.on('session_start', () => {
        continued = false;
        cache.entries.clear();
    });
    pi.on('input', (event) => {
        if (event.source !== 'extension') continued = false;
    });
    pi.on('agent_before_settle', (event) => {
        if (continued || event.outcome !== 'completed' || event.context.pendingMessages.length > 0) return;
        const rawMode = getEnvVar(AH_MODE_ENV);
        const mode: AhMode = resolveAhMode(rawMode);
        const diagnostic = ahModeDiagnostic(rawMode);
        if (diagnostic) logger.error(diagnostic);
        const result = JSON.parse(
            runStopGuard(undefined, JSON.stringify({ messages: event.context.llmMessages }), 'block', mode, undefined, {
                cache,
            }).output,
        );
        if (result.decision !== 'block') return;
        continued = true;
        return {
            continue: true,
            entries: [
                ...event.entries,
                {
                    type: 'custom_message',
                    customType: 'cc-anti-hallucination',
                    content: result.reason,
                    display: true,
                },
            ],
        };
    });
}
