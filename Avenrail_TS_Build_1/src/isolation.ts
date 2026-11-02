import {scopedFilesystem} from './permissions.js';
import {codexPath} from './executors/codex.js';
export type IsolationInput = {
  cwd:string;work:string;argv:string[];network?:'none'|'loopback';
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
    const filesystem=scopedFilesystem({
      readRoots:input.writeRoots ? [input.cwd,input.work,...input.readRoots??[]] : input.readRoots??[],
      writeRoots:input.writeRoots??[input.cwd,input.work],denyRoots:input.denyRoots,
      executables:[process.execPath,codexPath],
    });
    const profile=['-P','avenrail-command','-c','permissions.avenrail-command.filesystem='+filesystem,
      ...(input.network==='loopback' ? ['--enable','network_proxy','-c','permissions.avenrail-command.network.enabled=true','-c','permissions.avenrail-command.network.allow_local_binding=true','-c','permissions.avenrail-command.network.domains={"localhost"="allow","127.0.0.1"="allow","::1"="allow"}'] : ['-c','permissions.avenrail-command.network.enabled=false'])];
    return {executable:codexPath,argv:['sandbox',...profile,'--include-managed-config','--cd',input.cwd,'--',...input.argv]};
  },
};
