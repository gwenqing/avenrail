export type RoleSeconds={controller:number;executor:number;verifier:number};
export const defaultRoleSeconds:Readonly<RoleSeconds>=Object.freeze({controller:300,executor:600,verifier:300});
// Existing checkpoints retain their historical defaults unless explicitly overridden.
export const legacyRoleSeconds:Readonly<RoleSeconds>=Object.freeze({controller:90,executor:600,verifier:180});
const names=['controller','executor','verifier'] as const;
export function resolveRoleSeconds(saved:Partial<RoleSeconds>|undefined,overrides:Partial<RoleSeconds>|undefined):RoleSeconds {
 if(overrides&&Object.keys(overrides).some(key=>!names.includes(key as typeof names[number])))throw Error('Unknown role time limit');
 const result={...defaultRoleSeconds,...saved,...overrides};
 for(const name of names)if(!Number.isFinite(result[name])||result[name]<=0)throw Error('Invalid --'+name+'-seconds: expected a positive finite number');
 return result;
}
export function parseRoleSeconds(args:string[]):Partial<RoleSeconds>|undefined {
 const result:Partial<RoleSeconds>={};
 for(const name of names){
  const flag='--'+name+'-seconds',indices=args.flatMap((arg,index)=>arg===flag?[index]:[]);
  if(indices.length>1)throw Error('Duplicate '+flag);
  if(!indices.length)continue;
  const value=args[indices[0]+1];
  if(!value||value.startsWith('--'))throw Error('Missing value for '+flag);
  result[name]=Number(value);
 }
 if(!Object.keys(result).length)return undefined;
 resolveRoleSeconds(undefined,result);return result;
}
export function roleLimitSeconds(role:string,limits:RoleSeconds):number {
 return role.startsWith('controller')?limits.controller:role==='executor'?limits.executor:limits.verifier;
}
export function applyRoleSeconds(state:any,next:RoleSeconds,resuming:boolean){
 const previous={...legacyRoleSeconds,...state.limits?.roleSeconds};
 state.limits??={decisions:24,work:12};
 if(resuming&&names.some(name=>previous[name]!==next[name])){
  state.limitChanges??=[];
  state.limitChanges.push({at:Date.now(),revision:state.revision,kind:'role-seconds',previous:{...previous},next:{...next},reason:'Explicit role-time override on resume; original total deadline and history preserved'});
 }
 state.limits.roleSeconds={...next};
}
export function nativeFailureDetails(value:unknown) {
 if(!value||typeof value!=='object')return;
 return {
  category:'category' in value && typeof value.category==='string'?value.category:undefined,
  code:'code' in value && typeof value.code==='string'?value.code:undefined,
  schemaPath:'schemaPath' in value && typeof value.schemaPath==='string'?value.schemaPath:undefined,
  necessaryCondition:'necessaryCondition' in value && typeof value.necessaryCondition==='string'?value.necessaryCondition:undefined,
 };
}
export function describeRoleFailure(input:{role:string;status:string;limitSeconds:number|null;callDeadline:number;totalDeadline:number;nativeFailure?:unknown;nativeError?:unknown;rawRef:string}) {
 const {role,status,limitSeconds,callDeadline,totalDeadline,rawRef}=input;
 const name=role.startsWith('controller')?'controller':role==='executor'?'executor':'verifier';
 const details=nativeFailureDetails(input.nativeFailure);
 const category=status==='DEADLINE'?(callDeadline<totalDeadline?'ROLE_TIMEOUT':'TASK_DEADLINE'):status==='CANCELLED'?'CANCELLED':details?.category??status;
 const necessaryCondition=category==='ROLE_TIMEOUT'
  ?'The '+role+' call exceeded its '+limitSeconds+'s allowance. Increase --'+name+'-seconds or resolve native service latency; --max-seconds changes only the total task budget.'
  :category==='TASK_DEADLINE'?'Original total task deadline reached; resume does not extend it.'
  :details?.necessaryCondition??String(input.nativeError??'Native call did not complete; inspect the preserved evidence.');
 return {role,status,category,limitSeconds,callDeadline:Number.isFinite(callDeadline)?callDeadline:null,totalDeadline:Number.isFinite(totalDeadline)?totalDeadline:null,necessaryCondition,rawRef,nativeFailure:input.nativeFailure??null};
}
