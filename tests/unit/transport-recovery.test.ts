import test from 'node:test';
import assert from 'node:assert/strict';
import {watchTransportRecovery} from '../../src/backends/transport-recovery.js';

const event=(type:string,fields:object={})=>Buffer.from(JSON.stringify({type,...fields})+'\n');
const reconnect=(attempt:number,reason='TLS handshake EOF')=>event('error',{message:'Reconnecting... '+attempt+'/5 ('+reason+')'});

test('only exhausted transport retries start a bounded grace window',t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const failures:string[]=[];
    const watch=watchTransportRecovery(code=>failures.push(code),100);
    t.after(()=>watch.close());
    watch.write(reconnect(4));
    watch.write(reconnect(5,'HTTP 429 quota exceeded'));
    t.mock.timers.tick(100);
    assert.deepEqual(failures,[]);
    const last=reconnect(5);
    watch.write(last.subarray(0,17));
    watch.write(last.subarray(17));
    t.mock.timers.tick(60);
    watch.write(reconnect(5));
    watch.write(event('item.completed',{item:{type:'command_execution'}}));
    t.mock.timers.tick(39);
    assert.deepEqual(failures,[]);
    t.mock.timers.tick(1);
    assert.deepEqual(failures,['RECONNECT_EXHAUSTED']);
});

test('real model output clears the reconnect grace while a terminal network failure is immediate',t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const failures:string[]=[];
    const watch=watchTransportRecovery(code=>failures.push(code),100);
    t.after(()=>watch.close());
    watch.write(reconnect(5));
    watch.write(event('item.completed',{item:{type:'agent_message',text:'恢复'}}));
    t.mock.timers.tick(100);
    assert.deepEqual(failures,[]);
    watch.write(event('turn.completed'));
    watch.write(reconnect(5));
    t.mock.timers.tick(100);
    assert.deepEqual(failures,[]);
    watch.write(event('turn.started'));
    watch.write(event('turn.failed',{error:{message:'TLS handshake EOF'}}));
    assert.deepEqual(failures,['TRANSPORT_FAILED']);
});
