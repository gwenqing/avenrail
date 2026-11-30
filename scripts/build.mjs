import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {fileManifest,digest} from '../src/workspace/project.ts';
import {recordBuild} from '../src/workspace/build-identity.ts';

const root=fileURLToPath(new URL('../',import.meta.url));
const sourceDigest=digest(JSON.stringify(await fileManifest(path.join(root,'src'))));
const compiler=spawnSync(process.execPath,[path.join(root,'node_modules/typescript/bin/tsc'),'--noEmitOnError','--listEmittedFiles'],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','inherit']});
if(compiler.error)throw compiler.error;
if(compiler.status!==0){
    process.stderr.write(compiler.stdout);
    process.exit(compiler.status??1);
}
await recordBuild(root,sourceDigest,compiler.stdout);
