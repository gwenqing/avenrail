#!/usr/bin/env node
// Explicit protocol fixture, NOT a language model or native sandbox.
import {promises as fs} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const args=process.argv.slice(2),option=name=>args[args.indexOf(name)+1];
if(args.includes('--version')){console.log('2.1.248 (Claude Code)');process.exit(0);}
if(args.length===1&&args.includes('--help')){console.log('Usage: claude [options] [prompt]');process.exit(0);}
assert.equal(option('--tools'),'');assert.equal(option('--setting-sources'),'');
assert.ok(args.includes('--restricted'));assert.ok(args.includes('--strict-mcp-config'));
assert.equal(option('--permission-mode'),'dontAsk');assert.equal(option('--allowedTools'),'mcp__avenrail__run');
const settings=JSON.parse(await fs.readFile(option('--settings'),'utf8'));
assert.equal(settings.disableAllHooks,true);
const configFile=option('--mcp-config');
const config=JSON.parse(await fs.readFile(configFile,'utf8')).mcpServers.avenrail;
assert.equal((await fs.stat(configFile)).mode&0o777,0o600);
// Full-argv preflight validates safety arguments but never contacts MCP or a model.
if(args.includes('--help')){assert.ok(args.includes('--json-schema'));assert.ok(args.includes('--resume'));console.log('Usage: claude [options] [prompt]');process.exit(0);}
let prompt='';for await(const chunk of process.stdin)prompt+=chunk;
const emit=e=>console.log(JSON.stringify(e));
const session=option('--resume')&&args.includes('--resume')?option('--resume'):'fixture-session';
emit({type:'system',subtype:'init',session_id:session});
async function rpc(id,method,params){const r=await fetch(config.url,{method:'POST',headers:{...config.headers,'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id,method,params})});assert.equal(r.status,200);return r.json();}
await rpc(1,'initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'fixture',version:'1'}});
const tools=await rpc(2,'tools/list',{});assert.deepEqual(tools.result.tools.map(t=>t.name),['run']);
if(prompt.includes('FIXTURE_MALFORMED')){console.log('not json');process.exit(0);}
const script=prompt.includes('FIXTURE_CANCEL')?"setTimeout(()=>{},30000)":"require('fs').writeFileSync('artifact.txt','FIXTURE_ONLY\\n');console.log('fixture wrote file')";
const checked=await rpc(3,'tools/call',{name:'run',arguments:{argv:[process.execPath,'-e',script],cwd:'.',timeoutMs:prompt.includes('FIXTURE_CANCEL')?30000:2000}});
if(checked.result.isError){emit({type:'result',subtype:'error_during_execution',is_error:true,session_id:session,errors:['fixture command failed']});process.exit(1);}
const structured=args.includes('--json-schema')?{ok:true}:undefined;
emit({type:'result',subtype:'success',is_error:false,session_id:prompt.includes('FIXTURE_SESSION_MISMATCH')?'other-session':session,result:'fixture completed',structured_output:structured,usage:{input_tokens:7,output_tokens:3},total_cost_usd:0});

