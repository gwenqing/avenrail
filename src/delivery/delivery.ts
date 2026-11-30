import { promises as fs } from 'node:fs';
import path from 'node:path';
import { commandRunner } from '../runtime/command-runner.js';
import { copySnapshot, fileManifest as manifest, writePatch, observeInput, sameFiles } from '../workspace/project.js';
import { atomic } from '../state/atomic.js';
import type { Metrics } from '../state/runtime-metrics.js';
export type DeliverySnapshot = {
    candidateId: string;
    repo?: string;
    patchRequested?:boolean;
    inputManifest: any;
    baseline: any;
    accessEvidence: any;
    baselineObservations?: unknown[];
    deadline: number;
};
/** Build the formal diff from immutable inputs, outside the candidate source. */
export async function generateRepositoryPatch(root:string,work:string,candidateId:string,destination:string,
    deadline:number,signal:AbortSignal,onStop:(confirmed:boolean)=>void){
    const staging=await fs.mkdtemp(path.join(work,'patch-preparation-'));
    await copySnapshot(path.join(root,'baseline-source'),path.join(staging,'baseline'));
    await copySnapshot(path.join(root,'candidates',candidateId,'source'),path.join(staging,'project'));
    return writePatch(staging,destination,commandRunner({work:staging,logDir:path.join(root,'command-logs'),deadline:()=>deadline,signal,onStop}));
}
/** Prepare artifacts and observations, but never mark a run SUCCESS. */
export async function prepareDeliveryArtifacts(input: {
    state: DeliverySnapshot;
    root: string;
    work: string;
    project: string;
    currentFiles: Record<string, string>;
    signal: AbortSignal;
    onStop: (confirmed: boolean) => void;
    metrics: Metrics;
}) {
    const { state, root, work, project, currentFiles, signal, onStop, metrics } = input;
    let originalObservation: any, patch: any;
    const measuredRunner = (run: ReturnType<typeof commandRunner>): ReturnType<typeof commandRunner> => request => metrics.measure('command', 'delivery-patch', async (span) => { const result = await run(request); span.status = result.timedOut ? 'TIMEOUT' : result.exit?.code === 0 ? 'COMPLETED' : 'NONZERO'; return result; });
    const copy = (from: string, to: string) => metrics.measure('snapshot', 'delivery-input', async () => copySnapshot(from, to));
    return metrics.measure('phase', 'delivery-preparation', async () => {
        const preparation = path.join(root, 'delivery-preparation-' + Date.now());
        await fs.mkdir(preparation);
        await copy(path.join(root, 'candidates', state.candidateId, 'source'), path.join(preparation, 'source'));
        const snapshotFiles = await manifest(path.join(preparation, 'source'));
        const platformObservations: any[] = [{ check: 'candidate-source-integrity', method: 'platform', status: sameFiles(currentFiles, snapshotFiles) ? 'PASS' : 'FAIL', candidateId: state.candidateId, actualFiles: snapshotFiles }, { check: 'access-boundary', method: 'platform', status: state.accessEvidence?.outsideReadDenied && state.accessEvidence?.outsideWriteDenied ? 'PASS' : 'ERROR', actual: state.accessEvidence, rawRef: state.accessEvidence?.probeRef }];
        if (state.baselineObservations?.length)
            platformObservations.push({ check: 'baseline-observation', method: 'platform', status: 'PASS', meaning: 'Actual initial commands were observed before any delegate. This does not assert that baseline tests passed.', actual: state.baselineObservations, rawRef: path.join(root, 'baseline-observations.json') });
        if (state.repo) {
            originalObservation = await observeInput(state.repo);
            const originalUnchanged = sameFiles(state.inputManifest.files, originalObservation.files) && state.inputManifest.head === originalObservation.head && state.inputManifest.gitStatus === originalObservation.gitStatus && state.inputManifest.metadataStatus === originalObservation.metadataStatus && originalObservation.metadataStatus !== 'ERROR' && originalObservation.metadataStatus !== 'INVALID_GIT_MARKER';
            platformObservations.push({ check: 'original-input-integrity', method: 'platform', status: originalUnchanged ? 'PASS' : 'FAIL', actual: originalObservation });
        }
        if(state.repo||state.patchRequested){
            patch = await generateRepositoryPatch(root,work,state.candidateId,path.join(preparation,'change.patch'),state.deadline,signal,onStop);
            await atomic(path.join(preparation, 'baseline.json'), state.inputManifest??{files:state.baseline});
            await fs.writeFile(path.join(preparation, 'APPLY.md'), patch.apply + '\nOriginal input is not written back by avenrail. Apply only to a copy of the recorded baseline.\n');
            const applyDir = path.join(work, 'patch-apply-' + Date.now());
            await copy(path.join(root, 'baseline-source'), applyDir);
            await atomic(path.join(preparation, 'patch-plan.json'), { candidateId: state.candidateId, baseline: state.baseline, expectedFiles: currentFiles, patch });
            const applied = await measuredRunner(commandRunner({ work, logDir: path.join(root, 'command-logs'), readRoots: [path.join(preparation, 'change.patch')], deadline: () => state.deadline, signal: signal, onStop: confirmed => { onStop(confirmed); } }))({ argv: ['git', 'apply', '--allow-empty', '-p2', path.join(preparation, 'change.patch')], cwd: applyDir, timeoutMs: 30000 });
            const appliedFiles = await manifest(applyDir);
            platformObservations.push({ check: 'patch-application', method: 'platform', candidateId: state.candidateId, status: applied.exit.code === 0 && sameFiles(appliedFiles, currentFiles) ? 'PASS' : 'FAIL', actual: applied, files: appliedFiles });
        }
        await atomic(path.join(preparation, 'platform-observations.json'), platformObservations);
        return { preparation, platformObservations, originalObservation, patch };
    });
}

/** Packaging deferred by readiness requires runtime-created evidence at publication. */
export function deferredDeliveryFailures(
    deferred: readonly string[], files: Record<string,string>, observations: any[], candidateId: string, patchRequired: boolean
): string[] {
    if (!deferred.length&&!patchRequired) return [];
    const observed = (check: string) => observations.some(o => o.method === 'platform' && o.check === check &&
        o.status === 'PASS' && o.candidateId === candidateId);
    const failures: string[] = [];
    if (!observed('candidate-source-integrity') || !Object.keys(files).some(file => file.startsWith('source/')))
        failures.push('Deferred CLI delivery requires the verified candidate source snapshot');
    if (patchRequired && (!observed('patch-application') || !Object.hasOwn(files, 'change.patch')))
        failures.push('Deferred CLI delivery requires the verified input-baseline patch');
    return failures;
}
