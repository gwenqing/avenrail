import path from 'node:path';

/** Only repair the output sentinel of a completed inline Node assertion. */
export function observedSuccessMarker(observation:any):string|null {
    if(observation?.method!=='command'||observation.status!=='FAIL'||observation.failureKind!=='ASSERTION_FAILED'||
       observation.expected?.exit!==0||observation.exit?.code!==0||observation.exit?.signal!==null||
       observation.timedOut!==false||observation.confirmed!==true||observation.closed!==true||
       observation.groupActive!==false||typeof observation.stdout!=='string'||
       typeof observation.expected.stdoutIncludes!=='string'||!observation.expected.stdoutIncludes||
       observation.stdout.includes(observation.expected.stdoutIncludes))return null;
    const argv=observation.argv;
    if(!Array.isArray(argv)||typeof argv[0]!=='string'||!/^node(?:\.exe)?$/.test(path.basename(argv[0])))return null;
    const evaluation=argv.findIndex(value=>value==='-e'||value==='--eval');
    const program=evaluation>0?argv[evaluation+1]:null;
    if(typeof program!=='string')return null;
    const marker=observation.stdout.trimEnd().split(/\r?\n/).at(-1);
    const literals=[...program.matchAll(/(?:^|[;{}])\s*console\.log\((['"])([A-Za-z][A-Za-z0-9 ,.:;_()/+-]{11,159})\1\)(?=\s*[;}\n])/g)];
    return marker&&marker===literals.at(-1)?.[2]?marker:null;
}
