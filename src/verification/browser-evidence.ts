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
    const errors=[];
    if(step.expected!=='')errors.push('setupFixture.expected must be the empty string "". Put the expected result in a separate assertion after the interaction.');
    if(!/^__[a-zA-Z][a-zA-Z0-9_]*\.[a-zA-Z][a-zA-Z0-9_]*$/.test(selector)||selector.length>128)
        errors.push('setupFixture.selector must name an existing __namespace.method (optionally window.__namespace.method).');
    if(step.value.length>32768)errors.push('setupFixture.value exceeds the 32768-character limit.');
    if(errors.length)throw Error(errors.join(' '));
    const [namespace,method]=selector.split('.');
    let args;
    try{args=JSON.parse(step.value);}catch{throw Error('setupFixture.value must be valid JSON encoding the argument array.');}
    if(!Array.isArray(args))throw Error('Invalid fixture method or argument list: setupFixture.value must encode a JSON argument array. Received '+step.value.slice(0,180)+'. For a single object argument use [{...}], for no arguments use [].');
    if(method==='constructor')throw Error('setupFixture.selector cannot call constructor');
    if(args.length>16)throw Error('setupFixture.value allows at most 16 arguments');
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

/** A named input carries the text array from one fresh capture, including its producer identity. */
export function browserTextInput(arg:string){
    const match=/^\{browserText:([^{}]+):([a-zA-Z][a-zA-Z0-9_-]{0,63})\}$/.exec(arg);
    return match?{producer:match[1],name:match[2]}:undefined;
}

export function browserEvidenceId(arg:string){
    return /^\{browserEvidence:([^{}]+)\}$/.exec(arg)?.[1]??browserTextInput(arg)?.producer;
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

export type TextCapture={name:string;selector:string;url:string;text:string[]};
export function browserTextCaptures(steps:any[]):TextCapture[]{
    return steps.filter(s=>s.action==='captureText').map(s=>({name:s.value,selector:s.selector,url:s.url,text:s.actual}));
}

export class MissingBrowserText extends Error {
    readonly input:{producer:string;name:string};
    constructor(input:{producer:string;name:string},message:string){super(message);this.input=input;}
}

/** Only export observations actually collected in this invocation of the browser. */
export async function writeBrowserEvidence(dir:string,id:string,identity:{candidateId:string;planDigest:string;contractDigest?:string;replayId?:string}&({verificationId:string}|DiagnosticIdentity),result:any){
    if(result.status!=='PASS')return;
    const steps=(result.observations??[]).filter((s:any)=>typeof s.action==='string');
    const captures=browserTextCaptures(steps);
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

export function resolveEvidenceArgs(check:any,files:ReadonlyMap<string,string>,captures?:ReadonlyMap<string,TextCapture[]>):string[]{
    return check.argv.map((arg:string)=>{
        const id=browserEvidenceId(arg);
        if(id===undefined)return arg;
        const file=files.get(id);
        if(!file||!check.dependsOn?.includes(id))throw Error('Missing fresh browser evidence from prerequisite '+id);
        const input=browserTextInput(arg);
        if(!input)return file;
        const available=captures?.get(id)??[];
        const matches=available.filter(c=>c.name===input.name);
        if(matches.length!==1||!Array.isArray(matches[0].text)||!matches[0].text.length)
            throw new MissingBrowserText(input,'Missing nonempty text capture '+input.name+' from '+id+'; observed captures: '+JSON.stringify(available.map(c=>[c.name,c.text?.length])));
        return JSON.stringify(matches[0].text);
    });
}
