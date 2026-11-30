import {browserProgress} from '../verification/browser-retry.js';
import {randomUUID} from 'node:crypto';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {atomic} from '../state/atomic.js';

/** Split the current executed evidence by check. The receipt identifies this read-only index, not a verdict. */
export async function writeCoverageInputs(dir:string, plan:any, report:any, deliveryAttachmentIndex?:string) {
    const readReceipt = randomUUID();
    const folder = await fs.mkdtemp(path.join(dir, 'review-input-'));
    const definitions = new Map(plan.checks.map((check:any) => [check.id, check]));
    const checks = [];
    for (const [i, observation] of report.observations.entries()) {
        const file = path.join(folder, String(i + 1) + '.json');
        await atomic(file, {definition: definitions.get(observation.check) ?? null, observation});
        checks.push({check:observation.check, requirementIds:observation.requirementIds, file});
    }
    const indexFile = path.join(folder, 'index.json');
    const {candidateId, contractDigest, verificationId, planDigest} = report;
    await atomic(indexFile, {candidateId, contractDigest, verificationId, planDigest, readReceipt, checks, deliveryAttachmentIndex});
    return {indexFile, readReceipt};
}

/** A prompt index, never a substitute for the recorded evidence used at the gate. */
export function reviewObservationIndex(observations: any[]) {
    return observations.map(o => ({
        check: o.check, method: o.method, status: o.status, requirementIds: o.requirementIds,
        failureKind: o.failureKind, blockedBy: o.blockedBy,
        rawRef: o.rawRef ?? o.stderrFile ?? o.stdoutFile,
    }));
}

export const readReviewEvidence = 'The indexes are navigation metadata. Before making a finding, read the relevant entries from the referenced JSON files by exact check ID. Inspect the actual argv, steps and observations for the requirements you judge. Read bounded slices or selected fields rather than dumping entire files. Use INCONCLUSIVE when the necessary evidence is unavailable.';

/** References for plan drafting only. No prior observation is published as a current result. */
export function priorPassingCheckRefs(history:any[],contractDigest:string|undefined) {
    const seen=new Set<string>(),refs=[];
    for(let i=history.length-1;i>=0;i--){
        const report=history[i].result;
        if(!report?.verificationId || !report.planRef || report.contractDigest!==contractDigest)continue;
        for(const o of report.observations??[]){
            if(o.status!=='PASS' || !o.required || o.verificationId!==report.verificationId ||
               o.candidateId!==report.candidateId || o.planDigest!==report.planDigest ||
               o.contractDigest!==contractDigest || !Array.isArray(o.requirementIds))continue;
            const keys=o.requirementIds.map((id:string)=>JSON.stringify([id,o.method,o.evidenceKind]));
            if(keys.every((key:string)=>seen.has(key)))continue;
            keys.forEach((key:string)=>seen.add(key));
            refs.push({planRef:report.planRef,candidateId:report.candidateId,verificationId:report.verificationId,
                check:o.check,requirementIds:o.requirementIds,method:o.method});
        }
    }
    return refs;
}

/** Keep recently unsuccessful interactions visible when repairing a later step in the same flow. */
export function recentFailedSteps(history: any[], candidateId: string, contractDigest: string | undefined, environment?: string) {
    const failures = [];
    const seen = new Set<string>();
    for (const entry of history.slice(-20).reverse()) {
        const report = entry.result;
        const diagnostic = report?.purpose === 'DIAGNOSTIC';
        if (diagnostic && (!environment || report.environment !== environment || !report.diagnosticId)) continue;
        if ((!diagnostic && !report?.verificationId) || !report.planRef || report.candidateId !== candidateId ||
            report.contractDigest !== contractDigest) continue;
        for (const check of report.observations ?? []) {
            if (check.status !== 'FAIL' || (diagnostic ? check.purpose !== 'DIAGNOSTIC' || check.diagnosticId !== report.diagnosticId : check.verificationId !== report.verificationId) ||
                check.planDigest !== report.planDigest || check.candidateId !== candidateId ||
                check.contractDigest !== contractDigest || !Array.isArray(check.observations)) continue;
            const steps = check.observations.filter((s: any) => typeof s.action === 'string');
            const index = steps.findIndex((s: any) => s.status === 'FAIL' || s.status === 'ERROR');
            if (index < 0) continue;
            const step = steps[index];
            const precedingActions = steps.slice(Math.max(0, index - 4), index).map((s: any) =>
                ({action: s.action, selector: String(s.selector ?? '').slice(0, 100), value: String(s.value ?? '').slice(0, 100),
                    actual: JSON.stringify(s.actual)?.slice(0, 200)}));
            const actual = JSON.stringify(step.actual)?.slice(0, 400);
            const progress=check.method==='browser'?(check.browserProgress??browserProgress(check)):undefined;
            const key = JSON.stringify([progress,check.check, step.action, step.selector, step.value, step.expected, actual, precedingActions]);
            if (seen.has(key)) continue;
            seen.add(key);
            failures.push({planRef: report.planRef, verificationId: report.verificationId, check: check.check,
                ...(diagnostic ? {diagnosticId: report.diagnosticId, reportRef: report.reportRef, requirementIds:check.requirementIds} : {}),
                browserRetryReceipt:report.browserRetryReceipt,progress, actual, step: index + 1, action: step.action, value:String(step.value??'').slice(0,400), selector: String(step.selector ?? '').slice(0, 150),
                expected: String(step.expected ?? '').slice(0, 400), error: String(step.error ?? check.error).slice(0, 600),
                precedingActions});
            if (failures.length === 6) return failures;
        }
    }
    return failures;
}
