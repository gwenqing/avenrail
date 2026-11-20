// Only the reference is serializable. Resolve its value immediately before spawning the model process.
export type ModelConnection={provider:string;baseUrl:string;apiKeyEnv:string};
export function modelConnection(value:any):ModelConnection{
    if(!value||Object.keys(value).some(k=>!['provider','baseUrl','apiKeyEnv'].includes(k))||
       typeof value.baseUrl!=='string'||typeof value.provider!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(value.provider)||
       typeof value.apiKeyEnv!=='string'||!/^[A-Z_][A-Z0-9_]{0,126}$/.test(value.apiKeyEnv))
        throw Error('Invalid model connection; use provider, baseUrl and apiKeyEnv');
    let url:URL;
    try{url=new URL(value.baseUrl);}catch{throw Error('Invalid model API base URL');}
    const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
    if(url.username||url.password||url.search||url.hash||!(url.protocol==='https:'||local&&url.protocol==='http:'))
        throw Error('Model API URL must use HTTPS or local HTTP and contain no credentials, query or fragment');
    return {provider:value.provider,baseUrl:url.href.replace(/\/$/,''),apiKeyEnv:value.apiKeyEnv};
}
export function modelLaunch(backend:'codex'|'claude',connection:ModelConnection){
    const {apiKeyEnv,baseUrl}=modelConnection(connection);
    const key=process.env[apiKeyEnv];
    if(!key?.trim())throw Error('Missing model API key environment variable '+apiKeyEnv);
    const env={...process.env};
    delete env[apiKeyEnv];
    if(backend==='claude'){
        for(const name of Object.keys(env))if(/^(ANTHROPIC_|CLAUDE_CODE_(USE_|OAUTH_TOKEN|API_KEY_HELPER))/.test(name))delete env[name];
        Object.assign(env,{ANTHROPIC_API_KEY:key,ANTHROPIC_BASE_URL:baseUrl});
        return {env,key,args:[]};
    }
    const name='avenrail_api';
    env.AVENRAIL_MODEL_API_KEY=key;
    const provider='{name="Avenrail API",base_url='+JSON.stringify(baseUrl)+',env_key="AVENRAIL_MODEL_API_KEY",wire_api="responses",requires_openai_auth=false}';
    return {env,key,args:['-c','model_providers.'+name+'='+provider,'-c','model_provider="'+name+'"']};
}

export function runConnection(input:ModelConnection|undefined,previous:{connection?:ModelConnection}|undefined,rolePolicy:unknown){
    const configured=input===undefined?previous?.connection:modelConnection(input);
    if(configured&&rolePolicy)throw Error('Choose a run API connection or role-policy connections');
    if(previous&&JSON.stringify(configured)!==JSON.stringify(previous.connection))throw Error('Run API connection is fixed on resume');
    return configured;
}
