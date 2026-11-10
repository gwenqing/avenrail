/** Names only; never persist MCP URLs, headers, environment values or authentication configuration. */
export function disableExternalTools(inventory:unknown) {
 if(!Array.isArray(inventory)||inventory.some(s=>!s||typeof s.name!=='string'||! /^[a-zA-Z0-9_-]+$/.test(s.name)))throw Error('Invalid or unsupported native MCP inventory names');
 // CLI override keys are dot-separated strings, not TOML-quoted key expressions.
 // Injected servers may lack a user-config transport table. A complete inert override
 // avoids retaining authentication settings or creating an invalid partial transport.
 return [...new Set(inventory.filter(s=>s.enabled!==false).map(s=>s.name))].flatMap(name=>['-c','mcp_servers.'+name+'={command="/usr/bin/false",enabled=false}']);
}
