import {captureName,fixtureInput} from './browser-evidence.js';
import {pixelExpectation} from './pixel-expectation.js';

/** Dynamic IDs can be selected by visible label without relying on native menu key handling. */
export function browserSelection(value:string):string|{label?:string;value?:string;index?:number} {
 if(!value.trim().startsWith('{'))return value;
 const selected=JSON.parse(value),keys=selected&&typeof selected==='object'&&!Array.isArray(selected)?Object.keys(selected):[];
 if(keys.length!==1||!['label','value','index'].includes(keys[0]))throw Error('Select expects one label, value or index');
 const key=keys[0];if(key==='index'? !Number.isInteger(selected.index)||selected.index<0 : typeof selected[key]!=='string'||!selected[key].length)throw Error('Invalid select option');
 return selected;
}

export function validateBrowserSteps(steps:any[],reject:(step:number,message:string)=>void,offline=false) {
 const textNames=new Set<string>();
 const captures=new Map<string,string>();
 let pendingFixture=0,interacted=false;
 let session='default',page='default';
 for(const [index,s] of steps.entries()){
  try{
   if(!s||typeof s.action!=='string'||['selector','value','expected'].some(k=>typeof s[k]!=='string'))throw Error('Browser step fields must be strings');
   if(s.timeoutMs!==undefined&&(!Number.isSafeInteger(s.timeoutMs)||s.timeoutMs<1))throw Error('Invalid step timeout');
   const scope=JSON.stringify([session,page,s.selector]);
   if(pendingFixture){
    if(['press','keyDown','click','fill','select','check','uncheck','drag','draw','wheel'].includes(s.action))interacted=true;
    if(interacted&&(s.action.startsWith('assert')||s.action==='captureText'))pendingFixture=0;
    else if(['setupFixture','restart','page','session','goto','reload'].includes(s.action))
     throw Error('Observe a real interaction on the prepared page before replacing the fixture');
   }
   switch(s.action){
    case 'setupFixture':
     if(!offline)throw Error('setupFixture requires an offline file service');
     fixtureInput(s);pendingFixture=index+1;interacted=false;break;
    case 'restart':captures.clear();session=page='default';break;
    case 'session':session=s.value||'default';page='default';break;
    case 'page':page=s.value||'default';break;
    case 'captureText':
     if(!s.selector.trim()||!captureName(s.value)||textNames.has(s.value)||s.expected!==''||textNames.size>=64)
      throw Error('captureText needs a selector, a unique capture name, and an empty expected field (limit 64 captures per check)');
     textNames.add(s.value);break;
    case 'capturePixels':
     if(!s.value||captures.has(s.value))throw Error('Pixel capture needs a unique reference name');
     if(s.expected.trim())pixelExpectation(s);
     captures.set(s.value,scope);break;
    case 'assertPixels':
     pixelExpectation(s);
     if(s.value&&captures.get(s.value)!==scope)throw Error('Missing earlier capture on this page and selector: '+s.value);
     break;
    case 'select':browserSelection(s.value);break;
    case 'press':case 'keyDown':case 'keyUp':case 'drag':
     if(!s.value.trim())throw Error('Missing action value');break;
    case 'upload':{
     const names=s.value.startsWith('[')?JSON.parse(s.value):[s.value];
     if(!Array.isArray(names)||!names.length||names.length>20||names.some(n=>typeof n!=='string'||!n||n.startsWith('/')||n.split(/[\\/]/).includes('..')))throw Error('Expected candidate-relative files');
     break;
    }
    case 'draw':{
     const points=JSON.parse(s.value);
     if(!Array.isArray(points)||points.length<2||points.length>200||points.some(p=>!Number.isFinite(p?.x)||!Number.isFinite(p?.y)||p.x<0||p.y<0))throw Error('Invalid pointer path');
     break;
    }
    case 'wheel':{
     const delta=JSON.parse(s.value);
     if(!Number.isFinite(delta?.x)||!Number.isFinite(delta?.y))throw Error('Invalid wheel delta');
     break;
    }
    case 'download':{
     const expected=JSON.parse(s.expected);
     if(!expected||!['filename','includes','json','zip'].some(k=>Object.hasOwn(expected,k)))throw Error('Download requires an assertion');
     break;
    }
    case 'assertCount':if(!s.expected.trim()||!Number.isSafeInteger(Number(s.expected))||Number(s.expected)<0)throw Error('Expected nonnegative count');break;
    case 'goto':case 'reload':case 'click':case 'fill':case 'check':case 'uncheck':
    case 'assertText':case 'assertValue':case 'assertVisible':case 'assertURL':break;
    default:throw Error('Unsupported browser action');
   }
  }catch(error){reject(index+1,String(s?.action)+': '+String(error));}
 }
 if(pendingFixture)reject(pendingFixture,'Fixture setup must be followed by a real interaction and a DOM observation on the same page');
}
