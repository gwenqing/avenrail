import {promises as fs} from 'node:fs';
import path from 'node:path';
import {digest,fileManifest} from './project.js';
import {atomic} from '../state/atomic.js';

const receipt='build-identity.json';

async function compiledFiles(lib:string) {
    const files=await fileManifest(lib);
    delete files[receipt];
    // The project snapshot ignores paths such as node_modules. A compiled runtime may not hide files there.
    const entries=await fs.readdir(lib,{recursive:true,withFileTypes:true});
    for(const entry of entries){
        if(entry.isDirectory())continue;
        const name=path.relative(lib,path.join(entry.parentPath,entry.name));
        if(entry.isSymbolicLink()||!entry.isFile()||(name!==receipt&&!Object.hasOwn(files,name)))
            throw Error('Unexpected compiled runtime entry: '+name);
    }
    return files;
}

export async function recordBuild(root:string,sourceDigest:string,compilerOutput:string) {
    if(digest(JSON.stringify(await fileManifest(path.join(root,'src'))))!==sourceDigest)
        throw Error('Source changed during compilation');
    const lib=path.resolve(root,'lib');
    const canonicalLib=await fs.realpath(lib);
    const emitted=new Set<string>();
    for(const line of compilerOutput.split(/\r?\n/)){
        if(!line.startsWith('TSFILE: '))continue;
        const file=path.resolve(root,line.slice(8));
        const base=file.startsWith(lib+path.sep)?lib:canonicalLib;
        emitted.add(path.relative(base,file));
    }
    const files=await compiledFiles(lib);
    const unexpected=Object.keys(files).filter(file=>!emitted.has(file));
    const missing=[...emitted].filter(file=>!Object.hasOwn(files,file));
    if(!emitted.size||unexpected.length||missing.length)
        throw Error('Compiler output mismatch: '+JSON.stringify({unexpected,missing}));
    await atomic(path.join(root,'lib',receipt),{sourceDigest,compiledDigest:digest(JSON.stringify(files))});
}

export async function checkBuild(root:string,sourceDigest?:string) {
    const identity=JSON.parse(await fs.readFile(path.join(root,'lib',receipt),'utf8').catch(()=>{
        throw Error('Missing build identity. Run npm run build.');
    }));
    const currentSource=sourceDigest??digest(JSON.stringify(await fileManifest(path.join(root,'src'))));
    if(identity.sourceDigest!==currentSource||identity.compiledDigest!==digest(JSON.stringify(await compiledFiles(path.resolve(root,'lib')))))
        throw Error('Source or compiled runtime differs from the build identity. Run npm run build.');
}
