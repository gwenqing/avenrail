import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {unzipSync} from 'fflate';
import type {Page} from 'playwright';

/** Dynamic IDs can be selected by visible label without relying on native menu key handling. */
export function browserSelection(value:string):string|{label?:string;value?:string;index?:number} {
 if(!value.trim().startsWith('{'))return value;
 const selected=JSON.parse(value),keys=selected&&typeof selected==='object'&&!Array.isArray(selected)?Object.keys(selected):[];
 if(keys.length!==1||!['label','value','index'].includes(keys[0]))throw Error('Select expects one label, value or index');
 const key=keys[0];if(key==='index'? !Number.isInteger(selected.index)||selected.index<0 : typeof selected[key]!=='string'||!selected[key].length)throw Error('Invalid select option');
 return selected;
}

export async function candidateFile(project:string,relative:string) {
 if(!relative||path.isAbsolute(relative)||relative.split(/[\\/]/).some(p=>p==='..'))throw Error('File must be candidate-relative');
 const root=await fs.realpath(project),file=await fs.realpath(path.join(root,relative));
 if(!file.startsWith(root+path.sep))throw Error('File escaped candidate');
 const stat=await fs.stat(file);if(!stat.isFile()||stat.size>20*1024*1024)throw Error('File exceeds 20 MiB limit');
 return file;
}

/** Additional interactions stay inside the managed browser; no generated script runs in the host process. */
export async function browserAction(page:Page,step:any,project:string,evidenceDir:string):Promise<any> {
 const locator=page.locator(step.selector||'html');
 if(step.action==='keyDown'){
  if(step.selector)await locator.focus();
  await page.keyboard.down(step.value);
  return {key:step.value};
 }
 if(step.action==='keyUp'){
  await page.keyboard.up(step.value);
  return {key:step.value};
 }
 if(step.action==='upload') {
  const names=step.value.startsWith('[')?JSON.parse(step.value):[step.value];
  if(!Array.isArray(names)||!names.length||names.length>20||names.some(n=>typeof n!=='string'))throw Error('Invalid upload files');
  await locator.setInputFiles(await Promise.all(names.map(name=>candidateFile(project,name))));return {files:names};
 }
 if(step.action==='drag') {await locator.dragTo(page.locator(step.value));return {target:step.value};}
 if(step.action==='draw') {
  const points=JSON.parse(step.value),box=await locator.boundingBox();
  if(!box||!Array.isArray(points)||points.length<2||points.length>200)throw Error('Invalid pointer path');
  for(const p of points)if(!Number.isFinite(p.x)||!Number.isFinite(p.y)||p.x<0||p.y<0||p.x>box.width||p.y>box.height)throw Error('Pointer path outside element');
  await page.mouse.move(box.x+points[0].x,box.y+points[0].y);await page.mouse.down();
  try{for(const p of points.slice(1))await page.mouse.move(box.x+p.x,box.y+p.y,{steps:4});}finally{await page.mouse.up();}
  return {points};
 }
 if(step.action==='wheel') {const delta=JSON.parse(step.value);if(!Number.isFinite(delta.x)||!Number.isFinite(delta.y))throw Error('Invalid wheel delta');await locator.hover();await page.mouse.wheel(delta.x,delta.y);return delta;}
 if(step.action==='download') {
  const expected=JSON.parse(step.expected||'{}');
  const [download]=await Promise.all([page.waitForEvent('download'),locator.click()]);
  await fs.mkdir(path.join(evidenceDir,'downloads'),{recursive:true});
  const file=path.join(evidenceDir,'downloads',createHash('sha256').update(JSON.stringify(step)).digest('hex'));
  await download.saveAs(file);assert.equal(await download.failure(),null);
  const stat=await fs.stat(file);assert.ok(stat.size<=20*1024*1024,'Download exceeds 20 MiB');
  const bytes=await fs.readFile(file),text=bytes.toString('utf8');
  if(expected.filename!==undefined)assert.equal(download.suggestedFilename(),expected.filename);
  if(expected.includes!==undefined)assert.ok(text.includes(expected.includes));
  if(expected.json!==undefined)assert.deepEqual(JSON.parse(text),expected.json);
  if(expected.zip!==undefined){
   let total=0;const entries=unzipSync(bytes,{filter:f=>{total+=f.originalSize;if(total>40*1024*1024)throw Error('ZIP exceeds 40 MiB expanded limit');return true;}});
   for(const [name,content] of Object.entries(expected.zip)){assert.ok(entries[name],'Missing ZIP entry: '+name);assert.ok(Buffer.from(entries[name]).toString('utf8').includes(String(content)));}
  }
  assert.ok(expected.filename!==undefined||expected.includes!==undefined||expected.json!==undefined||expected.zip!==undefined,'Download requires an assertion');
  return {filename:download.suggestedFilename(),bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),file};
 }
 throw Error('Invalid browser action: '+step.action);
}
