import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {resolveHostExecutable} from '../../src/runtime/executables.js';
test('host tool resolution uses absolute executable PATH entries and explicit absolute overrides',async t=>{
 const root=await fs.mkdtemp(path.join(tmpdir(),'avenrail-host-tools-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const tool=path.join(root,'tool');await fs.writeFile(tool,'#!/bin/sh\nexit 0\n',{mode:0o700});
 assert.equal(resolveHostExecutable('tool',undefined,'.'+path.delimiter+root),tool);
 assert.equal(resolveHostExecutable('tool',tool,''),tool);
 assert.throws(()=>resolveHostExecutable('tool','./tool'),/absolute/);
 assert.notEqual(resolveHostExecutable('tool',undefined,'.'),path.resolve('tool'));
});
