/** Explicit published-adapter initialization probe; networking and host credentials remain disabled. */
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {executeAcp} from '../../src/backends/acp.js';
import {backendId} from '../../src/backends/types.js';
const [providerRaw,adapterEntry,version]=process.argv.slice(2),provider=backendId(providerRaw);
if(!adapterEntry||!path.isAbsolute(adapterEntry)||!version)throw Error('Usage: acp-adapter-probe.ts codex|claude /absolute/package/dist/index.js pinned-version');
const entry=await fs.realpath(adapterEntry);const root=await fs.realpath(await fs.mkdtemp(path.join(tmpdir(),'avenrail-acp-adapter-probe-')));
const work=path.join(root,'work');await fs.mkdir(work);
const result=await executeAcp({work,dir:path.join(root,'call'),prompt:'Return ready without using tools.',deadline:Date.now()+20000,signal:new AbortController().signal,scoped:true,sandbox:'workspace-write'},
 {provider,argv:[process.execPath,entry],readRoots:[path.resolve(entry,'../../../..')],network:'none',adapterVersion:version});
const initialized=Boolean(result.agentInfo)&&result.stopConfirmed;
console.log(JSON.stringify({stage:'INITIALIZATION_ONLY',initialized,agentInfo:result.agentInfo,roleStatus:result.status,error:result.error,stopConfirmed:result.stopConfirmed,evidence:root,modelExecutionVerified:false},null,2));
process.exitCode=initialized?0:1;
