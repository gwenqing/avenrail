/** Return the selected IDs in contract order. An omitted or empty list requests full verification. */
export function registeredRequirementSubset(value:unknown,registered:readonly string[],
    errors:{array:string;ids:string;subset:string}):string[]|undefined {
    if(value===undefined)return;
    if(!Array.isArray(value))throw Error(errors.array);
    if(!value.length)return;
    const selected=new Set(value);
    if(selected.size!==value.length||value.some(id=>typeof id!=='string'||!id.trim()))throw Error(errors.ids);
    const ordered=registered.filter(id=>selected.has(id));
    if(ordered.length!==selected.size||ordered.length===registered.length)throw Error(errors.subset);
    return ordered;
}
