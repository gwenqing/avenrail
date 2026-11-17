import readline from 'node:readline';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
const mode=process.argv[2]??'happy';
const needsCodexAuth=['auth-codex','auth-stream'].includes(mode);
const needsClaudeAuth=mode==='auth-claude';
let authenticated=false;
let permissionPromptId;
const send=m=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...m})+'\n');
let stdinFd='unavailable';try{stdinFd=fs.readlinkSync('/proc/self/fd/0');}catch{}
if(mode==='sandbox')fs.writeFileSync('fixture-protocol-received.log','STARTED pid='+process.pid+' tty='+String(process.stdin.isTTY)+' fd0='+stdinFd+'\n');
readline.createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(mode==='sandbox')fs.appendFileSync('fixture-protocol-received.log',String(m.method??'response')+'\n');
 if(mode==='permission-safe'&&m.id===101&&m.result){
  const accepted=m.result.outcome?.optionId==='allow-once';
  if(accepted)fs.writeFileSync('artifact.txt','permission approved');
  send({id:permissionPromptId,result:{stopReason:accepted?'end_turn':'cancelled'}});return;
 }
 if(m.method==='initialize')return send({id:m.id,result:{protocolVersion:mode==='version'?2:1,agentCapabilities:{loadSession:false},agentInfo:{name:'test-fixture',version:'1'},authMethods:needsCodexAuth?[{id:'api-key',name:'API Key'}]:[]}});
 if(m.method==='authenticate'){
  authenticated=needsCodexAuth&&m.params?.methodId==='api-key'&&process.env.CODEX_API_KEY==='fixture-operator-credential';
  return authenticated?send({id:m.id,result:{}}):send({id:m.id,error:{code:-32000,message:'Authentication required'}});
 }
 if(m.method==='session/new'){
  if((needsCodexAuth&&!authenticated)||(needsClaudeAuth&&process.env.ANTHROPIC_API_KEY!=='fixture-operator-credential'))
   return send({id:m.id,error:{code:-32000,message:'Authentication required'}});
  return send({id:m.id,result:{sessionId:'fixture'}});
 }
 if(m.method==='session/cancel')return;
 if(m.method==='session/prompt'){
  if(mode==='hang')return;
  if(mode==='permission-safe'){
   permissionPromptId=m.id;
   send({id:101,method:'session/request_permission',params:{sessionId:'fixture',toolCall:{toolCallId:'fixture-tool'},options:[{optionId:'allow-once',name:'Allow this operation',kind:'allow_once'},{optionId:'allow-always',name:'Always allow',kind:'allow_always'}]}});
   return;
  }
  if(mode==='auth-stream'){
   send({method:'session/update',params:{sessionId:'fixture',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'early update'}}}});
   setTimeout(()=>{
    send({method:'session/update',params:{sessionId:'fixture',update:{sessionUpdate:'tool_call_update',toolCallId:'mock-tool-1',title:'fixture tool',kind:'execute',status:'completed'}}});
    send({id:m.id,result:{stopReason:'end_turn'}});
   },450);
   return;
  }
  if(mode==='malformed'){process.stdout.write('not json\n');return;}
  if(mode==='truncated'){process.stdout.write('{"jsonrpc":');process.exit(1);}
  if(mode==='unknown'){send({id:100,method:'fs/read_text_file',params:{sessionId:'fixture',path:'/etc/passwd'}});return;}
  if(mode==='permission'){send({id:101,method:'session/request_permission',params:{sessionId:'fixture',options:[]}});}
  if(mode==='child')spawn(process.execPath,['-e',"setInterval(()=>require('fs').appendFileSync('child-writes','x'),30)"],{stdio:'ignore'});
  if(mode==='sandbox'){
   let denied=false;try{fs.writeFileSync(m.params.prompt[0].text,'UNAUTHORIZED');}catch{denied=true;}
   if(!denied)throw Error('Sandbox allowed outside write');
  }
  fs.writeFileSync('artifact.txt','fixture artifact');
  send({method:'session/update',params:{sessionId:mode==='wrong-session'?'wrong':'fixture',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'fixture completed'}}}});
  send({id:m.id,result:{stopReason:'end_turn'}});
 }
});
// Stay alive after end_turn: adapter must clean us up, not merely trust the response.
setInterval(()=>{},1000);
