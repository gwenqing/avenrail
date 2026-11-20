import {createRequire} from 'node:module';
import path from 'node:path';
import {promises as fs} from 'node:fs';
import type {Page} from 'playwright';

const require=createRequire(import.meta.url);
const {PNG}=require(path.join(path.dirname(require.resolve('playwright-core/package.json')),'lib/utilsBundle.js'));
type Sample={count:number;x:number|null;y:number|null;width:number;height:number};
type Reference={page:Page;scope:string;filter?:string;sample?:Sample;image:string};

export class PixelAssertions {
 private references=new Map<string,Reference>();
 private sequence=0;
 private directory:string;
 constructor(directory:string){this.directory=directory;}
 async run(page:Page,step:any,deadline:number) {
  const scope=JSON.stringify([page.url(),step.selector]);
  const file=path.join(this.directory,'pixels-'+(++this.sequence)+'.png');
  const locator=page.locator(step.selector||'html');
  if(step.action==='capturePixels'&&(!step.value||this.references.has(step.value)))throw Error('Pixel capture needs a unique reference name');
  if(step.action==='capturePixels'&&!step.expected.trim()){
   await locator.screenshot({path:file,timeout:Math.max(1,deadline-Date.now()),scale:'css'});
   this.references.set(step.value,{page,scope,image:file});
   return {image:file};
  }
  const spec=JSON.parse(step.expected);
  const region=spec.region??[0,0,1,1],tolerance=spec.tolerance??0;
  if(!/^#[\da-f]{6}$/i.test(spec.color)||!Number.isInteger(tolerance)||tolerance<0||tolerance>255 ||
     !Array.isArray(region)||region.length!==4||!region.every((n:unknown)=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=1)||
     region[2]<=0||region[3]<=0||region[0]+region[2]>1||region[1]+region[3]>1)throw Error('Invalid pixel color, tolerance or normalized region');
  const rgb=[1,3,5].map(i=>parseInt(spec.color.slice(i,i+2),16));
  const filter=JSON.stringify([rgb,tolerance,region]);
  const prior=step.action==='assertPixels'&&step.value?this.references.get(step.value):undefined;
  if(step.action==='assertPixels'&&step.value&&(!prior||prior.page!==page||prior.scope!==scope))throw Error('Missing matching pixel reference');
  const rules=Object.entries(spec).filter(([key])=>!['color','region','tolerance'].includes(key));
  if(step.action==='assertPixels'&&!rules.length)throw Error('Pixel assertion requires a measurable bound');
  for(const [key,bound] of rules){
   if(!/^(min|max)(Count|DeltaCount|DeltaX|DeltaY)$/.test(key)||typeof bound!=='number'||!Number.isFinite(bound)||
      (key.includes('Delta')&&!prior))throw Error('Invalid pixel assertion bound: '+key);
  }
  const measure=(bytes:Buffer):Sample=>{
   const {width,height,data}=PNG.sync.read(bytes);
   let count=0,sumX=0,sumY=0;
   const [left,top,w,h]=region;
   for(let y=Math.floor(top*height);y<Math.ceil((top+h)*height);y++){
    for(let x=Math.floor(left*width);x<Math.ceil((left+w)*width);x++){
     const offset=(y*width+x)*4;
     if(rgb.some((value,i)=>Math.abs(value-data[offset+i])>tolerance))continue;
     count++;sumX+=x;sumY+=y;
    }
   }
   return {count,x:count?sumX/count:null,y:count?sumY/count:null,width,height};
  };
  const ref=prior ? (prior.filter===filter && prior.sample ? prior.sample : measure(await fs.readFile(prior.image))) : undefined;
  let last:Sample|undefined;
  let values:Record<string,number|null>|undefined;
  do{
   let bytes:Buffer;
   try{bytes=await locator.screenshot({timeout:Math.max(1,deadline-Date.now()),scale:'css'});}
   catch(error){
    if(last && error instanceof Error && error.name==='TimeoutError')break;
    throw error;
   }
   last=measure(bytes);
   const {count,width,height}=last;
   if(ref&&(ref.width!==width||ref.height!==height))throw Error('Pixel reference dimensions changed');
   const observed:Record<string,number|null>={Count:count,DeltaCount:ref?count-ref.count:null,
    DeltaX:last.x!=null&&ref?.x!=null?last.x-ref.x:null,DeltaY:last.y!=null&&ref?.y!=null?last.y-ref.y:null};
   values=observed;
   const matched=rules.every(([key,bound])=>{const value=observed[key.slice(3)];return value!=null&&(key.startsWith('min')?value>=Number(bound):value<=Number(bound));});
   await fs.writeFile(file,bytes);
   if(matched){
    if(step.action==='capturePixels')this.references.set(step.value,{page,scope,filter,sample:last,image:file});
    return {image:file,sample:last,reference:prior?.image,values};
   }
   await new Promise(resolve=>setTimeout(resolve,50));
  }while(Date.now()<deadline);
  throw Error('Pixel assertion unsatisfied: '+JSON.stringify({expected:spec,actual:last,values,baseline:ref,image:file,reference:prior?.image}));
 }
}
