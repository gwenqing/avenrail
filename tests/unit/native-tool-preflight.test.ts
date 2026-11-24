import {test} from 'node:test';
import assert from 'node:assert/strict';
import {verifiedToolOverrides,type InventoryProbe} from '../../src/agents/native-tools.js';
import {toolPreflightEvidence} from '../../src/orchestration/inspection.js';

const signal=new AbortController().signal;
const ok=(stdout:string)=>({stdout,status:0,signal:null});
const timeout={stdout:'CONFIDENTIAL',status:null,signal:'SIGKILL',error:Object.assign(Error(),{code:'ETIMEDOUT'})};

test('native preflight recovers its own read-only probe without replaying an agent invocation',async()=>{
 for(const stage of ['inventory','verify-disabled']){
  const probes:InventoryProbe[]=[];
  let interrupted=false;
  const overrides=await verifiedToolOverrides((args,ms)=>{
   const verifying=args.includes('-c');
   if((verifying?'verify-disabled':'inventory')===stage&&!interrupted){interrupted=true;return timeout;}
   if(probes.at(-1)?.errorCode&&probes.at(-1)?.stage===(verifying?'verify-disabled':'inventory'))assert.equal(ms,30000);
   return ok(JSON.stringify([{name:'fixture',enabled:!verifying,headers:{test:'CONFIDENTIAL'}}]));
  },Infinity,signal,probes);
  assert.equal(probes.length,3);assert.equal(probes.at(-1)?.stage,'verify-disabled');
  assert.deepEqual(overrides,['-c','mcp_servers.fixture={command="/usr/bin/false",enabled=false}']);
  assert.ok(!JSON.stringify(probes).includes('CONFIDENTIAL'));
 }
});

test('unconfirmed inventories fail closed; probes honor the deadline and do not echo native output',async()=>{
 for(const [result,expected,count] of [
  [timeout,/ETIMEDOUT/,2],[ok('CONFIDENTIAL'),/Malformed/,1],[ok(JSON.stringify({error:'CONFIDENTIAL'})),/Invalid/,1],
  [{...timeout,error:Object.assign(Error(),{code:'ENOENT'})},/ENOENT/,1]
 ] as const){
  const probes:InventoryProbe[]=[];
  await assert.rejects(()=>verifiedToolOverrides(()=>result,Infinity,signal,probes),error=>expected.test(String(error))&&!String(error).includes('CONFIDENTIAL'));
  assert.equal(probes.length,count);
 }
 const enabled=ok('[{"name":"fixture","enabled":true}]');
 await assert.rejects(()=>verifiedToolOverrides(()=>enabled,Infinity,signal,[]),/remain enabled/);
 await assert.rejects(()=>verifiedToolOverrides(()=>{throw Error('should not spawn');},Date.now()-1,signal,[]),/Deadline/);
 const abort=new AbortController();abort.abort();
 await assert.rejects(()=>verifiedToolOverrides(()=>{throw Error('should not spawn');},Infinity,abort.signal,[]),/abort/i);
});

test('the host diagnosis distinguishes a failed call from a subsequent successful scoped preflight',()=>{
 const failure={backend:'codex',role:'verifier',dir:'failure',failure:{category:'TOOL_CONFIGURATION'}};
 const success={backend:'codex',role:'controller',dir:'success',toolConfiguration:{effectiveInventoryVerified:true}};
 assert.equal(toolPreflightEvidence([success,failure])?.laterVerifiedCall,undefined);
 assert.equal(toolPreflightEvidence([failure,{...success,backend:'claude'}])?.laterVerifiedCall,undefined);
 assert.equal(toolPreflightEvidence([failure,success])?.laterVerifiedCall,'success');
 assert.equal(toolPreflightEvidence([success]),undefined);
});
