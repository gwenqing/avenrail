// UI-only transitions for the mock. These never control the real runner.
export function releaseQueue(tasks){
 if(tasks.some(t=>t.status==='running'))return tasks;
 // The list is newest-first; the oldest queued item starts first.
 const next=tasks.findLast(t=>t.status==='queued');
 return next?tasks.map(t=>t.id===next.id?{...t,status:'running',events:[...t.events,'已从队列开始执行']}:t):tasks;
}
export function recoverTask(task,{hasActive,additionalMinutes=0,event}){
 return {...task,status:hasActive?'queued':'running',issue:undefined,reason:undefined,
 budget:task.budget==='unlimited'?'unlimited':String(Number(task.budget||0)+Number(additionalMinutes)),
 updated:'刚刚',events:[...task.events,event]};
}
export function canApply(task,currentBaseline,conflict){
 return task.status==='success'&&!task.applied&&!conflict&&(!currentBaseline||currentBaseline===task.baseline);
}
