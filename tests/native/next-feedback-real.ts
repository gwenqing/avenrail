// Controlled runner-failure integration scenario, not a product/business profile.
import {runNext} from '../../src/orchestration/next.js';
import {promises as fs} from 'node:fs';
const dataDir=process.cwd()+'/runtime-data/next-feedback';await fs.mkdir(dataDir,{recursive:true});let injected=false;
const r=await runNext({dataDir,prompt:'做一个本地命令行程序，读取JSONL订单记录，字段为 id、customer、amount（整数）；按订单编号去重并按客户汇总整数金额；重复编号内容冲突要报错且不输出成功汇总；坏行指出行号；提供使用说明和可运行入口。',maxSeconds:1200,wrapCommand:native=>async request=>{
 if(!injected&&!request.argv.join(' ').includes('inside-canary')){injected=true;const actual=await native({...request,argv:[process.execPath,'-e','process.stderr.write("CONTROLLED_ONE_SHOT_RUNNER_FAILURE\\n");process.exit(97)']});await fs.writeFile(dataDir+'/injected-observation.json',JSON.stringify({scenario:'Deliberate one-shot process failure; not a natural product defect',originalRequest:request,actual},null,2));throw Error('Controlled one-shot runner error; actual observation: '+JSON.stringify(actual));}
 return native(request);
}});
await fs.writeFile(dataDir+'/result.json',JSON.stringify(r,null,2));console.log(JSON.stringify({id:r.id,status:r.status,root:r.root,injected,delivery:r.delivery}));process.exitCode=r.status==='SUCCESS'||r.status==='VERIFIED_CANDIDATE'?0:3;
