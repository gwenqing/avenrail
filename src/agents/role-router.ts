import type {ActionState} from '../state/run-state.js';
import {modelConnection,type ModelConnection} from '../backends/model-connection.js';
import {resolveCoverageQuotes} from '../acceptance/acceptance.js';
import path from 'node:path';
import {promises as fs} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {backendId,modelId,type BackendId} from '../backends/types.js';

const groups=['controller','executor','verifier','reviewer','supervisor'] as const;
type Group=typeof groups[number];
const overrides=['supervisor-diagnosis','supervisor-repair','supervisor-review'];
const scopes=['source','task-evidence','task-environment','runtime-diagnostics'] as const;
type Scope=typeof scopes[number];
type Binding={backend:BackendId;model?:string;connection?:string};
type Policy={version:1;connections?:Record<string,ModelConnection>;maxCostUsd?:number;independentReview:boolean;independentRepairReview:boolean;maxCalls:number;maxSwitches:number;
    roles:Record<string,Binding[]>;allow:Partial<Record<BackendId,Scope[]>>};
function keys(value:any,allowed:readonly string[]){
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!allowed.includes(k)))throw Error('Invalid role policy fields');
}
function budget(n:any,min:number){
    if(!Number.isSafeInteger(n)||n<min)throw Error('Invalid role routing budget');
    return n as number;
}
export function parseRolePolicy(p:any):Policy{
    keys(p,['version','independentReview','independentRepairReview','maxCalls','maxSwitches','maxCostUsd','roles','allow','connections']);
    if(p.version!==1||typeof p.independentReview!=='boolean'||typeof p.independentRepairReview!=='boolean')throw Error('Invalid role policy version or independence settings');
    keys(p.roles,[...groups,...overrides]);keys(p.allow,['codex','claude','opencode','codebuddy']);
    if(p.maxCostUsd!==undefined&&(!Number.isFinite(p.maxCostUsd)||p.maxCostUsd/p.maxCalls<=0))throw Error('Invalid USD budget');
    const connections:Record<string,ModelConnection>=Object.create(null);
    if(p.connections!==undefined){
        if(!p.connections||typeof p.connections!=='object'||Array.isArray(p.connections))throw Error('Invalid connections');
        for(const name of Object.keys(p.connections).sort()){
            if(!/^[a-z][a-z0-9_-]{0,63}$/.test(name))throw Error('Invalid model connection name');
            connections[name]=modelConnection(p.connections[name]);
        }
    }
    const roles:Record<string,Binding[]>={};
    for(const key of [...groups,...overrides]){
        if(overrides.includes(key)&&p.roles[key]===undefined)continue;
        const bindings=p.roles[key];
        if(!Array.isArray(bindings)||!bindings.length||bindings.length>2)throw Error('Invalid role bindings for '+key);
        roles[key]=bindings.map(b=>{keys(b,['backend','model','connection']);
            if(b.connection!==undefined&&(typeof b.connection!=='string'||!Object.hasOwn(connections,b.connection)))throw Error('Unknown model connection');
            return {backend:backendId(b.backend),...b.connection?{connection:b.connection}:{},...b.model===undefined?{}:{model:modelId(b.model)}};});
        if(new Set(roles[key].map(b=>JSON.stringify(b))).size!==bindings.length)throw Error('Duplicate binding in '+key);
    }
    const allow:Policy['allow']={};
    for(const provider of ['codex','claude','opencode','codebuddy'] as const){
        const list=p.allow[provider];if(list===undefined)continue;
        if(!Array.isArray(list)||list.some(s=>!scopes.includes(s)))throw Error('Invalid provider data scope');
        allow[provider]=scopes.filter(s=>list.includes(s));
    }
    return {version:1,...p.connections===undefined?{}:{connections},...p.maxCostUsd===undefined?{}:{maxCostUsd:p.maxCostUsd},independentReview:p.independentReview,independentRepairReview:p.independentRepairReview,maxCalls:budget(p.maxCalls,1),maxSwitches:budget(p.maxSwitches,0),roles,allow};
}
export function roleGroup(kind:string):Group{
    if(kind==='reviewer'||kind==='supervisor')return kind;
    if(kind==='controller'||kind==='controller-format')return 'controller';
    if(kind==='executor')return 'executor';
    if(kind==='verifier'||kind==='semantic'||kind==='semantic-references')return 'verifier';
    if(['coverage','scope-audit','candidate-readiness','checker-review'].includes(kind))return 'reviewer';
    if(overrides.includes(kind))return 'supervisor';
    throw Error('Unmapped role '+kind);
}
export function newRouter(policy:Policy){
    return {policy,digest:createHash('sha256').update(JSON.stringify(policy)).digest('hex'),positions:{} as Record<string,number>,calls:0,switches:0,
        writers:[] as BackendId[],writerProviders:[] as string[],rejections:[] as {candidateId:string;callId:string}[]};
}
type Router=ReturnType<typeof newRouter>;
export function routeBinding(r:Router,kind:string,options:{environment?:boolean;repairWriter?:BackendId;repairProvider?:string;position?:number}={}){
    const role=roleGroup(kind),key=r.policy.roles[kind]?kind:role,bindings=r.policy.roles[key];
    const required:Scope[]=role==='supervisor'?['source','task-evidence','runtime-diagnostics']:['source','task-evidence'];
    if(options.environment)required.push('task-environment');
    const excluded=r.policy.independentReview&&['verifier','reviewer'].includes(role)?r.writers:[];
    for(let i=options.position??r.positions[key]??0;i<bindings.length;i++){
        const b=bindings[i];
        const connection=b.connection?r.policy.connections![b.connection]:undefined;
        const provider=connection?.provider??defaultProvider(b.backend);
        if(r.policy.independentReview&&['reviewer','verifier'].includes(role)&&r.writerProviders?.includes(provider))continue;
        if(kind==='supervisor-review'&&r.policy.independentRepairReview&&options.repairProvider===provider)continue;
        if(r.policy.maxCostUsd!==undefined&&b.backend!=='claude')continue;
        if(required.every(s=>r.policy.allow[b.backend]?.includes(s))&&!excluded.includes(b.backend)&&
           !(kind==='supervisor-review'&&r.policy.independentRepairReview&&options.repairWriter===b.backend))
            return {key,role,kind,index:i,...b,provider,maxBudgetUsd:r.policy.maxCostUsd===undefined?undefined:r.policy.maxCostUsd/r.policy.maxCalls};
    }
    throw Error('ROLE_ROUTE_BLOCKED: no authorized independent binding for '+kind);
}
function defaultProvider(backend:BackendId){return (backend==='opencode'||backend==='codebuddy')?'deepseek':backend==='codex'?'openai':'anthropic';}
export function recordWriter(r:Router,receipt:{backend:BackendId;provider?:string}){
    if(!r.writers.includes(receipt.backend))r.writers.push(receipt.backend);
    r.writerProviders??=[];
    const provider=receipt.provider??defaultProvider(receipt.backend);
    if(!r.writerProviders.includes(provider))r.writerProviders.push(provider);
}
export type Route=ReturnType<typeof routeBinding>;
export function switchRoute(r:Router,next:Route,stopped:boolean){
    if(!stopped)throw Error('STOP_UNCONFIRMED before role switch');
    if(r.switches>=r.policy.maxSwitches)throw Error('ROLE_ROUTE_BLOCKED: switch budget exhausted');
    r.switches++;r.positions[next.key]=next.index;
}
type RouteIdentity = {
    id:string; revision:number; candidateId:string; verificationId:string;
    acceptanceContract?:{digest:string}; verification?:{planDigest:string}|null;
};
export type RouteReceipt=ReturnType<typeof beginRoute>;
export function beginRoute(r:Router,route:Route,state:RouteIdentity){
    if(r.calls>=r.policy.maxCalls)throw Error('ROLE_ROUTE_BLOCKED: call budget exhausted');
    r.calls++;

    return {id:randomUUID(),runId:state.id,revision:state.revision,policyDigest:r.digest,role:route.role,callKind:route.kind,
        backend:route.backend,provider:route.provider,connection:route.connection,model:route.model??null,bindingIndex:route.index,modelBudgetUsd:route.maxBudgetUsd,
        candidateId:state.candidateId,contractDigest:state.acceptanceContract?.digest,
        verificationId:state.verificationId,planDigest:state.verification?.planDigest,startedAt:Date.now()};
}
export function candidateReview(kind:string){return ['candidate-readiness','coverage','semantic'].includes(kind);}
export function rememberRejection(r:Router,candidateId:string,callId:string){
    if(!r.rejections.some(entry=>entry.callId===callId))r.rejections.push({candidateId,callId});
}
export function serviceFault(category:unknown){return category==='NETWORK'||category==='QUOTA';}
// A stopped process can already have performed writes outside the source manifest.
export function writerDidNotAct(result:any){
    return result.stopConfirmed===true&&((result.backend==='claude'||result.backend==='opencode'||result.backend==='codebuddy')
        ?result.tools?.healthy===true&&result.tools?.confirmed===true&&result.tools?.toolCalls===0
        :result.noNativeAction===true);
}
type ReviewState = Pick<ActionState,'routing'|'id'|'calls'|'candidateId'|'verificationId'|
    'acceptanceContract'|'verification'|'lastCoverageReview'|'unsettledReviews'>;

