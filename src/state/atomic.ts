import {promises as fs} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

export async function atomic(file:string,value:unknown) {
    const temporary=file+'.'+randomUUID()+'.tmp';
    const handle=await fs.open(temporary,'wx',0o600);
    try {
        try {
            await handle.writeFile(JSON.stringify(value,null,2));
            await handle.sync();
        } finally {
            await handle.close();
        }
        await fs.rename(temporary,file);
    } finally {
        await fs.rm(temporary,{force:true});
    }
    const parent=await fs.open(path.dirname(file),'r');
    try { await parent.sync(); } finally { await parent.close(); }
}
