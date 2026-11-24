import {promises as fs} from 'node:fs';
import path from 'node:path';
import type {DiagnosticIdentity} from '../acceptance/acceptance.js';
import type {Locator,Page} from 'playwright';

export const captureName=(name:string)=>/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(name);

/** Project text is untrusted. Collect ordered DOM text without evaluating generated code. */
export async function captureText(locator:Locator){
    return locator.evaluateAll(nodes=>{
        if(nodes.length>256)throw Error('captureText exceeds 256 nodes; narrow the selector');
        const values=nodes.map(node=>node.textContent??'');
        if(values.some(text=>text.length>4096)||values.reduce((size,text)=>size+text.length,0)>32768)
            throw Error('captureText exceeds its text limit; narrow the selector');
        return values;
    });
}

/** Only existing application fixture hooks in the offline renderer receive JSON arguments. */
export function fixtureInput(step:{selector:string;value:string;expected:string}){
    const selector=step.selector.replace(/^window\./,'');
    if(!/^__[a-zA-Z][a-zA-Z0-9_]*\.[a-zA-Z][a-zA-Z0-9_]*$/.test(selector)||selector.length>128||
        step.expected!==''||step.value.length>32768)throw Error('setupFixture needs an application __namespace.method and bounded JSON arguments');
    const [namespace,method]=selector.split('.');
    const args=JSON.parse(step.value);
    if(method==='constructor'||!Array.isArray(args)||args.length>16)throw Error('Invalid fixture method or argument list');
    return {namespace,method,args};
}

export async function setupFixture(page:Page,step:{selector:string;value:string;expected:string}){
    const input=fixtureInput(step);
    if(!page.url().startsWith('file:///artifact/'))throw Error('setupFixture requires the mounted offline candidate page');
    await page.evaluate(async({namespace,method,args})=>{
        const obj=Object.getOwnPropertyDescriptor(window,namespace)?.value;
        if(!obj||![Object.prototype,null].includes(Object.getPrototypeOf(obj)))throw Error('Missing application fixture namespace');
        const fn=Object.getOwnPropertyDescriptor(obj,method)?.value;
        if(typeof fn!=='function')throw Error('Missing application fixture method');
        await fn.apply(obj,args);
    },input);
    return {phase:'fixture-setup',hook:step.selector};
}

export function browserEvidenceId(arg:string){
    return /^\{browserEvidence:([^{}]+)\}$/.exec(arg)?.[1];
}

export function requestedBrowserEvidence(checks:any[]):Set<string>{
    const ids=new Set<string>();
    for(const c of checks){
        if(c.method!=='command')continue;
        for(const arg of c.argv){
            const id=browserEvidenceId(arg);
            if(id!==undefined)ids.add(id);
        }
    }
    return ids;
}

/** Only export observations actually collected in this invocation of the browser. */
export async function writeBrowserEvidence(dir:string,id:string,identity:{candidateId:string;planDigest:string;contractDigest?:string;replayId?:string}&({verificationId:string}|DiagnosticIdentity),result:any){
    if(result.status!=='PASS')return;
    const steps=(result.observations??[]).filter((s:any)=>typeof s.action==='string');
    const captures=steps.filter((s:any)=>s.action==='captureText')
        .map((s:any)=>({name:s.value,selector:s.selector,url:s.url,text:s.actual}));
    const actions=steps.map((step:any)=>{
        if(step.action!=='captureText')return step;
        const {actual,...fields}=step;
        return {...fields,capture:step.value};
    });
    const attemptId=identity.replayId??('diagnosticId' in identity?identity.diagnosticId:identity.verificationId);
    const file=path.join(dir,'browser-evidence.json');
    await fs.writeFile(file,JSON.stringify({...identity,attemptId,check:id,status:'PASS',steps:actions,captures}),{flag:'wx',mode:0o400});
    return file;
}

export function resolveEvidenceArgs(check:any,files:ReadonlyMap<string,string>):string[]{
    return check.argv.map((arg:string)=>{
        const id=browserEvidenceId(arg);
        if(id===undefined)return arg;
        const file=files.get(id);
        if(!file||!check.dependsOn?.includes(id))throw Error('Missing fresh browser evidence from prerequisite '+id);
        return file;
    });
}
