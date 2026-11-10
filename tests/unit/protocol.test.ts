import {tmpdir as platformTmpdir} from 'node:os';
import {join as joinTempPath} from 'node:path';
import test from 'node:test';import assert from 'node:assert/strict';import {promises as fs} from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';import {once} from 'node:events';import {parseEvents,classifyFailure} from '../../src/backends/events.js';import {repairFeedback} from '../../src/orchestration/feedback.js';
test('A02 actual byte-chunk writer preserves raw JSONL, unknown events and usage',async()=>{const dir=await fs.mkdtemp(joinTempPath(platformTmpdir(),'avenrail-events-')),file=path.join(dir,'stdout.jsonl'),fd=await fs.open(file,'wx');const raw=await fs.readFile('tests/fixtures/native-probe.jsonl','utf8'),withUnknown=JSON.stringify({type:'future.event',value:'中文'})+'\n'+raw;await fs.writeFile(path.join(dir,'input.jsonl'),withUnknown);const child=spawn(process.execPath,['-e',"const b=require('node:fs').readFileSync(process.argv[1]);for(let i=0;i<b.length;i+=7)process.stdout.write(b.subarray(i,i+7));",path.join(dir,'input.jsonl')],{stdio:['ignore',fd.fd,'ignore']});await once(child,'close');await fd.close();const actual=await fs.readFile(file,'utf8');assert.equal(actual,withUnknown);assert.equal(parseEvents(actual).complete,true);assert.equal(parseEvents(actual).malformed,false);assert.deepEqual(parseEvents(actual).usage,parseEvents(raw).usage);});
test('A02 corrupted, truncated, failed event streams never sign successful generation',()=>{for(const raw of ['not-json\n','{"type":"turn.completed"}','null\n','{"type":"turn.started"}\n']){const p=parseEvents(raw);assert.ok(p.malformed||!p.complete);}assert.equal(parseEvents('{"type":"turn.completed"}\n{"type":"turn.failed","error":"lost stream"}\n').complete,false);});
test('counter feedback has correct profile and real counter controls',()=>{const message=repairFeedback({task:'counter task',profile:'web-counter',profileVersion:'web-counter/1',candidate:{candidateId:'c',checks:[{checkId:'C02',status:'FAIL',expected:'1',actual:'2'}],output:'evidence'}});assert.match(message,/increment/);assert.match(message,/decrement/);assert.doesNotMatch(message,/2048|G03|spawnEnabled/);assert.match(message,/web-counter\/1/);});
test('failure classifications stay distinct; fixtures validate parsing only',()=>{for(const [raw,expected]of [['Not logged in','AUTH'],['HTTP 429 quota exhausted','QUOTA'],['TLS handshake EOF','NETWORK'],['Operation not permitted','PERMISSION'],['spawn codex ENOENT','TOOL_MISSING']] as const)assert.equal(classifyFailure(raw).category,expected);});
test('native reconnect diagnostics do not erase a later complete turn; terminal failures stay fatal',()=>{
 const reconnect=JSON.stringify({type:'error',message:'Reconnecting... 2/5 (stream disconnected before completion: tls handshake eof)'})+'\n';
 const completed=JSON.stringify({type:'turn.completed',usage:{input_tokens:42,output_tokens:3}})+'\n';
 const result=parseEvents(reconnect+completed);assert.equal(result.complete,true);assert.equal(result.errors.length,1);assert.equal(result.recoveredErrors.length,1);
 assert.equal(parseEvents(reconnect).complete,false);
 assert.equal(parseEvents(reconnect+'{"type":"turn.failed","error":"transport exhausted"}\n'+completed).complete,false);
 assert.equal(parseEvents('{"type":"error","message":"unrecognized failure"}\n'+completed).complete,false);
 assert.equal(parseEvents(completed+'{"type":"turn.started"}\n').complete,false);
});
test('native log timestamp digits are not authentication or quota status codes',()=>{
 for(const stamp of ['13:31:07.372429Z','13:31:07.401Z'])assert.equal(classifyFailure(stamp+' ERROR stream disconnected: tls handshake eof').category,'NETWORK');
 assert.equal(classifyFailure('HTTP 401 Unauthorized').category,'AUTH');
 assert.equal(classifyFailure('HTTP 429 Too Many Requests').category,'QUOTA');
});
