/** Explicit real-model ACP smoke. Never part of unattended CI: requires an operator-owned key file. */
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {loadAcpConfig} from '../../src/backends/acp-config.js';
import {executeAcp} from '../../src/backends/acp.js';
import {backendId} from '../../src/backends/types.js';
import {inProcessScope} from '../../src/runtime/process-scope.js';
import {acquireLease} from '../../src/workspace/workspace.js';

const [providerName,configFile]=process.argv.slice(2);
if(!providerName||!configFile||!path.isAbsolute(configFile))
 throw Error('Usage: node --import tsx tests/native/acp-live-smoke.ts codex|claude /absolute/acp.json');
const provider=backendId(providerName);
const {config}=await loadAcpConfig(configFile,provider);
if(config.network!=='model'||!config.auth)throw Error('Real-model smoke requires an explicit private operator API-key file and restricted model network');
const testRoot=process.env.AVENRAIL_TEST_ROOT??tmpdir();
const root=await fs.realpath(await fs.mkdtemp(path.join(testRoot,'avenrail-acp-live-')));
const work=path.join(root,'work'),dir=path.join(root,'call');
await fs.mkdir(work,{mode:0o700});
const expected='AVENRAIL_ACP_LIVE_PROBE_OK';
const lease=await acquireLease(path.join(root,'state'),'acp-live-smoke');
let result:any,leaseReleaseError:string|undefined;
try{
 result=await inProcessScope(lease.scope,()=>executeAcp({
  work,dir,
  prompt:'Create a new file named probe-result.txt in the current working directory. Its entire contents must be the single line '+expected+'. Actually write the file using your tools, not just describe how. Do not access files outside this work directory.',
  scoped:true,sandbox:'workspace-write',deadline:Date.now()+180000,signal:new AbortController().signal
 },config));
}finally{try{await lease.release();}catch(e){leaseReleaseError=String(e);}}
const content=await fs.readFile(path.join(work,'probe-result.txt'),'utf8').catch(()=>null);
const verified=result?.status==='GENERATED'&&result.stopConfirmed===true&&content?.trim()===expected&&!leaseReleaseError;
console.log(JSON.stringify({
 stage:'LIVE_AUTHENTICATED_MODEL_SMOKE',provider,adapterVersion:config.adapterVersion,
 roleStatus:result.status,stopConfirmed:result.stopConfirmed,authentication:result.authentication,
 approvedPermissions:result.approvedPermissions,receivedUpdates:result.eventCount,
 artifactVerified:content?.trim()===expected,modelExecutionVerified:verified,
 failureCategory:result?.failure?.category??null,diagnostic:result?.error??null,leaseReleaseError,
 evidenceDirectory:root
},null,2));
process.exitCode=verified?0:1;
