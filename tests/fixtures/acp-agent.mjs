import readline from 'node:readline';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
const mode=process.argv[2]??'happy';
const send=m=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...m})+'\n');
readline.createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);if(m.method==='initialize')return send({id:m.id,result:{protocolVersion:mode==='version'?2:1,agentCapabilities:{loadSession:false},agentInfo:{name:'test-fixture',version:'1'}}});
 if(m.method==='session/new')return send({id:m.id,result:{sessionId:'fixture'}});
 if(m.method==='session/cancel')return;
 if(m.method==='session/prompt'){
  if(mode==='hang')return;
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
