import path from 'node:path';
import {promises as fs} from 'node:fs';
import {atomic} from '../state/atomic.js';
import {digest as hash} from '../workspace/project.js';
import {patchCheckArgv,usesRepositoryPatch} from '../delivery/repository-patch.js';
import {repairSemanticReferences} from '../acceptance/coverage.js';
import {readReviewEvidence,reviewObservationIndex} from '../acceptance/review-evidence.js';
import {browserTextCaptures,type TextCapture,writeBrowserEvidence,resolveEvidenceArgs,requestedBrowserEvidence} from './browser-evidence.js';
import {commandObservation} from './check-command.js';
import {webCheck} from './verification-tools.js';
import type {executeVerification} from './verification.js';

type Check={id:string;method:'command'|'http'|'browser'|'semantic';timeoutMs:number;requirement:string};
type CheckRuntime=Pick<Parameters<typeof executeVerification>[0],
    'state'|'command'|'model'|'prompt'|'metrics'|'signal'|'onStop'|'verificationContext'|'before'|'lastModelWork'|
    'knownRawRefs'|'taskEnvironment'|'lastRoleCallId'|'settleSemanticReview'>;
type CheckWorkspace={
    dir:string;checkWork:string;checkProject:string;checksDirectory:string;patchFile:string;planDigest:string;
    identity:{verificationId:string}|{purpose:'DIAGNOSTIC';diagnosticId:string};
    evidenceFiles:Map<string,string>;textCaptures:Map<string,TextCapture[]>;requestedEvidence:ReadonlySet<string>;
    observations:unknown[];
};

export async function executeCheck(c:Check,input:CheckRuntime,workspace:CheckWorkspace) {
    const {state,command,model,prompt,metrics,signal,onStop,verificationContext,before,lastModelWork,knownRawRefs}=input;
    const {dir,checkWork,checkProject,checksDirectory,identity,planDigest,patchFile,evidenceFiles,textCaptures,requestedEvidence,observations}=workspace;
    if (c.method === 'command') {
        const o = await command(usesRepositoryPatch(c)?patchCheckArgv(patchFile):resolveEvidenceArgs(c,evidenceFiles,textCaptures), checkProject, Math.min(120000, c.timeoutMs));
        const observation = commandObservation(c,o);
        const inputs=usesRepositoryPatch(c)?[]:[...requestedBrowserEvidence([c])];
        if(inputs.length)observation.browserEvidenceInputs=inputs;
        return observation;
    }
    if (c.method === 'http' || c.method === 'browser') {
        const checkDeadline = Math.min(state.deadline, Date.now() + Math.min(c.timeoutMs, 180000));
        const checkData = path.join(checkWork, 'data-' + hash(c.id).slice(0, 16));
        await fs.mkdir(checkData, { recursive: true });
        const o = await metrics.measure('check', c.method, async (span) => { const checked = await webCheck({ taskEnvironment:input.taskEnvironment,work: checkData, deadline: () => checkDeadline, signal: signal, onStop: confirmed => { onStop(confirmed); } }, checkProject, c, path.join(checksDirectory, hash(c.id).slice(0, 16))); span.status = checked.status; return checked; });
        if(c.method==='browser'&&requestedEvidence.has(c.id)){
            const file=await writeBrowserEvidence(path.join(checksDirectory,hash(c.id).slice(0,16)),c.id,{candidateId:state.candidateId,contractDigest:state.acceptanceContract.digest,...identity,planDigest},o);
            if(file){evidenceFiles.set(c.id,file);textCaptures.set(c.id,browserTextCaptures(o.observations??[]));}
        }
        return o;
    }
    if (c.method === 'semantic') {
        if(!state.trustedVerificationEvidence)throw Error('Missing trusted verification evidence list');
        const semanticEvidenceRef = path.join(dir, 'semantic-evidence-' + hash(c.id).slice(0, 16) + '.json');
        const semanticEvidence = [...observations, ...state.trustedVerificationEvidence];
        await atomic(semanticEvidenceRef, semanticEvidence);
        const semanticIndex = JSON.stringify({file:semanticEvidenceRef,observations:reviewObservationIndex(semanticEvidence)});
        const semanticSchema = { type: 'object', additionalProperties: false, required: ['verdict', 'evidencePaths', 'scope', 'limitations'], properties: { verdict: { type: 'string', enum: ['PASS', 'FAIL', 'INCONCLUSIVE'] }, evidencePaths: { type: 'array', items: { type: 'string' } }, scope: { type: 'string' }, limitations: { type: 'string' } } };
        let review = JSON.parse(await model('semantic', `Independent runtime context: ${JSON.stringify(verificationContext())}. Review only this original requirement against actual project files. Never claim machine execution. Original: ${prompt}\nScope: ${c.requirement}\nActual preceding runner and platform evidence index: ${semanticIndex}. ${readReviewEvidence} Repository task: ${Boolean(state.repo)}; original-input integrity applies to a repository; the CLI owns patch verification when the delivery includes a patch. Review only semantic/static quality; do not declare runtime evidence missing merely because you did not execute it yourself when it is supplied above. Do not invent new required criteria. Cite candidate-relative paths or observation:<id> for these actual observations.`, 'read-only', semanticSchema));
        const semanticCall=input.lastRoleCallId?.();
        const corrected = await repairSemanticReferences({ review, files: before, observations: [...observations, ...state.trustedVerificationEvidence], roots: [path.join(lastModelWork(), 'project')], knownRawRefs: knownRawRefs(), repair: async (feedback) => JSON.parse(await model('semantic-references', `Correct citation references ONLY. Do not change verdict, scope or limitations. Preserve already valid citations. Do not replace a failed or unverified observation with a claim of success. Read actual candidate files if necessary; cite only supplied current observations, candidate files or recorded raw logs. If evidence is unavailable return original references so the runtime rejects them. Original requirement: ${prompt}\nCurrent actual evidence index: ${semanticIndex}. ${readReviewEvidence}\nCitation feedback: ${JSON.stringify(feedback)}`, 'read-only', { type: 'object', additionalProperties: false, required: ['evidencePaths'], properties: { evidencePaths: { type: 'array', items: { type: 'string' } } } })) });
        review = corrected.review;
        const { invalidEvidencePaths, referenceCorrection } = corrected;
        if(semanticCall)await input.settleSemanticReview?.(semanticCall,review.verdict==='FAIL'&&!invalidEvidencePaths.length&&review.evidencePaths.length>0);
        return { review, invalidEvidencePaths, referenceCorrection, evidenceHint: invalidEvidencePaths.length ? 'Use candidate-relative files, observation:<actual check ID>, or an existing recorded native call log; unknown external files are not evidence.' : undefined, status: review.verdict === 'PASS' && review.evidencePaths.length && !invalidEvidencePaths.length ? 'PASS' : review.verdict === 'FAIL' ? 'FAIL' : 'INCONCLUSIVE' };
    }
    throw Error('Unsupported verification capability');
}
