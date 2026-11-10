import {accessSync,constants} from 'node:fs';
import path from 'node:path';
/** Resolve trusted host tools before role execution replaces PATH/HOME. Never search task cwd. */
export function resolveHostExecutable(name:string,override?:string,searchPath=process.env.PATH??''):string {
  const windowsMount=(file:string)=>process.platform==='linux'&&/^\/mnt\/[a-z](?:\/|$)/i.test(file);
  if(override){if(windowsMount(override))throw Error('Use a Linux-installed tool inside WSL, not a Windows-mounted executable: '+name);if(!path.isAbsolute(override))throw Error('Executable override must be absolute: '+name);return override;}
  for(const directory of searchPath.split(path.delimiter)){
    if(!path.isAbsolute(directory)||windowsMount(directory))continue;
    const candidate=path.join(directory,name);
    try{accessSync(candidate,constants.X_OK);return candidate;}catch{}
  }
  // Leave normal ENOENT diagnostics to the caller; do not select a task-local executable.
  return path.join(process.platform==='win32'?'C:\\Program Files\\Avenrail\\missing-tools':'/usr/bin',name);
}
