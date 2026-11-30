import {requirementSchema,bindDecisionSchema} from '../acceptance/acceptance.js';
import {candidateObservationSpecSchema} from '../verification/candidate-observation.js';
import {followUpSchema} from './follow-up.js';
const string = { type: 'string' }, strings = { type: 'array', items: string };
export const decisionSchema: any = { type: 'object', additionalProperties: false, required: ['basedOnRevision', 'reason', 'evidenceRefs', 'expectedObservation', 'kind', 'request', 'candidateId', 'verificationId', 'session', 'taskView'], properties: { taskView: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['requirements', 'preserve', 'unknowns', 'nextWork'], properties: { requirements: { type: 'array', minItems: 1, items: requirementSchema }, preserve: strings, unknowns: strings, nextWork: strings } }] }, basedOnRevision: { type: 'integer' }, reason: string, evidenceRefs: strings, expectedObservation: string, session: { type: 'string', enum: ['reuse', 'fresh'] }, kind: { type: 'string', enum: ['inspect', 'observe', 'delegate', 'verify', 'finalize', 'ask', 'stop'] }, request: string, candidateId: string, verificationId: string } };
decisionSchema.required.push('onSuccess','reuseVerificationId');
Object.assign(decisionSchema.properties,{onSuccess:followUpSchema,reuseVerificationId:{type:'string'}});

const actionKeys=['kind','request','candidateId','verificationId','onSuccess','reuseVerificationId'];
const commonKeys=['basedOnRevision','reason','evidenceRefs','expectedObservation','session','taskView'];
export function decisionOutputSchema(binding:{original:string;revision:number;candidateId:string;verificationId:string;canFinalize:boolean;coverageNextAction?:'finalize'|'verify';canInspect?:boolean;inspectPaths?:string[];bindingChoices?:string[];executorChoices?:string[];previousQuotes:string[];reusableIds:string[];registeredIds?:string[];directedIds?:string[]}) {
 const root=bindDecisionSchema(decisionSchema,binding.original,binding.previousQuotes);
 const properties=Object.fromEntries(actionKeys.map(key=>[key,root.properties[key]]));
 for(const key of actionKeys)delete root.properties[key];
 root.required=root.required.filter((key:string)=>!actionKeys.includes(key));
 if(binding.bindingChoices?.length){
  root.properties.nextBinding={type:'string',enum:['',...binding.bindingChoices]};
  root.required.push('nextBinding');
 }
 root.required.push('action');root.properties.basedOnRevision={type:'integer',enum:[binding.revision]};
 const variants:any[]=[];
 const add=(kind:string,onSuccess:string[],reuseIds:string[],scope?:string[])=>{
  const props=structuredClone(properties);
  props.kind={type:'string',enum:[kind]};props.onSuccess={type:'string',enum:onSuccess};
  props.reuseVerificationId={type:'string',enum:[...new Set(reuseIds)]};
  if(kind==='observe'){
   props.candidateId={type:'string',enum:[binding.candidateId]};
   props.verificationId={type:'string',enum:['']};
   props.verificationRequirementIds={type:'array',minItems:1,maxItems:binding.registeredIds!.length,items:{type:'string',enum:binding.registeredIds}};
   props.observation=candidateObservationSpecSchema;
  }else if(scope){
   props.diagnosticGap={type:'string',description:'Empty for a new diagnostic. For an already observed scope identify the missing assertion or conflicting observation and cite the passing report in evidenceRefs.'};
   props.verificationRequirementIds={type:'array',items:{type:'string',enum:scope},
    minItems:binding.directedIds?.length??1,maxItems:binding.directedIds?.length??(scope.length-1)};
  }
  if(kind==='inspect'&&binding.inspectPaths?.length)props.request={type:'string',enum:binding.inspectPaths};
  if(kind==='finalize'){
   props.candidateId={type:'string',enum:[binding.candidateId]};
   props.verificationId={type:'string',enum:[binding.verificationId]};
  }
  if(kind==='delegate'&&binding.executorChoices?.length){
   props.nextExecutor={type:'string',enum:['',...new Set(binding.executorChoices)]};
  }
  variants.push({type:'object',additionalProperties:false,required:Object.keys(props),properties:props});
 };
 if(binding.canInspect!==false)add('inspect',['return'],['']);
 if(binding.candidateId&&binding.registeredIds?.length&&!binding.directedIds?.length)add('observe',['return'],['']);
 for(const kind of ['ask','stop'])add(kind,['return'],['']);
 add('delegate',['return'],['']);
 add('delegate',['verify','verify-and-finalize'],['',...binding.reusableIds]);
 if(binding.candidateId&&binding.coverageNextAction!=='finalize'){
  if(!binding.directedIds?.length)add('verify',['return','finalize'],['',...binding.reusableIds]);
  const scope=binding.directedIds?.length?binding.directedIds:binding.registeredIds;
  if(scope?.length&&(binding.registeredIds?.length??0)>1)add('verify',['return'],[''],scope);
 }
 if(binding.candidateId&&binding.canFinalize&&binding.coverageNextAction!=='verify')add('finalize',['return'],['']);
 root.properties.action={anyOf:variants};
 return root;
}

/** Normalize wire format only; all runtime decision and acceptance gates still run. */
export function unwrapDecisionOutput(raw:string):string {
 let parsed:any;try{parsed=JSON.parse(raw);}catch{return raw;}
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||!parsed.action||typeof parsed.action!=='object'||Array.isArray(parsed.action))return raw;
 return JSON.stringify(Object.fromEntries([
  ...('nextBinding' in parsed?[['nextBinding',parsed.nextBinding]]:[]),
  ...commonKeys.map(key=>[key,parsed[key]]),
  ...('diagnosticGap' in parsed.action?[['diagnosticGap',parsed.action.diagnosticGap]]:[]),
  ...('observation' in parsed.action?[['observation',parsed.action.observation]]:[]),
  ...('verificationRequirementIds' in parsed.action?[['verificationRequirementIds',parsed.action.verificationRequirementIds]]:[]),
  ...('nextExecutor' in parsed.action?[['nextExecutor',parsed.action.nextExecutor]]:[]),
  ...actionKeys.map(key=>[key,parsed.action[key]]),
 ]));
}
