import * as nodeModule from 'node:module';
/** Only recognize unambiguous inline Node programs, never application arguments.
 * The trusted host Node parses the source without executing it or loading preloads.
 */
export function inlineNodeSyntaxProbe(argv:string[]):{source:string;formats:('cjs'|'mjs')[];typeErasure:boolean}|undefined {
 if(argv[0]!=='node'&&argv[0]!==process.execPath)return;
 let inputType:string|undefined;
 const result=(original:string)=>{
  let source=original;
  if(typeof nodeModule.stripTypeScriptTypes==='function')try{source=nodeModule.stripTypeScriptTypes(original,{mode:'strip'});}catch{}
  return {source,typeErasure:source!==original,formats:(inputType==='module'?['mjs']:inputType==='commonjs'?['cjs']:['cjs','mjs']) as ('cjs'|'mjs')[]};
 };
 for(let i=1;i<argv.length;i++){
  const arg=argv[i];
  if(arg==='-e'||arg==='--eval')return typeof argv[i+1]==='string'?result(argv[i+1]):undefined;
  if(arg.startsWith('--eval='))return result(arg.slice(7));
  if(arg.startsWith('--input-type='))inputType=arg.slice(13);
  else if(arg==='--input-type'&&argv[i+1])inputType=argv[++i];
  else return;
  if(!['module','commonjs'].includes(inputType))return;
 }
}
