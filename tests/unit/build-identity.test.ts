import {execFileSync} from 'node:child_process';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {recordBuild,checkBuild} from '../../src/workspace/build-identity.js';
import {fileManifest,digest} from '../../src/workspace/project.js';

test('build identity binds source assets and compiled code across rebuilds',async t=>{
    const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-build-identity-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    for(const name of ['src','lib'])await fs.mkdir(path.join(root,name));
    const source=path.join(root,'src','worker.py'),compiled=path.join(root,'lib','cli.js');
    const sourceDigest=async()=>digest(JSON.stringify(await fileManifest(path.join(root,'src'))));
    await fs.writeFile(source,'v1');await fs.writeFile(compiled,'v1');
    const first=await sourceDigest();
    await assert.rejects(checkBuild(root,first),/Missing build identity/);
    await recordBuild(root,first,"TSFILE: "+compiled);
    await checkBuild(root,first);
    await fs.writeFile(source,'v2');
    await assert.rejects(checkBuild(root,await sourceDigest()),/differs/);
    await assert.rejects(recordBuild(root,first,"TSFILE: "+compiled),/changed during compilation/);
    await recordBuild(root,await sourceDigest(),"TSFILE: "+compiled);
    await fs.writeFile(compiled,'different');
    await assert.rejects(checkBuild(root,await sourceDigest()),/differs/);
});

test('renamed source cannot certify the old compiler output on rebuild',async t=>{
    const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-build-rename-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    await fs.mkdir(path.join(root,'src'));
    await fs.writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{outDir:'lib',rootDir:'src'},include:['src']}));
    const before=path.join(root,'src','before.ts');
    await fs.writeFile(before,'export const value=1;');
    const build=async()=>{
        const source=digest(JSON.stringify(await fileManifest(path.join(root,'src'))));
        const output=execFileSync(process.execPath,[path.resolve('node_modules/typescript/bin/tsc'),'--listEmittedFiles'],{cwd:root,encoding:'utf8'});
        await recordBuild(root,source,output);
    };
    await build();
    await fs.rename(before,path.join(root,'src','after.ts'));
    await assert.rejects(build(),/unexpected.*before.js/);
    await assert.rejects(checkBuild(root),/differs/);
});
