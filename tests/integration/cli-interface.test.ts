import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
const cli=(args:string[])=>spawnSync(process.execPath,['--import','tsx','src/cli/cli.ts',...args],{encoding:'utf8',timeout:10000});
test('CLI exposes machine-readable help and version, rejects removed management server',()=>{
 const help=cli(['--help']);assert.equal(help.status,0,help.stderr);assert.deepEqual(JSON.parse(help.stdout).commands,['version','doctor','run','resume','inspect','verify','preview']);
 const version=cli(['version']);assert.equal(version.status,0,version.stderr);assert.equal(typeof JSON.parse(version.stdout).version,'string');
 const web=cli(['web','--port','0']);assert.equal(web.status,4);assert.equal(web.stdout,'');assert.equal(JSON.parse(web.stderr).status,'ERROR');
});
