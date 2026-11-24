import {isDeepStrictEqual} from 'node:util';
import type {Requirement} from '../acceptance/acceptance.js';

export const repositoryPatchArgument='{avenrail:repository-patch}';
const patchCommand=['git','apply','--reverse','--check','--allow-empty','-p2',repositoryPatchArgument];

export function repositoryPatchCheck(requirement:Requirement) {
 return {id:'cli-patch-'+requirement.id,method:'command',required:true,requirementIds:[requirement.id],
  evidenceKind:requirement.evidenceKind,sourceQuote:requirement.sourceQuote,sourceRefs:['change.patch'],
  assertion:{subject:'CLI delivery patch',exercise:'Check reverse application of the generated baseline patch on the candidate',
   expected:'Git accepts the patch against the exact candidate tree'},argv:[...patchCommand],timeoutMs:30000,expectedExit:0,expectedStdout:''};
}

/** Only the fixed read-only Git check can consume the packaging argument. */
export function usesRepositoryPatch(check:any):boolean {
 if(!Array.isArray(check.argv)||!check.argv.includes(repositoryPatchArgument))return false;
 if(check.method!=='command'||!isDeepStrictEqual(check.argv,patchCommand)||check.expectedExit!==0)
  throw Error('Invalid CLI repository patch check');
 return true;
}

export function patchCheckArgv(file:string){return [...patchCommand.slice(0,-1),file];}

export function validateRepositoryPatchChecks(plan:any,ids:ReadonlySet<string>){
 for(const check of plan.checks){
  const bindings:string[]=check.requirementIds;
  const managed=usesRepositoryPatch(check);
  if(managed?(!check.required||!bindings.length||bindings.some(id=>!ids.has(id))):bindings.some(id=>ids.has(id)))
   throw Error('Formal patch obligations require the CLI-generated repository patch check; product obligations require their own checks');
 }
}
