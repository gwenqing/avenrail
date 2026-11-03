import path from 'node:path';
import {chromium} from 'playwright';
import type {LaunchOptions} from 'playwright';
export function browserOptions(timeout=30000):LaunchOptions{const env:Record<string,string>={};for(const key of ['PATH','TMPDIR','TMP','TEMP','LANG','LC_ALL','TZ'])if(process.env[key]!==undefined)env[key]=process.env[key]!;return {headless:true,chromiumSandbox:true,args:['--enable-automation'],timeout,env};}
export const browserSafety={chromiumSandbox:true,credentialEnvironmentForwarded:false,environmentKeys:['PATH','TMPDIR','TMP','TEMP','LANG','LC_ALL','TZ']};

export async function auditBrowser(browser:import('playwright').Browser,dir:string){const fs=await import('node:fs/promises'),path=await import('node:path');const session=await browser.newBrowserCDPSession();try{const actual=await session.send('Browser.getBrowserCommandLine');await fs.writeFile(path.join(dir,'browser-launch.json'),JSON.stringify({arguments:actual.arguments,environmentKeys:Object.keys(browserOptions().env??{}),credentialEnvironmentForwarded:false},null,2));if(actual.arguments.some((arg:string)=>['--no-sandbox','--disable-sandbox','--disable-setuid-sandbox'].includes(arg)))throw Error('Browser sandbox disabled; refusing this runtime');}finally{await session.detach();}}

/** Resolve from the trusted Playwright installation, never a project-supplied HOME. */
export function browserCacheRoot(executable=chromium.executablePath()):string {
 let dir=path.dirname(path.resolve(executable));
 while(path.dirname(dir)!==dir){
  if(/^chromium(?:_headless_shell)?-\d+$/.test(path.basename(dir)))return path.dirname(dir);
  dir=path.dirname(dir);
 }
 throw Error('Cannot identify trusted Playwright browser cache from '+executable);
}
