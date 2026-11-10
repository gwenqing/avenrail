import test from 'node:test';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';import {once} from 'node:events';import {monitorOwned,groupActive,signalOwnedGroup} from '../../src/runtime/process.js';
test('A03 real process ignoring TERM remains unconfirmed until bounded KILL and close',async()=>{const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});console.log('READY');setInterval(()=>{},1000);"],{detached:true,stdio:['ignore','pipe','ignore']});const owned=monitorOwned(child);try{await once(child.stdout!,'data');signalOwnedGroup(child.pid,'SIGTERM');await new Promise(r=>setTimeout(r,100));assert.equal(owned.evidence().confirmed,false);assert.equal(groupActive(child.pid),true);const stopped=await owned.stop();assert.equal(stopped.closed,true);assert.equal(stopped.confirmed,true);assert.equal(stopped.groupActive,false);assert.ok(stopped.cleanupMs>=2900);}finally{if(!owned.closed)await owned.stop();}});

test('stop also handles surviving descendants after the group leader closes',async()=>{
 const {spawn}=await import('node:child_process');
 const child=spawn(process.execPath,['-e',`const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});c.unref();`],{detached:true,stdio:'ignore'});
 const owned=monitorOwned(child);await owned.close;assert.equal(owned.evidence().confirmed,false);const result=await owned.stop();assert.equal(result.confirmed,true);
});