export function deliveryRoute(state:ReviewState){
    const r=state.routing;if(!r)return;
    if(newRouter(parseRolePolicy(r.policy)).digest!==r.digest)throw Error('Role policy digest mismatch');
    const record=state.lastCoverageReview;
    const call=state.calls.find(c=>c.route?.id===record?.callId);
    const receipt=call?.route;
    const backend=receipt?.backend;
    if(!record?.callId||!call||!receipt||!backend||call.status!=='GENERATED'||!call.stopConfirmed||receipt.policyDigest!==r.digest||
        receipt.callKind!=='coverage'||receipt.runId!==state.id||receipt.candidateId!==state.candidateId||
        receipt.contractDigest!==state.acceptanceContract?.digest||receipt.verificationId!==state.verificationId||
        receipt.planDigest!==state.verification?.planDigest||record?.accepted!==true||
        !r.policy.roles.reviewer.some(b=>b.backend===backend&&b.connection===receipt.connection&&(b.model??null)===receipt.model&&
            (b.connection?r.policy.connections?.[b.connection]?.provider:defaultProvider(b.backend))===(receipt.provider??defaultProvider(backend)))||
        (r.policy.independentReview&&(r.writers.includes(backend)||r.writerProviders?.includes(receipt.provider??defaultProvider(backend))))||
        state.unsettledReviews?.some(row=>row.candidateId===state.candidateId)||
        r.rejections.some(row=>row.candidateId===state.candidateId))throw Error('ROLE_REVIEW_BLOCKED: missing independent acceptance or unresolved candidate rejection');
    return receipt;
}

