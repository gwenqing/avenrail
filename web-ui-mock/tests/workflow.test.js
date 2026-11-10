import test from 'node:test';
import assert from 'node:assert/strict';
import {releaseQueue,recoverTask,canApply} from '../src/workflow.js';
const t=(id,status)=>({id,status,events:['原始记录'],budget:'20',stage:2,baseline:'base'});
test('queue starts only one task, oldest first, and preserves other work',()=>{
 const tasks=[t('new','queued'),t('old','queued'),t('done','success')];
 const next=releaseQueue(tasks);
 assert.equal(next.find(x=>x.id==='old').status,'running');
 assert.equal(next.find(x=>x.id==='new').status,'queued');
 assert.equal(next.filter(x=>x.status==='running').length,1);
 assert.equal(tasks[1].status,'queued');
 assert.deepEqual(next[2],tasks[2]);
});
test('an active task prevents queue release',()=>{
 const tasks=[t('wait','queued'),t('active','running')];
 assert.equal(releaseQueue(tasks),tasks);
});
test('recovery retains identity, checkpoint stage and history, adds budget',()=>{
 const old={...t('same','attention'),reason:'timeout',issue:'budget'};
 const next=recoverTask(old,{hasActive:true,additionalMinutes:30,event:'继续'});
 assert.equal(next.id,'same');assert.equal(next.stage,2);assert.equal(next.budget,'50');
 assert.equal(next.status,'queued');assert.deepEqual(next.events,['原始记录','继续']);
 assert.equal(next.reason,undefined);assert.equal(old.reason,'timeout');
});
test('unlimited recovery cannot become NaN',()=>{
 const next=recoverTask({...t('unlimited','stopped'),budget:'unlimited'},{hasActive:false,additionalMinutes:20,event:'继续'});
 assert.equal(next.budget,'unlimited');assert.equal(next.status,'running');
});
test('adoption requires success and a matching baseline, cannot repeat',()=>{
 const done=t('done','success');
 assert.equal(canApply(done,'base',false),true);
 assert.equal(canApply(done,'changed',false),false);
 assert.equal(canApply(done,'base',true),false);
 assert.equal(canApply({...done,applied:true},'base',false),false);
 assert.equal(canApply({...done,status:'running'},'base',false),false);
});
