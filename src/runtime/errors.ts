export function classifyFailure(text:string):{category:string;necessaryCondition:string}{
 if(/model_not_found|model is not supported|invalid_json_schema/i.test(text))return {category:'CONFIGURATION',necessaryCondition:'Use an available model and supported request schema.'};
 if(/input_too_large|input exceeds the maximum length/i.test(text))return {category:'INPUT_TOO_LARGE',necessaryCondition:'Use a bounded evidence index and read the full records by reference before retrying.'};
 if(/not logged in|missing.*(api.key|authentication)|unauthorized|\b401\b|authentication|token.*expired|refresh.token/i.test(text))return {category:'AUTH',necessaryCondition:'Restore a valid native Codex login; existing credentials are not modified automatically.'};
 if(/quota|usage limit|rate.limit|\b429\b|credits.*exhaust|insufficient_quota/i.test(text))return {category:'QUOTA',necessaryCondition:'Available model quota or rate limit reset.'};
 if(/operation not permitted|permission denied|eacces|eperm|read.only/i.test(text))return {category:'PERMISSION',necessaryCondition:'An authorized runtime with the required native filesystem/process permissions; do not disable the sandbox.'};
 if(/enoent|executable doesn.t exist|browser.*not found|command not found|cannot find module/i.test(text))return {category:'TOOL_MISSING',necessaryCondition:'Install or restore the named trusted executable/dependency.'};
 if(/tls|network|connection|timed out|timeout|stream disconnected|dns|enotfound|econn/i.test(text))return {category:'NETWORK',necessaryCondition:'Restore access to the configured native model service.'};
 return {category:'EXECUTOR_ERROR',necessaryCondition:'Inspect the saved native CLI error and arguments; no successful generation was established.'};
}
