import {captureText,setupFixture} from './browser-evidence.js';
import {PixelAssertions} from './pixel-assertions.js';
import {offlineBrowser,offlineURL} from './offline-browser.js';
import {browserAction,browserSelection} from './browser-actions.js';
import {superviseBrowser} from '../runtime/process-scope.js';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {chromium,request as httpRequest,type APIRequestContext,type BrowserContext,type Page} from 'playwright';
import {browserOptions,auditBrowser} from './browser.js';
import {withService,localURL,type ServiceSpec} from '../runtime/service-runner.js';
import type {RunnerContext} from '../runtime/command-runner.js';
const str={type:'string'},strings={type:'array',items:str};
const service={type:'object',additionalProperties:false,required:['argv','readyPath','readyStatus','timeoutMs'],properties:{argv:strings,readyPath:str,readyStatus:{type:'integer'},timeoutMs:{type:'integer',minimum:1}}};
const step={type:'object',additionalProperties:false,required:['action','selector','value','expected'],properties:{action:{type:'string',enum:['goto','reload','click','fill','select','press','keyDown','keyUp','check','uncheck','setupFixture','captureText','capturePixels','assertPixels','assertText','assertValue','assertVisible','assertCount','assertURL','GET','POST','PUT','PATCH','DELETE','restart','session','page','upload','drag','draw','wheel','download']},selector:str,value:str,expected:str,timeoutMs:{type:'integer',minimum:1}}};
export const planSchema={type:'object',additionalProperties:false,required:['coverage','checks'],properties:{coverage:str,checks:{type:'array',items:{type:'object',additionalProperties:false,required:['id','requirement','sourceRefs','sourceQuote','required','method','argv','expectedExit','expectedStdout','timeoutMs','service','steps'],properties:{id:str,requirement:str,sourceRefs:strings,sourceQuote:str,required:{type:'boolean'},method:{type:'string',enum:['command','http','browser','semantic']},argv:strings,expectedExit:{type:'integer'},expectedStdout:{type:'string',description:'Literal substring of stdout only. Test runners may report to stderr. When verifying test execution, assert that tests actually ran and passed using a runner result or a wrapper that checks the exit status and report before emitting its own stdout marker. Preserve an explicitly required output stream.'},timeoutMs:{type:'integer',minimum:1},phase:{type:'string',enum:['preparation']},dependsOn:strings,service:{anyOf:[service,{type:'object',additionalProperties:false,required:['file'],properties:{file:{type:'string',minLength:1}}},{type:'null'}]},steps:{type:'array',items:step}}}}}};
class ObservationMismatch extends Error {
 constructor(readonly actual:unknown){super('Last observed value: '+JSON.stringify(actual));}
}
async function observedUntil<T>(read:()=>Promise<T>,accept:(value:T)=>boolean,deadline:number){
 let actual:T;
 do{
  actual=await read();
  if(accept(actual))return actual;
  await new Promise(r=>setTimeout(r,50));
 }while(Date.now()<deadline);
 throw new ObservationMismatch(actual);
}
function subset(actual:any,expected:any):boolean{return expected!==null&&typeof expected==='object'?Object.keys(expected).every(k=>actual!=null&&subset(actual[k],expected[k])):actual===expected;}
/** Check navigation arguments against the service actually assigned to this run. */
export function browserAddressFailure(base:string,steps:any[],resolve=localURL) {
 for(const [index,step] of steps.entries()){
  if(step.action!=='goto' && step.action!=='assertURL')continue;
  const field=step.action==='goto'?'value':'expected';
  try{resolve(base,step[field]);}
  catch(error){return {status:'ERROR',phase:'plan',step:index+1,action:step.action,field,
   argument:step[field],serviceOrigin:base,error:String(error)};}
 }
}
export type OfflineObservationIsolation={network:'none';readOnlyRoot:true;artifactReadOnly:true;user:string;image:string};
type PageFacts={url:string;title:string;selectors:{selector:string;count:number;text:string[]}[]};

