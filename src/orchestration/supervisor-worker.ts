import {promises as fs} from 'node:fs';
import path from 'node:path';
import {liveHandoff} from './supervisor-live.js';
import {runNext,type RunNextInput} from './next.js';
import {atomic} from '../state/atomic.js';
import {writeFileSync,renameSync} from 'node:fs';

const directory=path.resolve(process.argv[2]);
try {
    const input:RunNextInput=JSON.parse(await fs.readFile(path.join(directory,'request.json'),'utf8'));
    input.onRecorded=id=>{
        const file=path.join(directory,'recorded.json');
        writeFileSync(file+'.tmp',JSON.stringify({id}),{mode:0o600,flag:'wx'});renameSync(file+'.tmp',file);
    };
    const live=await fs.readFile(path.join(directory,'live-enabled'),'utf8').catch(error=>{
        if(error.code==='ENOENT')return undefined;
        throw error;
    });
    if(live!==undefined){
        const heartbeatMs=Number(live);
        if(!Number.isFinite(heartbeatMs)||heartbeatMs<=0)throw Error('Invalid supervisor heartbeat interval');
        input.onHandoff=liveHandoff(directory,heartbeatMs);
    }
    const result=await runNext(input);
    await atomic(path.join(directory,'result.json'),{id:result.id,status:result.status,stopConfirmed:result.stopConfirmed});
    process.exitCode=result.status==='SUCCESS'?0:3;
} catch(error) {
    await atomic(path.join(directory,'result.json'),{status:'ERROR',error:String(error)});
    process.exitCode=4;
}
