import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const supervisorFile=fileURLToPath(new URL('../../src/runtime/process-supervisor.py',import.meta.url));
const python=process.env.AVENRAIL_PYTHON_PATH??'python3';
const supportedKernel={skip:!['darwin','linux'].includes(process.platform)?'Requires a supported POSIX kernel process identity API':false};

async function journal(owner:any){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'avenrail-cleanup-'));
 await fs.mkdir(path.join(directory,'resources'));
 await fs.writeFile(path.join(directory,'session.json'),JSON.stringify({owner,status:'RUNNING'}));
 return {directory,resources:path.join(directory,'resources'),owner};
}
function runPython(code:string,args:string[]=[]){
 const result=spawnSync(python,['-B','-c',code,supervisorFile,...args],{encoding:'utf8',timeout:30000});
 if(result.error)throw result.error;
 return result;
}
async function waitGone(pid:number){
 for(let i=0;i<100;i++){
  try{process.kill(pid,0);}catch(error){if((error as NodeJS.ErrnoException).code==='ESRCH')return;throw error;}
  await new Promise(resolve=>setTimeout(resolve,25));
 }
 assert.fail(`sentinel process ${pid} remained alive`);
}
async function sentinel(){
 const child=spawn(python,['-c','import time; time.sleep(120)'],{stdio:'ignore'});
 await once(child,'spawn');
 return child;
}

test('terminal cleanup of 1,102 dead identities avoids whole-host scans and rechecks kernel identity',supportedKernel,async()=>{
 const fixture=await journal({pid:process.pid,boot:'fixture-owner-boot',unique:'fixture-owner'});
 try{
  const code=`import importlib.util,json,sys
import subprocess;subprocess.check_output=lambda *a,**k:'fixture-boot'
spec=importlib.util.spec_from_file_location('supervisor',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
directory,owner_pid=sys.argv[2],int(sys.argv[3]);owner=m.identity(owner_pid)
assert owner is not None
session={'owner':owner,'status':'RUNNING'};m.atomic(directory+'/session.json',session)
resources=directory+'/resources'
for i in range(1102):
 r={'owner':owner,'status':'STOPPED','stopConfirmed':True,'members':[{'pid':owner_pid,'boot':m.BOOT,'unique':'0'}]}
 m.atomic(resources+'/'+str(i).zfill(4)+'.json',r)
def forbidden(): raise AssertionError('terminal cleanup performed a whole-host process scan')
m.processes=forbidden
result=m.cleanup_session(directory)
print(json.dumps({'status':result['status'],'count':len(result['resources'])}))`;
  const result=runPython(code,[fixture.directory,String(process.pid)]);
  assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout.trim()),{status:'STOPPED',count:1102});
 }finally{await fs.rm(fixture.directory,{recursive:true,force:true});}
});

for(const hasGuard of [true,false])test('a falsely terminal journal still terminates a live matching owned process '+(hasGuard?'with guard':'from members'),supportedKernel,async()=>{
 const child=await sentinel(),fixture=await journal({pid:process.pid,boot:'fixture-owner-boot',unique:'fixture-owner'});
 try{
  const code=`import importlib.util,json,sys
import subprocess;subprocess.check_output=lambda *a,**k:'fixture-boot'
spec=importlib.util.spec_from_file_location('supervisor',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
directory,pid=sys.argv[2],int(sys.argv[3]);owner=m.identity(int(sys.argv[4]));guard=m.identity(pid)
assert owner and guard
m.atomic(directory+'/session.json',{'owner':owner,'status':'RUNNING'})
m.atomic(directory+'/resources/one.json',{'owner':owner,'status':'STOPPED','stopConfirmed':True,${hasGuard?"'guard':guard,":''}'members':[guard]})
result=m.cleanup_session(directory);print(json.dumps({'status':result['status']}))`;
  const result=runPython(code,[fixture.directory,String(child.pid),String(process.pid)]);
  assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout.trim()),{status:'STOPPED'});
  assert.ok(child.pid);await waitGone(child.pid);
 }finally{
  try{child.kill('SIGKILL');}catch{}
  await fs.rm(fixture.directory,{recursive:true,force:true});
 }
});

test('a stale boot identity does not signal a recycled PID occupant',supportedKernel,async()=>{
 const child=await sentinel(),fixture=await journal({pid:process.pid,boot:'fixture-owner-boot',unique:'fixture-owner'});
 try{
  const code=`import importlib.util,json,sys
import subprocess;subprocess.check_output=lambda *a,**k:'fixture-boot'
spec=importlib.util.spec_from_file_location('supervisor',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
directory,pid=sys.argv[2],int(sys.argv[3]);owner=m.identity(int(sys.argv[4]));current=m.identity(pid)
assert owner and current
m.atomic(directory+'/session.json',{'owner':owner,'status':'RUNNING'})
stale=dict(current,boot='different-boot')
m.atomic(directory+'/resources/one.json',{'owner':owner,'status':'STOPPED','stopConfirmed':True,'guard':stale,'members':[stale]})
m.processes=lambda: (_ for _ in ()).throw(AssertionError('stale boot identity triggered discovery'))
result=m.cleanup_session(directory);print(json.dumps({'status':result['status']}))`;
  const result=runPython(code,[fixture.directory,String(child.pid),String(process.pid)]);
  assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout.trim()),{status:'STOPPED'});
  assert.ok(child.pid);process.kill(child.pid,0);
 }finally{
  try{child.kill('SIGKILL');}catch{}
  await fs.rm(fixture.directory,{recursive:true,force:true});
 }
});

test('cleanup rejects a resource journal owned by a different task owner',supportedKernel,async()=>{
 const fixture=await journal({pid:process.pid,boot:'fixture-owner-boot',unique:'fixture-owner'});
 try{
  const code=`import importlib.util,json,sys
import subprocess;subprocess.check_output=lambda *a,**k:'fixture-boot'
spec=importlib.util.spec_from_file_location('supervisor',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
directory=sys.argv[2];owner=m.identity(int(sys.argv[3]));assert owner
m.atomic(directory+'/session.json',{'owner':owner,'status':'RUNNING'})
m.atomic(directory+'/resources/one.json',{'owner':dict(owner,unique='wrong-owner'),'status':'STOPPED','stopConfirmed':True})
try:m.cleanup_session(directory)
except RuntimeError as e:
 assert str(e)=='Process ownership journal mismatch';print('REJECTED')
else:raise AssertionError('mismatched resource owner was accepted')`;
  const result=runPython(code,[fixture.directory,String(process.pid)]);
  assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),'REJECTED');
 }finally{await fs.rm(fixture.directory,{recursive:true,force:true});}
});