export async function collectOfflinePage(context:RunnerContext,project:string,file:string,selectors:string[],evidenceDir:string){
 const check={method:'browser',service:{file},steps:[],timeoutMs:Math.min(20000,context.deadline()-Date.now())};
 const result=await runWebCheck(context,project,check,evidenceDir,selectors.length?selectors:['h1']);
 const page=result.observations.find(o=>o.pageFacts)?.pageFacts as PageFacts|undefined;
 const pageErrors:string[]=result.observations.find(o=>o.pageErrors)?.pageErrors??[];
 const isolation=result.observations.find(o=>o.isolation)?.isolation;
 const verified:OfflineObservationIsolation|undefined=isolation?.network==='none'&&isolation.artifactReadOnly===true&&isolation.readOnlyRoot===true&&
  isolation.user==='1000:1000'&&typeof isolation.image==='string'?{network:'none',artifactReadOnly:true,readOnlyRoot:true,user:isolation.user,image:isolation.image}:undefined;
 return {complete:result.status==='PASS'&&Boolean(page),page,pageErrors:pageErrors.slice(0,4).map(s=>s.slice(0,160)),
  isolation:verified,
  screenshot:await fs.stat(path.join(evidenceDir,'browser-0','page.png')).then(s=>s.isFile(),error=>{if(error.code!=='ENOENT')throw error;return false;}),
  error:result.error};
}

export function webCheck(context:RunnerContext,project:string,check:any,evidenceDir:string){
 return runWebCheck(context,project,check,evidenceDir);
}

