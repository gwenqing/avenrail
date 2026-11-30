import {promises as fs} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {copySnapshot} from '../../src/workspace/project.js';

const installed=fileURLToPath(new URL('../../',import.meta.url));

// A test can restart its CLI, host or worker after checkout sources have changed.
export async function stageTestRuntime(runtime:string) {
    await copySnapshot(path.join(installed,'src'),path.join(runtime,'src'));
    await fs.copyFile(path.join(installed,'package.json'),path.join(runtime,'package.json'));
    await fs.symlink(await fs.realpath(path.join(installed,'node_modules')),path.join(runtime,'node_modules'),'dir');
    return runtime;
}

export async function stageAcceptanceLoop(runtime:string) {
    await stageTestRuntime(runtime);
    const fixture=path.join(runtime,'tests','fixtures','acceptance-loop.mjs');
    await fs.mkdir(path.dirname(fixture),{recursive:true});
    await fs.copyFile(new URL('./acceptance-loop.mjs',import.meta.url),fixture);
    return fixture;
}
