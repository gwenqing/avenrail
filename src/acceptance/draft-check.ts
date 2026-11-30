// Standalone planning aid for the verifier sandbox. The host validates the submitted bytes again.
import {readFile} from 'node:fs/promises';
import {readPlanArtifact} from './plan-artifact.js';
import {validateAssignedPlan} from './acceptance.js';

try {
 const binding=JSON.parse(await readFile(new URL('./draft-assignment.json',import.meta.url),'utf8'));
 const plan=JSON.parse(await readPlanArtifact(process.cwd(),{planFile:'plan.json'}));
 validateAssignedPlan(plan,binding.contract,binding.original,binding.requirementIds);
 console.log('Draft is structurally valid for this assignment. Confirm the manifest when ready.');
} catch(error){
 console.error(String(error));
 process.exitCode=1;
}
