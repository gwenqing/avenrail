import path from 'node:path';

/** Public task result. Full records are available by file reference. */
export function taskResultSummary(result:any,data:string){
  if(result.status==='SUCCESS'&&result.delivery){
    return {id:result.id,status:result.status,candidateId:result.candidateId,verificationId:result.verificationId,
      delivery:result.delivery,review:path.join(result.delivery,'review.html'),report:path.join(result.delivery,'report.json')};
  }
  const supervisor=result.supervision;
  const id=result.id??supervisor?.runId;
  const root=result.root??result.runRoot??(supervisor&&id?path.join(data,'runs',id):undefined);
  const last=result.history?.at(-1);
  const stoppedRequest=['ask','stop'].includes(last?.decision?.kind)&&typeof last.result==='string'?last.result:undefined;
  const reason=supervisor?.error||result.error||result.reason||(result.status==='CANCELLED'?'任务已取消。':stoppedRequest)||
    result.lastRoleFailure?.necessaryCondition||supervisor?.phase||result.status;
  const evidence={run:result.root?path.join(result.root,'run.json'):result.evidence?.run,
    supervision:supervisor&&root?path.join(root,'supervision.json'):result.evidence?.supervision,
    failure:result.evidence?.failure??supervisor?.roleReviewFailure?.ref??supervisor?.noProgress?.current??result.coverageEnvironmentBlock?.rawRef??result.configurationBlock?.rawRef??result.planningBlock?.rawRef??result.lastRoleFailure?.rawRef};
  return {id,status:result.status,phase:supervisor?.phase??result.phase,candidateId:result.candidateId||undefined,
    verificationId:result.verificationId||undefined,stopConfirmed:result.stopConfirmed,runRoot:root,
    error:String(reason).slice(0,512),evidence};
}
