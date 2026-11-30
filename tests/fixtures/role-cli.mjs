// Explicit CLI wiring fixture. No model, sandbox or database execution.
import vm from 'node:vm';
import {promises as fs} from 'node:fs';
import * as nodeModule from 'node:module';
const layout={"cli": "cli/cli", "doctor": "cli/doctor", "preview-next": "cli/preview-next", "next": "orchestration/next", "run": "orchestration/run", "supervisor": "orchestration/supervisor", "supervisor-worker": "orchestration/supervisor-worker", "supervisor-runtime": "orchestration/supervisor-runtime", "supervisor-policy": "orchestration/supervisor-policy", "supervisor-progress": "orchestration/supervisor-progress", "supervisor-watchdog": "orchestration/supervisor-watchdog", "recovery": "orchestration/recovery", "crash-recovery": "orchestration/crash-recovery", "follow-up": "orchestration/follow-up", "decision-context": "orchestration/decision-context", "decision-schema": "orchestration/decision-schema", "feedback": "orchestration/feedback", "failure-diagnosis": "orchestration/failure-diagnosis", "role-runner": "agents/role-runner", "role-limits": "agents/role-limits", "native-tools": "agents/native-tools", "implementation-handoff": "agents/implementation-handoff", "acceptance": "acceptance/acceptance", "coverage": "acceptance/coverage", "scope-audit": "acceptance/scope-audit", "plan-artifact": "acceptance/plan-artifact", "plan-syntax": "acceptance/plan-syntax", "plan-preflight": "acceptance/plan-preflight", "plan-batches": "acceptance/plan-batches", "plan-reuse": "acceptance/plan-reuse", "review-evidence": "acceptance/review-evidence", "success-marker": "acceptance/success-marker", "verification": "verification/verification", "verification-tools": "verification/verification-tools", "verification-recovery": "verification/verification-recovery", "browser": "verification/browser", "browser-actions": "verification/browser-actions", "web": "verification/web", "errors": "runtime/errors", "process": "runtime/process", "process-scope": "runtime/process-scope", "permissions": "runtime/permissions", "isolation": "runtime/isolation", "command-runner": "runtime/command-runner", "service-runner": "runtime/service-runner", "static-server": "runtime/static-server", "deadline-timer": "runtime/deadline-timer", "task-environment": "runtime/task-environment", "dependencies": "runtime/dependencies", "workspace": "workspace/workspace", "project": "workspace/project", "delivery": "delivery/delivery", "run-store": "state/run-store", "runtime-metrics": "state/runtime-metrics", "checkpoint": "state/checkpoint", "operator-observations": "state/operator-observations", "executors/output": "backends/output", "executors/types": "backends/types", "executors/events": "backends/events", "executors/claude": "backends/claude", "executors/tool-broker": "backends/tool-broker", "executors/codex": "backends/codex", "executors/backend": "backends/backend"};
layout['task-result']='state/task-result';
const captures=[],messages=[];
const processStub={argv:['node','cli',...process.argv.slice(2)],cwd:()=>'/fixture',exitCode:0};
const context=vm.createContext({process:processStub,console:{log:s=>messages.push(JSON.parse(s)),error:s=>messages.push(JSON.parse(s))}});
const modules=new Map();
const unexpected=()=>{throw Error('Unexpected fixture operation');};
const values={
 './crash-recovery.js':{crashRecoveryReady:unexpected,inspectSupervisorSession:unexpected},
 './next.js':{productRoot:'/fixture/product',runNext:async input=>{captures.push(input);return {status:'SUCCESS'};}},
 './supervisor-runtime.js':{canonicalRuntime:'/fixture/product'},
 './supervisor.js':{runSupervised:async input=>{captures.push({...input,supervised:true});return {status:'SUCCESS'};}},
 './preview-next.js':{previewNext:unexpected},'./doctor.js':{doctor:unexpected},'node:child_process':{spawnSync:unexpected},
 'node:fs':{promises:{readFile:async()=> 'Fixture task text'}},'node:path':{default:(await import('node:path')).default},
 './run.js':{runTask:unexpected},'./executors/codex.js':{codexPath:'/fixture/codex'},
 './web.js':{verify:unexpected,serve:unexpected,validateDelivery:unexpected},
};
async function load(id){
 if(modules.has(id))return modules.get(id);
 let mod;
 if(values[id]){const exports=values[id];mod=new vm.SyntheticModule(Object.keys(exports),function(){for(const[k,v]of Object.entries(exports))this.setExport(k,v);},{context});}
 else{
  const name=id==='./task-result.js'?'task-result':id==='entry'?'cli':id==='./role-limits.js'?'role-limits':id==='./executors/types.js'?'executors/types':null;if(!name)throw Error('Unexpected import '+id);
  const file=new URL('../../src/'+layout[name]+'.ts',import.meta.url);
  const original=await fs.readFile(file,'utf8');
  const source=original.replace(/(['"])(\.{1,2}\/[^'"]+\.js)\1/g,(full,q,ref)=>{const target=new URL(ref,file).pathname;const key=Object.keys(layout).find(key=>target.endsWith('/src/'+layout[key]+'.js'));return key?q+'./'+key+'.js'+q:full;});
  const output=nodeModule.stripTypeScriptTypes?nodeModule.stripTypeScriptTypes(source,{mode:'strip'}):(await import('esbuild')).transformSync(source,{loader:'ts',format:'esm',target:'es2022'}).code;
  mod=new vm.SourceTextModule(output,{context,importModuleDynamically:async id=>{
   const dependency=await load(id);
   if(dependency.status==='unlinked')await dependency.link(load);
   await dependency.evaluate();
   return dependency;
  }});
 }
 modules.set(id,mod);return mod;
}
const entry=await load('entry');await entry.link(load);await entry.evaluate();
console.log(JSON.stringify({captures,messages,exitCode:processStub.exitCode}));
