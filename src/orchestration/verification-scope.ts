import type {RunDecision} from '../state/run-state.js';
import {registeredRequirementSubset} from '../acceptance/requirement-selection.js';

/** A nonempty selection is a diagnostic subtask of the original acceptance contract. */
export function registeredVerificationIds(state:any):string[]{
    return (state.acceptanceContract?.requirements??[]).map((requirement:{id:string})=>requirement.id);
}

export function checkedVerificationScope(value:unknown,registered:readonly string[]):string[]|undefined{
    const subset='Scoped verification needs a unique proper subset of the registered requirement IDs; use an empty scope for full verification';
    return registeredRequirementSubset(value,registered,{
        array:'verificationRequirementIds must be an array of registered requirement IDs',ids:subset,subset
    });
}

export function bindVerificationScope(decision:any,registered:readonly string[],directive?:readonly string[]):RunDecision{
    const selected=checkedVerificationScope(decision.verificationRequirementIds,registered);
    if(decision.kind!=='verify'){
        if(selected)throw Error('Only verify may select verificationRequirementIds');
        return decision;
    }
    const directed=checkedVerificationScope(directive,registered);
    if(directed&&selected&&(directed.length!==selected.length||!selected.every(id=>directed.includes(id))))
        throw Error('The live Supervisor directed verification of '+JSON.stringify(directed));
    const scope=directed??selected;
    if(!scope)return decision;
    if(decision.taskView?.requirements?.some((r:any)=>!registered.includes(r.id)))
        throw Error('Register new requirements before requesting a scoped verification');
    if(selected&&((decision.onSuccess??'return')!=='return'||decision.reuseVerificationId))
        throw Error('Scoped verification must return to the Controller and use a fresh plan');
    // A live hold also binds a legacy Controller response that omitted the new field.
    return {...decision,verificationRequirementIds:scope,onSuccess:'return',reuseVerificationId:''};
}
