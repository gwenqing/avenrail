import assert from 'node:assert/strict';
import test from 'node:test';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {newRouter,parseRolePolicy,beginRoute,routeBinding,deliveryRoute,switchRoute,recordRouteEvent,serviceFault} from '../../src/agents/role-router.js';
const policy={version:1,independentReview:true,independentRepairReview:true,maxCalls:12,maxSwitches:2,
    allow:{codex:['source','task-evidence','runtime-diagnostics'],claude:['source','task-evidence','runtime-diagnostics']},
    roles:Object.fromEntries(['controller','executor','verifier','reviewer','supervisor','supervisor-review'].map(role=>
        [role,(['verifier','reviewer','supervisor-review'].includes(role)?['claude','codex']:['codex','claude']).map(backend=>({backend}))]))};
test('route policies reject aliases, unsupported permissions and unmetered providers for a dollar limit',()=>{
    assert.throws(()=>parseRolePolicy({...policy,roles:{...policy.roles,reviewer:[{backend:'alias'}]}}));
    assert.throws(()=>parseRolePolicy({...policy,roles:{...policy.roles,executor:[{backend:'codex',allowEverything:true}]}}));
    const router=newRouter(parseRolePolicy({...policy,maxCostUsd:8}));
    assert.equal(routeBinding(router,'executor').backend,'claude');
    assert.equal(routeBinding(router,'executor').maxBudgetUsd,8/policy.maxCalls);
    assert.throws(()=>routeBinding(router,'executor',{environment:true}),/no authorized/);
    assert.throws(()=>routeBinding(router,'supervisor-review',{repairWriter:'claude'}),/no authorized/);
    assert.equal(routeBinding(newRouter(parseRolePolicy(policy)),'supervisor-review',{repairWriter:'claude'}).backend,'codex');
});
test('acceptance requires a current independent review receipt and retains prior candidate vetoes',()=>{
    const routing=newRouter(parseRolePolicy(policy));routing.writers.push('codex');
    const state:any={id:'run',revision:5,verificationId:'1-2',verification:{planDigest:'plan'},candidateId:'candidate',acceptanceContract:{digest:'contract'},routing};
    const route=beginRoute(routing,routeBinding(routing,'coverage'),state);
    state.calls=[{route,status:'GENERATED',stopConfirmed:true}];
    state.lastCoverageReview={accepted:true,callId:route.id};
    assert.equal(deliveryRoute(state)?.backend,'claude');
    routing.rejections.push({candidateId:'candidate',callId:'prior'});
    assert.throws(()=>deliveryRoute(state),/ROLE_REVIEW_BLOCKED/);
    routing.rejections.length=0;
    state.verification.planDigest='changed';assert.throws(()=>deliveryRoute(state));
    state.verification.planDigest='plan';routing.writers.push('claude');assert.throws(()=>deliveryRoute(state));
});
test('crash between switch reservation and state commit reuses its slot and budgets span worker contexts',async()=>{
    const dir=await fs.mkdtemp(path.join(tmpdir(),'avenrail-route-budget-'));
    const router=newRouter(parseRolePolicy({...policy,maxCalls:1,maxSwitches:1}));
    try{
        const next=routeBinding(router,'controller',{position:1});
        assert.throws(()=>switchRoute(router,next,false),/STOP_UNCONFIRMED/);
        await recordRouteEvent(dir,router,'switch',{id:'checkpoint'});
        const recovered=newRouter(router.policy);
        await recordRouteEvent(dir,recovered,'switch',{id:'checkpoint'});
        switchRoute(recovered,next,true);
        assert.equal(routeBinding(recovered,'controller').backend,'claude');
        await assert.rejects(recordRouteEvent(dir,recovered,'switch',{id:'different'}),/budget exhausted/);
        const results=await Promise.allSettled([router,recovered].map(r=>recordRouteEvent(dir,r,'call',{})));
        assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
        assert.equal(serviceFault('AUTH'),false);
        assert.equal(serviceFault('PROTOCOL'),false);
        assert.equal(serviceFault('QUOTA'),true);
    }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('legacy coverage receipt can omit provider metadata but still needs its call and plan bindings',()=>{
    const routing=newRouter(parseRolePolicy(policy));
    const binding={id:'legacy-run',revision:3,candidateId:'candidate',verificationId:'1-2',
        acceptanceContract:{digest:'contract'},verification:{planDigest:'plan'}};
    const route=beginRoute(routing,routeBinding(routing,'coverage'),binding);
    const {provider:_,...legacy}=route;
    const state=JSON.parse(JSON.stringify({...binding,routing,lastCoverageReview:{accepted:true,callId:route.id},
        calls:[{route:legacy,status:'GENERATED',stopConfirmed:true}]}));

    assert.equal(deliveryRoute(state),state.calls[0].route);
    assert.equal(Object.hasOwn(state.calls[0].route,'provider'),false);
    delete state.calls[0].route.planDigest;
    assert.throws(()=>deliveryRoute(state),/ROLE_REVIEW_BLOCKED/);
    state.calls[0].route.planDigest='plan';
    delete state.calls[0].route.id;
    delete state.lastCoverageReview.callId;
    assert.throws(()=>deliveryRoute(state),/ROLE_REVIEW_BLOCKED/);
});
