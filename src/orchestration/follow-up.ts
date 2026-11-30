import type {RunDecision} from '../state/run-state.js';
/** Optional, bounded continuations explicitly chosen by the Controller.
 * They save scheduling round trips; none of them can certify acceptance.
 */
export type FollowUp = 'return' | 'verify' | 'verify-and-finalize' | 'finalize';
export const followUpSchema = {type:'string',enum:['return','verify','verify-and-finalize','finalize']};
export type FollowUpTicket = {
  expectedRevision:number; controllerRevision:number; contractDigest:string;
  candidateId:string; verificationId:string; kind:'verify'|'finalize';
  onSuccess:'return'|'finalize'; reuseVerificationId:string;
};
type State = {
  revision:number; status:string; stopConfirmed:boolean; deadline:number|null;
  candidateId:string; verificationId:string; acceptanceContract?:{digest:string};
  verification?:{status:string;candidateId:string;verificationId:string;contractDigest:string}|null;
};
export function validateFollowUpDecision(d:any):void {
  const next = d.onSuccess ?? 'return';
  const allowed = d.kind === 'delegate' ? ['return','verify','verify-and-finalize'] :
    d.kind === 'verify' ? ['return','finalize'] : ['return'];
  if (!allowed.includes(next)) throw Error('Invalid conditional follow-up for '+d.kind);
  if (d.reuseVerificationId !== undefined && typeof d.reuseVerificationId !== 'string') {
    throw Error('Invalid reusable verification ID');
  }
  if (d.reuseVerificationId && !(d.kind === 'verify' || d.kind === 'delegate' && next !== 'return')) {
    throw Error('Plan reuse is only meaningful for an authorized verification');
  }
}
/** Call after the action has been recorded and revision incremented. */
export function scheduleFollowUp(state:State, d:any, result:any, controllerRevision:number):FollowUpTicket|null {
  validateFollowUpDecision(d);
  if (state.status !== 'RUNNING' || !state.stopConfirmed || Date.now() >= (state.deadline ?? Infinity) ||
      !state.acceptanceContract || !state.candidateId || result?.error || result?.rejected ||
      ['ERROR','FAIL','INCONCLUSIVE'].includes(result?.status)) return null;
  const next = d.onSuccess ?? 'return';
  if (d.kind === 'delegate' && ['verify','verify-and-finalize'].includes(next) && result?.candidateId === state.candidateId) {
    return {expectedRevision:state.revision,controllerRevision,contractDigest:state.acceptanceContract.digest,
      candidateId:state.candidateId,verificationId:'',kind:'verify',
      onSuccess:next === 'verify-and-finalize' ? 'finalize' : 'return',reuseVerificationId:d.reuseVerificationId ?? ''};
  }
  const v = state.verification;
  if (d.kind === 'verify' && next === 'finalize' && result?.status === 'PASS' && v?.status === 'PASS' &&
      v.candidateId === state.candidateId && v.verificationId === state.verificationId &&
      v.contractDigest === state.acceptanceContract.digest && result.verificationId === v.verificationId) {
    return {expectedRevision:state.revision,controllerRevision,contractDigest:state.acceptanceContract.digest,
      candidateId:state.candidateId,verificationId:state.verificationId,kind:'finalize',onSuccess:'return',reuseVerificationId:''};
  }
  return null;
}
export function consumeFollowUp(ticket:FollowUpTicket, state:State, actualCandidateId:string, aborted:boolean):RunDecision {
  if (aborted || Date.now() >= (state.deadline ?? Infinity) || state.status !== 'RUNNING' || !state.stopConfirmed ||
      ticket.expectedRevision !== state.revision || ticket.contractDigest !== state.acceptanceContract?.digest ||
      ticket.candidateId !== state.candidateId || ticket.candidateId !== actualCandidateId) {
    throw Error('Conditional follow-up invalidated; return to Controller');
  }
  if (ticket.kind !== 'verify' && ticket.kind !== 'finalize') throw Error('Invalid continuation action');
  if (ticket.kind === 'finalize' && (ticket.verificationId !== state.verificationId ||
      state.verification?.status !== 'PASS' || state.verification.candidateId !== ticket.candidateId ||
      state.verification.contractDigest !== ticket.contractDigest ||
      state.verification.verificationId !== ticket.verificationId)) throw Error('Conditional finalization lost its verification');
  return {basedOnRevision:state.revision,kind:ticket.kind,request:ticket.kind === 'verify' ?
    'Run independent acceptance for every registered requirement; return failures to the Controller.' :
    'Perform full independent coverage review and final delivery checks; never waive missing evidence.',
    reason:'Execute an explicitly Controller-authorized conditional follow-up',
    evidenceRefs:[],expectedObservation:'Bound evidence or a specific rejection',session:'fresh',taskView:null,
    candidateId:ticket.candidateId,verificationId:ticket.verificationId,onSuccess:ticket.onSuccess,
    reuseVerificationId:ticket.reuseVerificationId,origin:'controller-authorized-follow-up',
    authorization:{controllerRevision:ticket.controllerRevision,contractDigest:ticket.contractDigest}};
}
