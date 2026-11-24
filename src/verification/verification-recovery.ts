import {diagnosticExcerpt,failureDiagnosis,diagnosisPolicy} from '../orchestration/failure-diagnosis.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';

async function readJson(file: string) {
    try {
        return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return undefined;
    }
}

const instruction = diagnosisPolicy+' Diagnose the recorded failures using their raw evidence. Preserve required business assertions. For browser failures distinguish the last observed product state from an input that was merely sent. Identify the first unproven transition. Before delegating a product change, bind the failed expectation to the original requirement and establish its preconditions. Do not add state changes which the requirement does not specify. Only correct a checker when the evidence shows it is invalid. Blocked checks did not execute.';

/** Rebuild retry input from the atomic per-attempt evidence, including incomplete attempts. */
export async function readVerificationFailures(root: string, candidateId: string, contractDigest: string) {
    const base = path.join(root, 'verifications');
    const entries = await fs.readdir(base, {withFileTypes: true}).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return [];
    });
    const attempts = entries.filter(entry => entry.isDirectory() && /^\d+-\d+$/.test(entry.name))
        .map(entry => entry.name)
        .sort((a, b) => {
            const [aRevision, aTime] = a.split('-').map(Number);
            const [bRevision, bTime] = b.split('-').map(Number);
            return bTime - aTime || bRevision - aRevision;
        });
    const decided = new Set<string>();
    const failures = [];
    const deferred = new Map<string, ReturnType<typeof summarize>>();
    let newestEvidenceTime = 0;
    for (const verificationId of attempts) {
        const dir = path.join(base, verificationId);
        const planRef = path.join(dir, 'plan.json');
        const plan = await readJson(planRef);
        if (plan?.candidateId !== candidateId || plan.contractDigest !== contractDigest) continue;
        const reportRef = path.join(dir, 'report.json');
        const report = await readJson(reportRef);
        const complete = report?.verificationId === verificationId && report.candidateId === candidateId &&
            report.contractDigest === contractDigest && report.planDigest === plan.planDigest &&
            (report.status === 'PASS' || report.status === 'FAIL');
        const evidenceRef = complete ? reportRef : path.join(dir, 'observations.json');
        const observations = complete ? report.observations : await readJson(evidenceRef);
        if (!Array.isArray(observations)) continue;
        newestEvidenceTime = Math.max(newestEvidenceTime, (await fs.stat(evidenceRef)).mtimeMs);
        if (complete && report.status === 'PASS') break;
        const checkIds = new Set(plan.checks.map((check: {id: string}) => check.id));
        for (const observation of observations) {
            if (complete && !checkIds.has(observation.check) && observation.status !== 'PASS' && !decided.has(observation.check)) {
                decided.add(observation.check);
                failures.push(summarize(observation, evidenceRef, planRef));
                continue;
            }
            if (observation.verificationId !== verificationId || observation.candidateId !== candidateId ||
                observation.contractDigest !== contractDigest || observation.planDigest !== plan.planDigest ||
                !checkIds.has(observation.check) || decided.has(observation.check)) continue;
            if (observation.status === 'BLOCKED' || observation.failureKind === 'INTERRUPTED') {
                if (!deferred.has(observation.check))
                    deferred.set(observation.check, summarize(observation, evidenceRef, planRef));
                continue;
            }
            decided.add(observation.check);
            if (observation.status !== 'PASS') failures.push(summarize(observation, evidenceRef, planRef));
        }
        if (complete) break;
    }
    // Older runtimes stored syntax failures only in this index. Never let a stale index override newer evidence.
    const legacyRef = path.join(root, 'plan-batches', 'last-failure.json');
    const legacy = await readJson(legacyRef);
    if (legacy?.candidateId === candidateId && (!legacy.contractDigest || legacy.contractDigest === contractDigest) &&
        Array.isArray(legacy.failures) && (await fs.stat(legacyRef)).mtimeMs > newestEvidenceTime) {
        for (const observation of legacy.failures) {
            if (!decided.has(observation.check)) failures.push(summarize(observation, legacyRef));
        }
    }
    const blockedOrInterrupted = [...deferred.values()];
    return failures.length || blockedOrInterrupted.length ? {failures, blockedOrInterrupted, instruction} : null;
}

function summarize(observation: any, evidenceRef: string, planRef?: string) {
    const failedObservations = Array.isArray(observation.observations)
        ? observation.observations.filter((entry:any)=>entry?.status==='FAIL' || entry?.status==='ERROR') : [];
    const steps=(Array.isArray(observation.observations)?observation.observations:[]).filter((entry:any)=>typeof entry?.action==='string');
    const failedIndex=steps.findIndex((entry:any)=>entry.status==='FAIL'||entry.status==='ERROR');
    const lastSuccess=failedIndex>0?steps[failedIndex-1]:undefined;
    return {
        browserFailureWindow:observation.method==='browser'&&failedIndex>=0?
            steps.slice(Math.max(0,failedIndex-5),failedIndex+1).map((step:any)=>({
                action:step.action, selector:String(step.selector??'').slice(0,200),
                value:String(step.value??'').slice(0,400),expected:String(step.expected??'').slice(0,400),
                observed:JSON.stringify(step.actual??null).slice(0,400),
            })):undefined,
        lastSuccessfulStep:lastSuccess?{action:lastSuccess.action,selector:lastSuccess.selector,
            value:lastSuccess.value,actual:JSON.stringify(lastSuccess.actual??null).slice(0,500)}:undefined,
        pageErrors: Array.isArray(observation.observations) ? observation.observations.find((entry:any) =>
            Array.isArray(entry.pageErrors) && entry.pageErrors.length)?.pageErrors : undefined,
        failedObservations: failedObservations.length ? failedObservations : undefined,
        stderr: diagnosticExcerpt(observation.stderr),
        affectedRequirementIds: observation.requirementIds,
        check: observation.check,
        status: observation.status,
        failureKind: observation.failureKind,
        diagnosis: failureDiagnosis(observation),
        blockedBy: observation.blockedBy,
        error: typeof observation.error === 'string' ? observation.error.slice(0, 600) : undefined,
        evidenceRef,
        planRef,
        rawRef: observation.rawRef ?? observation.stderrFile ?? observation.stdoutFile,
    };
}
