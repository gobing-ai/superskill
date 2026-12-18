import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Execution identity bound to a Spur experiment receipt. */
export interface ExecutionIdentity {
    executor: string;
    model: string;
    version: string;
    settingsHash: string;
}

/** Optional additive `evidenceBinding` contract proposed for Spur `receipt.json`. */
export interface SpurEvidenceBinding {
    schemaVersion: 1;
    sourceHashes: Record<string, string>;
    candidateHashes: Record<string, string>;
    executionIdentity: ExecutionIdentity;
    calibration: 'pass' | 'fail' | 'pending';
    finalValidation: {
        verdict: 'pass' | 'fail';
        baselineScore: number;
        winnerScore: number;
    };
    traceDigests: string[];
    traceComplete: boolean;
    limits: {
        sessionTimeoutMs: number;
        totalBudgetMs: number;
    };
    mandatoryPassed: boolean;
    resultOutcome: 'pass' | 'fail' | 'unknown';
}

/** Input to the offline Superskill-vs-Spur receipt eligibility check. */
export interface AssessmentInput {
    caseId: string;
    skillPath: string;
    baseBytes: string;
    candidateBytes: string;
    expectedExecutionIdentity: ExecutionIdentity;
    requireTrace: boolean;
    receipt?: {
        evidenceBinding?: SpurEvidenceBinding;
    };
}

/** Deterministic outcome of `assessReceiptInterchange`. */
export interface AssessmentResult {
    caseId: string;
    eligible: boolean;
    status: 'sufficient' | 'insufficient' | 'unsupported';
    /** Apply authorization is always owned by Superskill's local gate, never by an external receipt. */
    applyAuthorized: false;
    reasons: string[];
}

