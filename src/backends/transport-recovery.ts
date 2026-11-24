import {StringDecoder} from 'node:string_decoder';
import {classifyFailure} from '../runtime/errors.js';

const reconnect = /^Reconnecting\.\.\.\s*(\d+)\/(\d+)\s*\((.*)\)$/i;
const maxLineLength = 64 * 1024;
export const reconnectGraceMs = 30_000;

/** Consume the native JSONL stream written by the adapter, never tool output text. */
export function watchTransportRecovery(onFailure:(code:'RECONNECT_EXHAUSTED'|'TRANSPORT_FAILED')=>void, graceMs=reconnectGraceMs){
    const decoder=new StringDecoder('utf8');
    let pending='', discardLine=false, closed=false, completed=false;
    let timer:NodeJS.Timeout|undefined;
    function clear(){
        clearTimeout(timer);
        timer=undefined;
    }
    function line(text:string){
        let event;
        try{event=JSON.parse(text);}catch{return;}
        if(event?.type==='turn.started')completed=false;
        if(event?.type==='turn.completed')completed=true;
        if(completed||(['item.updated','item.completed'].includes(event?.type)&&
            ['agent_message','reasoning'].includes(event.item?.type))){
            clear();
            return;
        }
        if(event?.type==='turn.failed'){
            const message=typeof event.error==='string'?event.error:event.error?.message;
            if(typeof message==='string'&&classifyFailure(message).category==='NETWORK'){
                clear();
                onFailure('TRANSPORT_FAILED');
            }
            return;
        }
        if(event?.type!=='error'||typeof event.message!=='string'||timer)return;
        const match=reconnect.exec(event.message);
        if(!match||Number(match[1])<2||match[1]!==match[2]||classifyFailure(match[3]).category!=='NETWORK')return;
        // The final retry may still recover. Repeated reconnect notices cannot extend the grace window.
        timer=setTimeout(()=>onFailure('RECONNECT_EXHAUSTED'),graceMs);
        timer.unref();
    }
    return {
        write(bytes:Buffer){
            if(closed)return;
            const parts=decoder.write(bytes).split('\n');
            for(const [i,part] of parts.entries()){
                if(!discardLine&&pending.length+part.length<=maxLineLength)pending+=part;
                else{discardLine=true;pending='';}
                if(i===parts.length-1)break;
                if(!discardLine)line(pending);
                pending='';discardLine=false;
            }
        },
        close(){closed=true;clear();},
    };
}
