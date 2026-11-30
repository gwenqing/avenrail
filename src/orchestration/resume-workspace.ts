import {promises as fs} from 'node:fs';
import path from 'node:path';
import {restoreWorkspace,upgradeCheckpointIdentity} from '../state/checkpoint.js';
import {fileManifest as manifest,sameFiles,copySnapshot} from '../workspace/project.js';
import {currentCoverageReview,coverageIdentity} from '../acceptance/coverage.js';

export async function prepareRunWorkspace(state:any,root:string,work:string,resumeCheckpoint:boolean,retryInitialization:boolean) {
    if (retryInitialization) {
        // A stopped setup attempt can have left a partially copied input.
        const archive = await fs.mkdtemp(path.join(root, 'initialization-retry-'));
        for (const [from, name] of [[work, 'initial-work'], [path.join(root, 'baseline-source'), 'initial-baseline']]) {
            await fs.rename(from, path.join(archive, name)).catch(error => {
                if (error.code !== 'ENOENT') throw error;
            });
        }
    }
    if(resumeCheckpoint){
        await restoreWorkspace(state,work);
        await upgradeCheckpointIdentity(state,root,work);
    }else{
        state.sourceManifestVersion=2;
        await fs.mkdir(work,{recursive:true});
    }
}

export async function reconcileResumedCheckpoint(state:any,root:string,work:string,project:string,unlimited:boolean,deadline:number) {
    const files = await manifest(project);
    if (!state.checkpointManifest || Object.keys(files).length !== Object.keys(state.checkpointManifest).length || Object.keys(files).some(f => files[f] !== state.checkpointManifest[f]))
        throw Error('Checkpoint project changed; refusing resume');
    if (!(await fs.stat(path.join(root, 'baseline-source')).then(() => true, () => false))) {
        const old = path.join(work, 'baseline');
        if (!sameFiles(await manifest(old), state.baseline))
            throw Error('Saved baseline no longer matches protected manifest');
        await copySnapshot(old, path.join(root, 'baseline-source'));
    }
    if (!currentCoverageReview(state) && state.verificationId && state.verification) {
        const saved = await fs.readFile(path.join(root, 'verifications', state.verificationId, 'coverage.json'), 'utf8').then(JSON.parse).catch(() => null);
        if (saved) state.lastCoverageReview = { ...coverageIdentity(state.verification), ...saved };
    }
    state.resumptions ??= [];
    state.resumptions.push({ at: Date.now(), remainingMs: unlimited ? null : deadline - Date.now() });
}