async function runWebCheck(context:RunnerContext,project:string,check:any,evidenceDir:string,observe?:string[]){
 if(!observe&&(!Array.isArray(check.steps)||!check.steps.length||check.method==='browser'&&!check.steps.some((s:any)=>s.action.startsWith('assert')||s.action==='download')))throw Error('Web checks require actual request/interactions and browser assertions');if(!check.service)throw Error('Web check needs managed service specification');await fs.mkdir(path.join(context.work,'service-data'),{recursive:true});
 const serviceSpec:ServiceSpec={...check.service,timeoutMs:Math.min(check.timeoutMs,check.service.timeoutMs)};
 const observations:any[]=[],services:any[]=[],captures:Record<string,any>={};
 const expand=(value:string)=>value.replace(/\{\{([^}]+)\}\}/g,(_,key)=>{const parts=key.split('.');let v:any=captures;for(const part of parts)v=v?.[part];if(v===undefined)throw Error('Unknown capture: '+key);return String(v);});
 const phases:any[][]=[[]];for(const step of check.steps){if(step.action==='restart')phases.push([]);else phases.at(-1)!.push(step);}
 const httpSessions=new Map<string,APIRequestContext>();let httpSession='default';
 try{for(const steps of phases){
  const offline=check.method==='browser' && Object.hasOwn(check.service,'file')
   ? await offlineBrowser(context,project,check.service.file,check.timeoutMs) : null;
  const resolve=offline?offlineURL:localURL;
  let browserReady=false;
  const runPhase=async(base:string)=>{
   if(check.method==='http'){for(const step of steps){
    if(step.action==='session'){httpSession=step.value||'default';continue;}
    if(!httpSessions.has(httpSession))httpSessions.set(httpSession,await httpRequest.newContext());
    const url=localURL(base,expand(step.selector)),method=step.action;if(!['GET','POST','PUT','PATCH','DELETE'].includes(method))throw Error('Invalid HTTP action');const body=expand(step.value);
    const expected=JSON.parse(expand(step.expected));const r=await httpSessions.get(httpSession)!.fetch(url,{method,data:body||undefined,headers:{...(body?{'Content-Type':'application/json'}:{}),...expected.requestHeaders},maxRedirects:0,timeout:Math.max(1,Math.min(10000,context.deadline()-Date.now()))});const text=await r.text();const actual={url,method,status:r.status(),body:text,session:httpSession};observations.push(actual);
    assert.equal(r.status(),expected.status);if(expected.includes!==undefined)assert.ok(text.includes(expected.includes));let json:any;if(expected.json!==undefined||expected.capture){json=JSON.parse(text);if(expected.json!==undefined)assert.ok(subset(json,expected.json));if(expected.capture)captures[expected.capture]=json;}
   }}else{
    const invalid=browserAddressFailure(base,steps,resolve);
    if(invalid){observations.push(invalid);throw Error(JSON.stringify(invalid));}
    let browserPids:number[]=[];
    const errors:string[]=[];
    const options=browserOptions(Math.max(1,Math.min(30000,context.deadline()-Date.now())));
    if(offline){options.executablePath=offline.launcher;options.env={...options.env,...offline.env};}
    const browser=await chromium.launch(superviseBrowser(options,options.executablePath??chromium.executablePath()));const closeBrowser=()=>{void browser.close();};context.signal.addEventListener('abort',closeBrowser,{once:true});const browserTimer=setTimeout(closeBrowser,Math.max(1,Math.min(check.timeoutMs,context.deadline()-Date.now())));try{
     const phaseDir=path.join(evidenceDir,'browser-'+services.length);await fs.mkdir(phaseDir,{recursive:true});await auditBrowser(browser,phaseDir);if(offline)observations.push({isolation:await offline.isolation()});const pixels=new PixelAssertions(phaseDir);const processSession=await browser.newBrowserCDPSession();const processInfo=await processSession.send('SystemInfo.getProcessInfo');await processSession.detach();browserPids=processInfo.processInfo.map(p=>p.id).filter(id=>Number.isInteger(id)&&id>0);observations.push({browserProcessInfo:processInfo});const contexts=new Map<string,BrowserContext>(),pages=new Map<string,Page>();let sessionName='default';
     const selectPage=async(name:string)=>{if(!contexts.has(sessionName)){const ctx=await browser.newContext(offline?{offline:true,serviceWorkers:'block'}:{});await ctx.route('**/*',route=>{
      try{resolve(base,route.request().url());return route.continue();}catch{return route.abort();}
     });contexts.set(sessionName,ctx);}const key=sessionName+'/'+name;if(!pages.has(key)){const p=await contexts.get(sessionName)!.newPage();p.setDefaultTimeout(Math.max(1,Math.min(10000,check.timeoutMs)));p.on('pageerror',e=>{if(errors.length<20)errors.push(String(e).slice(0,2000));});p.on('console',m=>{if(!observe&&observations.length<1000)observations.push({session:sessionName,console:{type:m.type(),text:m.text()}});});p.on('response',r=>{if(!observe&&observations.length<1000)observations.push({network:{url:r.url(),status:r.status()}});});pages.set(key,p);}return pages.get(key)!;};
     let page=await selectPage('default');
     if(offline){await page.goto(offline.entry);observations.push({action:'openFile',url:page.url(),offline:true,image:offline.image});}
     browserReady=true;
     if(observe){
      const selectors=[];
      for(const selector of observe){
       const matched=await page.locator('css='+selector).evaluateAll(nodes=>({count:nodes.length,text:nodes.slice(0,8).map(node=>{
        const value=node instanceof HTMLElement?node.innerText:node.textContent;
        return (value??'').slice(0,160);
       })}));
       selectors.push({selector,...matched});
      }
      observations.push({pageFacts:{url:resolve(base,page.url()).slice(0,512),title:(await page.title()).slice(0,240),selectors}});
     }
     for(const step of steps){const locator=page.locator(step.selector||'html');let actual:any;const assertionDeadline=Math.min(context.deadline(),Date.now()+(Number.isSafeInteger(step.timeoutMs)&&step.timeoutMs>0?Math.min(step.timeoutMs,check.timeoutMs):10000));try{switch(step.action){
      case 'session':sessionName=step.value||'default';page=await selectPage('default');break;case 'page':page=await selectPage(step.value||'default');break;
      case 'setupFixture':
       if(!offline)throw Error('setupFixture requires an offline file service');
       actual=await setupFixture(page,step);break;
      case 'captureText':actual=await captureText(locator);break;
      case 'capturePixels':case 'assertPixels':actual=await pixels.run(page,step,assertionDeadline);break;
      case 'keyDown':case 'keyUp':case 'upload':case 'drag':case 'draw':case 'wheel':case 'download':actual=await browserAction(page,step,project,phaseDir);break;
      case 'goto':await page.goto(resolve(base,step.value || (offline?offline.entry:'/')));break;case 'reload':await page.reload();break;case 'click':await locator.click();break;case 'fill':await locator.fill(step.value);break;case 'select':await locator.selectOption(browserSelection(step.value));break;case 'press':await locator.press(step.value);break;case 'check':await locator.check();break;case 'uncheck':await locator.uncheck();break;
      case 'assertText':actual=await observedUntil(()=>locator.innerText(),v=>v.includes(step.expected),assertionDeadline);break;case 'assertValue':actual=await observedUntil(()=>locator.inputValue(),v=>v===step.expected,assertionDeadline);break;case 'assertVisible':actual=await observedUntil(()=>locator.isVisible(),v=>v===true,assertionDeadline);break;case 'assertCount':actual=await observedUntil(()=>locator.count(),v=>v===Number(step.expected),assertionDeadline);break;case 'assertURL':actual=page.url();assert.equal(actual,resolve(base,step.expected));break;default:throw Error('Invalid browser action');}
      observations.push({action:step.action,selector:step.selector,value:step.value,expected:step.expected,actual,url:page.url()});
     }catch(error){if(error instanceof ObservationMismatch)actual=error.actual;const message='Browser step '+step.action+' selector '+JSON.stringify(step.selector)+' expected '+JSON.stringify(step.expected)+': '+String(error);observations.push({action:step.action,selector:step.selector,value:step.value,expected:step.expected,actual,url:page.url(),status:'FAIL',error:String(error)});throw Error(message);}
     }await page.screenshot({path:path.join(phaseDir,'page.png'),fullPage:!observe});if(!observe)assert.deepEqual(errors,[]);
    }finally{observations.push({pageErrors:errors});clearTimeout(browserTimer);context.signal.removeEventListener('abort',closeBrowser);await browser.close();const active=()=>offline?[]:browserPids.filter(pid=>{try{process.kill(pid,0);return true;}catch(error){return (error as NodeJS.ErrnoException).code!=='ESRCH';}});const until=Date.now()+3000;while(active().length&&Date.now()<until)await new Promise(r=>setTimeout(r,50));const remaining=active();observations.push({browserVersion:browser.version(),browserPids,remainingPids:remaining,stopConfirmed:remaining.length===0});if(remaining.length)throw Error('STOP_UNCONFIRMED: browser processes');}
   }return {observations:observations.length};
  };
  const session=offline?await (async()=>{
   let error:string|undefined;
   try{await runPhase(offline.entry);}catch(e){error=String(e);}finally{await offline.cleanup();}
   return {service:{base:offline.entry,transport:'offline-container',ready:browserReady,closed:true,image:offline.image},error};
  })():await withService(context,project,serviceSpec,runPhase);
  services.push(session.service);
  if(!session.service.closed || session.error?.includes('STOP_UNCONFIRMED')){
   context.onStop(false);
   return {status:'ERROR',error:session.error?.includes('STOP_UNCONFIRMED')?session.error:'STOP_UNCONFIRMED: service cleanup',services,observations};
  }
  if(session.error){
   if(observations.some(o=>o.phase==='plan' && o.status==='ERROR'))
    return {status:'ERROR',failureKind:'CHECKER_PLAN_INVALID',error:session.error,services,observations};
   const executionError=(check.method==='browser' && !browserReady) || !session.service.ready || /Unknown capture|Invalid HTTP action|Invalid browser action|strict mode violation|Unknown engine/i.test(session.error);
   return {status:executionError?'ERROR':'FAIL',error:session.error,services,observations};
  }
 }
 return {status:'PASS',services,observations};
 }finally{await Promise.all([...httpSessions.values()].map(session=>session.dispose()));}
}
