import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mergeContract,acceptancePlanSchema,bindPlanSchema,bindCoverageSchema,bindDecisionSchema,resolveCoverageQuotes} from '../../src/acceptance/acceptance.js';
import {coverageSchema,validateCoverageReply} from '../../src/acceptance/coverage.js';
import {planSchema} from '../../src/verification/verification-tools.js';

const contract=mergeContract(undefined,[
 {id:'run',text:'Return correct results',sourceQuote:'Run',evidenceKind:'behavior'},
 {id:'doc',text:'Provide usage instructions',sourceQuote:'Document',evidenceKind:'artifact'},
 {id:'design',text:'Review design',sourceQuote:'Design',evidenceKind:'semantic'},
],'Run. Document. Design.');

test('quoted multiline requirements travel by bound reference and a compact reply must satisfy the original schema',()=>{
 const quote='Print "EMPTY"\non empty input.';
 const c=mergeContract(undefined,[{id:'empty',sourceQuote:quote,text:quote,evidenceKind:'behavior'}],quote);
 const schema=bindCoverageSchema(coverageSchema,c,{checks:[{id:'empty-check',required:true,requirementIds:['empty'],evidenceKind:'behavior'}]});
 const ref=schema.properties.requirements.items.anyOf[0].properties.sourceQuote.enum[0];
 assert.match(ref,/^quote-[a-f0-9]{64}$/);
 const row={requirementId:'empty',text:quote,sourceQuote:ref,method:'machine',checkIds:['empty-check'],evidencePaths:[],verdict:'PASS',limitation:''};
 const raw={readReceipt:'index',unreadInputs:[],complete:true,requirements:[row],unverified:[],conflicts:[],corrections:[]};
 validateCoverageReply(schema,JSON.stringify(raw));
 assert.equal(resolveCoverageQuotes(raw,c).requirements[0].sourceQuote,quote);
 assert.equal(raw.requirements[0].sourceQuote,ref);
 for(const changed of [{sourceQuote:'quote-other'},{requirementId:'unknown'},{checkIds:['invented']}])
  assert.throws(()=>validateCoverageReply(schema,JSON.stringify({...raw,requirements:[{...row,...changed}]})),/original schema/);
});

test('decision quote examples retain support for every exact original substring',()=>{
 const original='Actually verify positive, negative, empty and unchanged-input cases.';
 const base={properties:{taskView:{anyOf:[{type:'null'},{type:'object',properties:{requirements:{items:{properties:{sourceQuote:{type:'string'}}}}}}]}}};
 const before=structuredClone(base),bound=bindDecisionSchema(base,original,['positive, negative','Invented quote']);
 const quote=bound.properties.taskView.anyOf[1].properties.requirements.items.properties.sourceQuote;
 assert.equal(quote.enum,undefined);assert.ok(quote.description.includes(JSON.stringify(original)));
 assert.ok(quote.description.includes(JSON.stringify('negative')));
 assert.ok(quote.description.includes(JSON.stringify('positive, negative')));
 assert.ok(!quote.description.includes('Invented quote'));
 assert.doesNotThrow(()=>mergeContract(undefined,[{id:'R1',text:'Verify cases',sourceQuote:'verify positive, negative',evidenceKind:'behavior'}],original));
 assert.deepEqual(base,before);
});
// Evaluate the generated enum/anyOf binding constraints independently of runtime gates.
function admits(schema:any,value:any):boolean {
 if(schema.anyOf)return schema.anyOf.some((branch:any)=>admits(branch,value));
 if(schema.enum&&!schema.enum.includes(value))return false;
 if(schema.items&&Array.isArray(value)&&!value.every(item=>admits(schema.items,item)))return false;
 if(schema.properties&&value&&typeof value==='object')
  return Object.entries(value).every(([key,item])=>!schema.properties[key]||admits(schema.properties[key],item));
 return true;
}

