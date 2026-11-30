import {constants,promises as fs} from 'node:fs';
import path from 'node:path';
import {chromium,type BrowserContextOptions} from 'playwright';
import {z} from 'zod';
import {auditBrowser,browserOptions} from './browser.js';
import {superviseBrowser} from '../runtime/process-scope.js';
import {atomic} from '../state/atomic.js';

const capturePlan=z.array(z.object({
    path:z.string().startsWith('/').max(2048),
    viewport:z.enum(['desktop','mobile']),
    theme:z.enum(['light','dark']).optional(),
    // Visible UI text is a readiness condition, never executable page code.
    visibleText:z.string().min(1).max(256).optional(),
}).strict()).min(1).max(12);

export async function captureInPlaceBrowser(service:string,planFile:string,directory:string,signal:AbortSignal,deadline:number,session?:Exclude<BrowserContextOptions['storageState'],string>){
    const base=new URL(service);
    if(!['http:','https:'].includes(base.protocol)||!['127.0.0.1','localhost','[::1]'].includes(base.hostname)||base.username||base.password)
        throw Error('Expected local browser service');
    // The executor controls this filename's contents. Do not follow links or open devices.
    const stat=await fs.lstat(planFile);
    if(!stat.isFile()||stat.size>32768)throw Error('Invalid browser capture plan file');
    const handle=await fs.open(planFile,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    let raw:string;
    try{
        const opened=await handle.stat();
        if(!opened.isFile()||opened.nlink!==1||opened.size>32768)throw Error('Invalid browser capture plan file');
        raw=await handle.readFile('utf8');
    }finally{await handle.close();}
    const checks=capturePlan.parse(JSON.parse(raw)).map(check=>{
        const url=new URL(check.path,base);
        if(url.origin!==base.origin||url.username||url.password)throw Error('Capture URL outside service origin');
        return {...check,url:url.href};
    });
    await fs.mkdir(directory,{recursive:true});
    const remaining=()=>{
        signal.throwIfAborted();
        const ms=deadline-Date.now();if(ms<=0)throw Error('Browser capture deadline reached');
        return Math.min(15000,ms);
    };
    const options=browserOptions(remaining());
    const browser=await chromium.launch(superviseBrowser(options,chromium.executablePath()));
    const close=()=>{void browser.close().catch(()=>{});};
    signal.addEventListener('abort',close,{once:true});
    const observations=[];
    try{
        remaining();
        await auditBrowser(browser,directory);
        for(const check of checks){
            const viewport=check.viewport==='desktop'?{width:1440,height:900}:{width:390,height:844};
            const context=await browser.newContext({storageState:session,viewport,colorScheme:check.theme??'light',serviceWorkers:'block',acceptDownloads:false});
            try{
                // A routed document has a synthetic network response. Chromium needs this
                // origin-scoped permission to reconnect its same-origin development socket.
                await context.grantPermissions(['local-network-access'],{origin:base.origin});
                // Read only the named service. Inspect each redirect before the browser follows it.
                await context.routeWebSocket('**/*',socket=>{
                    const url=new URL(socket.url());
                    if(url.protocol!==(base.protocol==='https:'?'wss:':'ws:')||url.host!==base.host)return socket.close();
                    // Dev servers can hold hydration until their hot-reload socket opens.
                    // Only receive frames from the selected service.
                    socket.onMessage(()=>{});
                    socket.connectToServer();
                });
                await context.route('**/*',async route=>{
                    const request=route.request();
                    try{
                        if(new URL(request.url()).origin!==base.origin||!['GET','HEAD'].includes(request.method()))return await route.abort();
                        const response=await route.fetch({maxRedirects:0,timeout:remaining()});
                        try{
                            const location=response.headers().location;
                            if(location&&new URL(location,request.url()).origin!==base.origin)return await route.abort();
                            await route.fulfill({response});
                        }finally{await response.dispose();}
                    }catch{await route.abort().catch(()=>{});}
                });
                const page=await context.newPage();
                const response=await page.goto(check.url,{waitUntil:'load',timeout:remaining()});
                if(!response?.ok())throw Error('Navigation returned '+response?.status());
                if(session)await page.locator('main h1:visible,h1:visible').first().waitFor({timeout:remaining()});
                if(check.visibleText)await page.getByText(check.visibleText,{exact:false}).filter({visible:true}).first().waitFor({state:'visible',timeout:remaining()});
                if(session){
                    await page.waitForLoadState('networkidle',{timeout:remaining()});
                    const heading=page.locator('main h1:visible,h1:visible').first();
                    await heading.waitFor({state:'visible',timeout:remaining()});
                    if(/正在恢复登录|正在打开登录页|暂时无法恢复登录/.test(await heading.innerText()))throw Error('Authenticated content unavailable');
                }
                const file:string=String(observations.length+1)+'-'+check.viewport+'.png';
                if(new URL(page.url()).origin!==base.origin)throw Error('Unexpected final origin');
                if(session && new URL(page.url()).pathname!==new URL(check.url).pathname)throw Error('Authenticated page redirected away from requested route');
                const layout=await page.evaluate(()=>({heading:document.querySelector('main h1,h1')?.textContent?.trim(),horizontalOverflow:Math.max(0,document.documentElement.scrollWidth-innerWidth)}));
                await page.screenshot({path:path.join(directory,file),timeout:remaining()});
                observations.push({check,viewport,layout,url:page.url(),title:await page.title(),status:response.status(),file});
            }catch(error){observations.push({check,viewport,error:String(error)});}
            finally{await context.close();}
        }
    }finally{signal.removeEventListener('abort',close);await browser.close();}
    const result={status:observations.some(item=>'error' in item)?'INCOMPLETE':'CAPTURED',observations};
    await atomic(path.join(directory,'observations.json'),result);
    return result.status;
}