function sha256Hex(content: string): string {
    return createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Assess whether an optional Spur experiment receipt is validly bound to Superskill's
 * base source bytes, staged candidate bytes, execution identity, and trace requirements.
 */
export function assessReceiptInterchange(input: AssessmentInput): AssessmentResult {
    const reasons: string[] = [];
    const binding = input.receipt?.evidenceBinding;
    if (!binding) {
        return {
            caseId: input.caseId,
            eligible: false,
            status: 'insufficient',
            applyAuthorized: false,
            reasons: ['unavailable_or_stale_evidence: missing evidenceBinding on receipt'],
        };
    }

    const expectedBaseHash = sha256Hex(input.baseBytes);
    const expectedCandidateHash = sha256Hex(input.candidateBytes);
    const receiptBaseHash = binding.sourceHashes[input.skillPath];
    const receiptCandidateHash = binding.candidateHashes[input.skillPath];

    if (receiptBaseHash !== expectedBaseHash) {
        reasons.push(
            `base_hash_mismatch: expected ${expectedBaseHash.slice(0, 12)}, got ${receiptBaseHash?.slice(0, 12) ?? 'missing'}`,
        );
    }
    if (receiptCandidateHash !== expectedCandidateHash) {
        reasons.push(
            `candidate_hash_mismatch: expected ${expectedCandidateHash.slice(0, 12)}, got ${receiptCandidateHash?.slice(0, 12) ?? 'missing'}`,
        );
    }
    if (expectedBaseHash === expectedCandidateHash) {
        reasons.push('no_candidate_change: candidate bytes are identical to base bytes');
    }

    const id = binding.executionIdentity;
    const exp = input.expectedExecutionIdentity;
    if (
        id.executor !== exp.executor ||
        id.model !== exp.model ||
        id.version !== exp.version ||
        id.settingsHash !== exp.settingsHash
    ) {
        reasons.push('execution_identity_mismatch: executor/model/version/settingsHash drifted');
    }

    if (binding.calibration !== 'pass' || binding.finalValidation.verdict !== 'pass') {
        reasons.push(
            `unavailable_or_stale_evidence: calibration=${binding.calibration}, finalValidation=${binding.finalValidation.verdict}`,
        );
    }

    if (binding.resultOutcome === 'unknown' || !binding.mandatoryPassed) {
        reasons.push(
            `unknown_or_failed_result: outcome=${binding.resultOutcome}, mandatoryPassed=${String(binding.mandatoryPassed)}`,
        );
    }

    if (input.requireTrace && (!binding.traceComplete || binding.traceDigests.length === 0)) {
        return {
            caseId: input.caseId,
            eligible: false,
            status: 'unsupported',
            applyAuthorized: false,
            reasons: [...reasons, 'unsupported_trace: native/tool trace required but incomplete or absent'],
        };
    }

    return {
        caseId: input.caseId,
        eligible: reasons.length === 0,
        status: reasons.length === 0 ? 'sufficient' : 'insufficient',
        applyAuthorized: false,
        reasons: reasons.length === 0 ? ['ok: bound to base, candidate, identity, and trace'] : reasons,
    };
}

function buildPositiveInput(): AssessmentInput {
    const skillPath = 'plugins/cc/skills/anti-hallucination/SKILL.md';
    const baseBytes = '# anti-hallucination\nVerify APIs before claiming.\n';
    const candidateBytes = '# anti-hallucination\nVerify APIs against primary sources before claiming.\n';
    const identity: ExecutionIdentity = {
        executor: 'claude-code',
        model: 'claude-opus-5-5',
        version: '2.1.352',
        settingsHash: '5d9e0176f6f52223693cbc5d6ef3a6b281198b2b6fe3d88801c56808e6426ac9',
    };

    return {
        caseId: 'matching-equivalent-bytes',
        skillPath,
        baseBytes,
        candidateBytes,
        expectedExecutionIdentity: identity,
        requireTrace: true,
        receipt: {
            evidenceBinding: {
                schemaVersion: 1,
                sourceHashes: { [skillPath]: sha256Hex(baseBytes) },
                candidateHashes: { [skillPath]: sha256Hex(candidateBytes) },
                executionIdentity: identity,
                calibration: 'pass',
                finalValidation: { verdict: 'pass', baselineScore: 0.5, winnerScore: 1.0 },
                traceDigests: [sha256Hex('trace-event-1')],
                traceComplete: true,
                limits: { sessionTimeoutMs: 60000, totalBudgetMs: 300000 },
                mandatoryPassed: true,
                resultOutcome: 'pass',
            },
        },
    };
}

function runActualPilotCheck(): AssessmentResult {
    const pilotDir = '/Users/robin/xprojects/spur-new/docs/reports/1617-native-skill-pilot';
    const manifestPath = join(pilotDir, 'manifest.json');
    const resultsPath = join(pilotDir, 'results.json');
    const envelopePath = join(pilotDir, 'i65/final-envelope.json');
    const workflowReceiptPath = join(pilotDir, 'receipt.json');

    if (!existsSync(manifestPath) || !existsSync(resultsPath) || !existsSync(envelopePath)) {
        return {
            caseId: 'actual-1617-pilot',
            eligible: false,
            status: 'insufficient',
            applyAuthorized: false,
            reasons: ['missing_external_artifact: 1617 pilot directory not found'],
        };
    }

    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        host: { superskillSource: { skillFileSha256: string } };
        arms: { current: { files: Record<string, string> } };
    };
    const results = JSON.parse(readFileSync(resultsPath, 'utf8')) as {
        rows: Array<{ mandatoryPass: boolean }>;
    };
    const envelope = JSON.parse(readFileSync(envelopePath, 'utf8')) as {
        passed: boolean;
        diagnostics: { skill: { files: Array<{ sha256: string }> } };
    };

    const reasons: string[] = [];
    const sourceSha = manifest.host.superskillSource.skillFileSha256;
    const emittedSha = manifest.arms.current.files['.claude/skills/anti-hallucination/SKILL.md'];
    const envelopeSha = envelope.diagnostics.skill.files[0]?.sha256;

    if (sourceSha === emittedSha && sourceSha === envelopeSha) {
        reasons.push(
            `no_candidate_change: pilot source/emitted/comparator sha256 are identical (${sourceSha.slice(0, 12)})`,
        );
    }
    const failedRows = results.rows.filter((r) => !r.mandatoryPass).length;
    if (failedRows > 0 || !envelope.passed) {
        reasons.push(`mandatory_failure: ${failedRows}/${results.rows.length} pilot rows failed mandatory assertions`);
    }
    if (!existsSync(workflowReceiptPath)) {
        reasons.push(
            'unavailable_or_stale_evidence: no measured-improvement workflow receipt.json (only i65/final-envelope.json)',
        );
    }

    return {
        caseId: 'actual-1617-pilot',
        eligible: false,
        status: 'insufficient',
        applyAuthorized: false,
        reasons,
    };
}

/** Run all deterministic offline receipt-interchange checks and print JSON summary. */
export function main(): void {
    const base = buildPositiveInput();
    const baseBinding = base.receipt?.evidenceBinding;
    if (!baseBinding) {
        throw new Error('Expected positive fixture to carry evidenceBinding');
    }
    const cases: AssessmentInput[] = [
        base,
        {
            ...base,
            caseId: 'mismatched-base',
            baseBytes: `${base.baseBytes}\nConcurrent local edit.\n`,
        },
        {
            ...base,
            caseId: 'mismatched-candidate',
            candidateBytes: `${base.candidateBytes}\nUnverified candidate drift.\n`,
        },
        {
            ...base,
            caseId: 'stale-or-absent-evidence',
            receipt: {},
        },
        {
            ...base,
            caseId: 'unsupported-trace',
            receipt: {
                evidenceBinding: {
                    ...baseBinding,
                    traceComplete: false,
                    traceDigests: [],
                },
            },
        },
        {
            ...base,
            caseId: 'unknown-result',
            receipt: {
                evidenceBinding: {
                    ...baseBinding,
                    resultOutcome: 'unknown',
                },
            },
        },
    ];

    const results = [...cases.map(assessReceiptInterchange), runActualPilotCheck()];
    process.stdout.write(`${JSON.stringify({ total: results.length, results }, null, 2)}\n`);
}

if (import.meta.main) {
    main();
}
