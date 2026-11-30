import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {runInPlaceTeam} from '../../src/orchestration/in-place-team.js';

test('in-place team hands review back for repair and keeps one writer and deadline',async t=>{
    const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-team-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const roles:string[]=[],deadline=Date.now()+60000;
    const result=await runInPlaceTeam({work:root,prompt:'test',dir:root,deadline,signal:new AbortController().signal},root,async ()=>'candidate',async req=>{
        const role=JSON.parse(await fs.readFile(path.join(req.dir,'route.json'),'utf8')).role;
        roles.push(role);
        assert.equal(req.work,root);
        assert.equal(req.deadline,deadline);
        assert.equal(req.sandbox,role==='executor'?'workspace-write':'read-only');
        if(roles.length===7)assert.match(req.prompt,/REVISE/);
        const text=roles.length===6?'REVISE':roles.length===11?'HANDOFF':role+' findings';
        await fs.writeFile(path.join(req.dir,'stdout.jsonl'),JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}));
        return {work:req.work,status:'GENERATED',stopConfirmed:true};
    });
    const round=['controller','executor','verifier','reviewer','supervisor'];
    assert.deepEqual(roles,['supervisor',...round,...round]);
    assert.equal(result.status,'GENERATED');
});

test('a changed working tree during read-only work blocks handoff',async t=>{
    const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-team-drift-'));
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    let revision=0;
    const result=await runInPlaceTeam({work:root,prompt:'test',dir:root,deadline:Date.now()+60000,signal:new AbortController().signal},
        root,async ()=>String(revision++),async req=>({work:req.work,status:'GENERATED',stopConfirmed:true}));
    assert.equal(result.status,'BLOCKED');
    assert.match(result.error,/Working tree changed/);
});