// Exclusive slots share one run budget across the worker, its supervisor and restarts.
// An interrupted reservation consumes its slot.
export async function recordRouteEvent(root:string,r:Router,kind:'call'|'switch',event:unknown){
    const dir=path.join(root,'role-routing',kind);
    await fs.mkdir(dir,{recursive:true});
    const max=kind==='call'?r.policy.maxCalls:r.policy.maxSwitches;
    const entries=(await fs.readdir(dir)).filter(file=>/^\d+\.json$/.test(file));
    if(kind==='switch'){
        const key=(event as {id?:string}).id;
        if(key)for(const file of entries){
            const existing=JSON.parse(await fs.readFile(path.join(dir,file),'utf8'));
            if(existing.id===key)return;
        }
    }
    const temporary=path.join(dir,'.reservation-'+randomUUID());
    const handle=await fs.open(temporary,'wx',0o600);
    try{await handle.writeFile(JSON.stringify(event));await handle.sync();}finally{await handle.close();}
    try{
        for(let slot=entries.length+1;slot<=max;slot++){
            try{await fs.link(temporary,path.join(dir,String(slot)+'.json'));}
            catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')continue;throw e;}
            const directory=await fs.open(dir,'r');
            try{await directory.sync();}finally{await directory.close();}
            return;
        }
        throw Error('ROLE_ROUTE_BLOCKED: shared '+kind+' budget exhausted');
    }finally{await fs.unlink(temporary);}
}

export async function verifyReviewReceipt(state:ReviewState & {root:string},review:unknown){
    const route=deliveryRoute(state);
    if(!route)return;
    const index=state.calls.findIndex(c=>c.route?.id===route.id);
    const call=state.calls[index];
    const directory=path.join(state.root,'calls',(index+1)+'-coverage');
    if(call.dir!==directory)throw Error('Invalid coverage receipt path');
    const onDisk=JSON.parse(await fs.readFile(path.join(directory,'route.json'),'utf8'));
    if(typeof call.outputMessage!=='string')throw Error('Missing recorded coverage output');
    const claimed=resolveCoverageQuotes(JSON.parse(call.outputMessage),state.acceptanceContract);
    if(JSON.stringify(onDisk)!==JSON.stringify(route)||JSON.stringify(review)!==JSON.stringify(claimed))
        throw Error('Coverage verdict differs from recorded role output');
    return route;
}


// The supervisor and worker own separate router states but share a durable switch ledger.
export async function syncSupervisorPosition(root:string,router:Router,key:string){
    const dir=path.join(root,'role-routing','switch');
    const slots=await fs.readdir(dir).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
    for(const file of slots.filter(name=>/^\d+\.json$/.test(name)).sort((a,b)=>parseInt(b)-parseInt(a))){
        const event=JSON.parse(await fs.readFile(path.join(dir,file),'utf8'));
        if(event.to?.key===key){router.positions[key]=event.to.index;return;}
    }
}
