export function pixelExpectation(step:{action:string;value:string;expected:string}) {
  if(!step.expected.trim())throw Error('Put the pixel specification in expected; value names a capture');
  const spec=JSON.parse(step.expected);
  const region=spec.region??[0,0,1,1],tolerance=spec.tolerance??0;
  if(!/^#[\da-f]{6}$/i.test(spec.color)||!Number.isInteger(tolerance)||tolerance<0||tolerance>255 ||
     !Array.isArray(region)||region.length!==4||!region.every((n:unknown)=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=1)||
     region[2]<=0||region[3]<=0||region[0]+region[2]>1||region[1]+region[3]>1)throw Error('Invalid pixel color, tolerance or normalized region');
  const rules=Object.entries(spec).filter(([key])=>!['color','region','tolerance'].includes(key));
  if(step.action==='assertPixels'&&!rules.length)throw Error('Pixel assertion requires a measurable bound');
  for(const [key,bound] of rules){
   if(!/^(min|max)(Count|DeltaCount|DeltaX|DeltaY)$/.test(key)||typeof bound!=='number'||!Number.isFinite(bound)||
      (key.includes('Delta')&&!(step.action==='assertPixels'&&step.value)))throw Error('Invalid pixel assertion bound: '+key);
  }
  return {spec,region,tolerance,rules};
}
