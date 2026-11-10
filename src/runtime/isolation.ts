import {scopedFilesystem,prepareIsolationRoots} from './permissions.js';
import {codexPath} from '../backends/codex.js';
import path from 'node:path';
export type IsolationInput = {
  cwd:string;work:string;argv:string[];network?:'none'|'loopback'|'dependencies'|'task';
  readRoots?:string[];writeRoots?:string[];denyRoots?:string[];
};
export interface CommandIsolation {
  id:string;
  launch(input:IsolationInput):{executable:string;argv:string[]};
}
/** Current trusted implementation. Alternative agent protocols do not change the isolation implementation. */
export const codexIsolation:CommandIsolation = {
  id:'codex-native-v1',
  launch(input) {
    prepareIsolationRoots(input.writeRoots??[input.cwd,input.work]);
    // An implicit cwd read entry must not override an authorized ancestor write
    // root. Explicit caller read roots and deny roots still take precedence.
    const writableCwd=input.writeRoots?.some(root=>{
      const relative=path.relative(path.resolve(root),path.resolve(input.cwd));
      return relative==='' || relative!=='..' && !relative.startsWith('..'+path.sep) && !path.isAbsolute(relative);
    });
    const filesystem=scopedFilesystem({
      readRoots:input.writeRoots ? [...(writableCwd?[]:[input.cwd]),input.work,...input.readRoots??[]] : input.readRoots??[],
      writeRoots:input.writeRoots??[input.cwd,input.work],denyRoots:input.denyRoots,
      credentialRoots:input.writeRoots?[input.cwd]:[],
      executables:[process.execPath,codexPath],
    });
    const profile=['-P','avenrail-command','-c','permissions.avenrail-command.filesystem='+filesystem,
      ...(input.network==='loopback'||input.network==='dependencies'||input.network==='task' ? ['--enable','network_proxy','-c','permissions.avenrail-command.network.enabled=true','-c','permissions.avenrail-command.network.allow_local_binding=true','-c','permissions.avenrail-command.network.domains='+(input.network==='dependencies'?'{"registry.npmjs.org"="allow"}':input.network==='task'?'{"registry.npmjs.org"="allow","localhost"="allow","127.0.0.1"="allow","::1"="allow"}':'{"localhost"="allow","127.0.0.1"="allow","::1"="allow"}')] : ['-c','permissions.avenrail-command.network.enabled=false'])];
    return {executable:codexPath,argv:['sandbox',...profile,'--include-managed-config','--cd',input.cwd,'--',...input.argv]};
  },
};
