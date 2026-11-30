import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promises as fs} from 'node:fs';
import {fileManifest,digest} from './project.js';
import {checkBuild} from './build-identity.js';
import {atomic} from '../state/atomic.js';

export const productRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
export async function captureProductVersion() {
    const sources=new Map<string,{bytes:Buffer;mode:number}>();
    const files=await fileManifest(path.join(productRoot,'src'),undefined,(name,bytes,mode)=>{
        sources.set(name,{bytes,mode});
    });
    const id=digest(JSON.stringify(files));
    if(import.meta.url.endsWith('.js'))await checkBuild(productRoot,id);
    async function archive(root:string) {
        const directory=path.join(root,'product-versions',id);
        for(const [file,{bytes,mode}] of sources) {
            const target=path.join(directory,'src',file);
            await fs.mkdir(path.dirname(target),{recursive:true});
            await fs.writeFile(target,bytes);
            await fs.chmod(target,mode);
        }
        await atomic(path.join(directory,'manifest.json'),files);
    }
    return {id,archive};
}