test('plan generation binds IDs to their evidence kind and execution methods',()=>{
 const base=acceptancePlanSchema(planSchema),before=structuredClone(base);
 const bound=bindPlanSchema(base,contract),check=bound.properties.checks.items;
 for(const [id,kind,method] of [['run','behavior','command'],['run','behavior','http'],['doc','artifact','command'],['design','semantic','semantic']])
  assert.equal(admits(check,{requirementIds:[id],evidenceKind:kind,method}),true);
 for(const value of [
  {requirementIds:['doc'],evidenceKind:'behavior',method:'command'},
  {requirementIds:['doc'],evidenceKind:'artifact',method:'semantic'},
  {requirementIds:['run','doc'],evidenceKind:'behavior',method:'command'},
  {requirementIds:['unknown'],evidenceKind:'artifact',method:'command'},
 ])assert.equal(admits(check,value),false,JSON.stringify(value));
 assert.equal(admits(bound,{contractDigest:'stale'}),false);
 assert.deepEqual(base,before);
});

test('coverage generation fixes identity and evidence floor while retaining FAIL and INCONCLUSIVE',()=>{
 const before=structuredClone(coverageSchema),bound=bindCoverageSchema(coverageSchema,contract);
 const row=bound.properties.requirements.items;
 for(const verdict of ['PASS','FAIL','INCONCLUSIVE'])
  assert.equal(admits(row,{requirementId:'doc',sourceQuote:'Document',method:'machine',verdict}),true);
 for(const value of [
  {requirementId:'doc',sourceQuote:'Document',method:'semantic'},
  {requirementId:'doc',sourceQuote:'Design',method:'machine'},
  {requirementId:'design',sourceQuote:'Design',method:'machine'},
  {requirementId:'unknown',sourceQuote:'Document',method:'machine'},
 ])assert.equal(admits(row,value),false,JSON.stringify(value));
 assert.equal(admits(row,{requirementId:'design',sourceQuote:'Design',method:'semantic',verdict:'FAIL'}),true);
 assert.deepEqual(coverageSchema,before);
});

test('plan quote guidance offers valid registered clauses without excluding other exact substrings',()=>{
 const bound=bindPlanSchema(acceptancePlanSchema(planSchema),contract);
 for(const variant of bound.properties.checks.items.anyOf){
  const quote=variant.properties.sourceQuote;assert.equal(quote.enum,undefined);assert.match(quote.description,/Never concatenate nonadjacent clauses/);
  for(const requirement of contract.requirements.filter(r=>r.evidenceKind===variant.properties.evidenceKind.enum[0]))assert.ok(quote.description.includes(JSON.stringify(requirement.sourceQuote)));
 }
});

test('coverage check IDs are limited to actual sealed mappings, while honest negative rows remain possible',()=>{
 const plan={checks:[
  {id:'browser',required:true,evidenceKind:'behavior',requirementIds:['run']},
  {id:'doc-check',required:true,evidenceKind:'artifact',requirementIds:['doc']},
  {id:'optional-doc',required:false,evidenceKind:'artifact',requirementIds:['doc']},
  {id:'review',required:true,evidenceKind:'semantic',requirementIds:['design']},
 ]};
 const bound=bindCoverageSchema(coverageSchema,contract,plan).properties.requirements.items;
 assert.equal(admits(bound,{requirementId:'doc',checkIds:['doc-check'],verdict:'PASS'}),true);
 assert.equal(admits(bound,{requirementId:'doc',checkIds:['doc-check','browser'],verdict:'PASS'}),false);
 assert.equal(admits(bound,{requirementId:'doc',checkIds:['optional-doc'],verdict:'PASS'}),false);
 for(const verdict of ['FAIL','INCONCLUSIVE'])assert.equal(admits(bound,{requirementId:'doc',checkIds:[],verdict}),true);
 assert.throws(()=>bindCoverageSchema(coverageSchema,contract,{checks:[]}),/No sealed required check/);
});

test('the verifier schema requires the service and steps used by the managed runner',()=>{
 const bound=bindPlanSchema(acceptancePlanSchema(planSchema),contract);
 const variants=bound.properties.checks.items.anyOf;
 for(const method of ['browser','http']){
  const matching=variants.filter((variant:any)=>variant.properties.method.enum.includes(method));
  assert.ok(matching.length>0);
  for(const variant of matching){
   assert.equal(variant.properties.service.type,'object');
   if(variant.properties.service.required.includes('file'))assert.equal(method,'browser');
   else assert.ok(variant.properties.service.required.includes('argv'));
   assert.equal(variant.properties.steps.minItems,1);
  }
 }
});
