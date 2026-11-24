import type {FileHandle} from 'node:fs/promises';
import type {Readable} from 'node:stream';

// Write native stdout/stderr incrementally so watchdogs can tail them. Retain only
// a possible prefix of the key at chunk boundaries, including in UTF-8 output.
export async function writeModelOutput(source:Readable,file:FileHandle,key?:string,onBytes?:(bytes:Buffer)=>void){
    const write=async(bytes:Buffer)=>{
        if(!bytes.length)return;
        await file.writeFile(bytes);
        onBytes?.(bytes);
    };
    if(!key){
        for await(const chunk of source)await write(Buffer.from(chunk));
        return;
    }
    const secret=Buffer.from(key);
    let suffix=Buffer.alloc(0);
    for await(const chunk of source){
        const bytes=Buffer.concat([suffix,Buffer.from(chunk)]);
        let pos=0;
        for(let match=bytes.indexOf(secret,pos);match>=0;match=bytes.indexOf(secret,pos)){
            await write(bytes.subarray(pos,match));
            await write(Buffer.from('[REDACTED]'));
            pos=match+secret.length;
        }
        let retain=Math.min(secret.length-1,bytes.length-pos);
        while(retain&&!bytes.subarray(bytes.length-retain).equals(secret.subarray(0,retain)))retain--;
        await write(bytes.subarray(pos,bytes.length-retain));
        suffix=Buffer.from(bytes.subarray(bytes.length-retain));
    }
    await write(suffix);
}
