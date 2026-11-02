import path from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
const product=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export function scopedFilesystem(input:{readRoots:string[];writeRoots:string[];executables?:string[];denyRoots?:string[];credentialRoots?:string[]}){
 const entries=new Map<string,string>([[':minimal','read']]);
 for(const root of ['/System','/usr','/bin','/sbin','/Library','/private/etc','/dev','/opt/homebrew',path.join(homedir(),'.pyenv'),path.join(homedir(),'.codex','tmp'),path.join(product,'lib'),path.join(product,'node_modules'),path.join(product,'package.json')])entries.set(root,'read');
 for(const executable of input.executables??[])entries.set(path.dirname(path.dirname(executable)),'read');
 for(const dir of (process.env.PATH??'').split(path.delimiter))if(path.isAbsolute(dir)&&dir!==homedir()&&dir!=='/'&&!homedir().startsWith(dir+path.sep)){
  const marker=dir.indexOf('/dependencies/');entries.set(marker>=0?dir.slice(0,marker)+'/dependencies':dir,'read');
 }
 for(const root of input.readRoots)entries.set(path.resolve(root),'read');for(const root of input.writeRoots)entries.set(path.resolve(root),'write');
 for(const root of new Set([...input.readRoots,...input.credentialRoots??[]]))for(const name of ['.env','.env.local','.npmrc','.netrc','.aws','.ssh','.gnupg'])entries.set(path.join(path.resolve(root),name),'none');
 const codexHome=process.env.CODEX_HOME??path.join(homedir(),'.codex');
 for(const root of [path.join(homedir(),'.ssh'),path.join(homedir(),'.aws'),path.join(homedir(),'.gnupg'),path.join(homedir(),'.npmrc'),path.join(homedir(),'.netrc'),path.join(homedir(),'.config','gcloud'),path.join(homedir(),'Library','Keychains'),path.join(codexHome,'auth.json'),path.join(codexHome,'credentials.json'),path.join(codexHome,'shell_snapshots'),'/private/etc/npmrc','/opt/homebrew/etc/npmrc',...(input.executables??[]).map(e=>path.join(path.dirname(path.dirname(e)),'etc','npmrc'))])entries.set(root,'none');
 for(const root of input.denyRoots??[])entries.set(path.resolve(root),'none');
 return '{'+[...entries].map(([key,value])=>JSON.stringify(key)+'='+JSON.stringify(value)).join(',')+'}';
}
