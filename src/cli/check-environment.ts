import {codeBuddyPath,codeBuddyVersion} from '../backends/codebuddy.js';
import {openCodePath,openCodeVersion} from '../backends/opencode.js';
import { constants, promises as fs } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { supportedClaudeVersion, claudePath } from '../backends/claude.js';
import { codexPath } from '../backends/codex.js';
import type { BackendId } from '../backends/types.js';
import { pythonPath, supervisorFile } from '../runtime/process-scope.js';
import { checkControlLocation } from '../workspace/workspace.js';

export async function checkEnvironment(executor: BackendId, data: string) {
  const checks = [];
  for (const [id, executable] of [['git','git'], ['python',pythonPath], [executor,executor === 'codebuddy' ? codeBuddyPath() : executor === 'opencode' ? openCodePath() : executor === 'claude' ? claudePath : codexPath]]) {
    const result = spawnSync(executable, ['--version'], {encoding:'utf8', timeout:5000, maxBuffer:65536});
    const version = (result.stdout || result.stderr || '').trim().split('\n')[0];
    const compatible = (id !== 'codebuddy' || version === codeBuddyVersion) && (id !== 'opencode' || version === openCodeVersion) && (id !== 'claude' || supportedClaudeVersion(version)) &&
      (id !== 'python' || /^Python 3\./.test(version));
    const ok = result.status === 0 && compatible;
    checks.push({id, ok, version: result.status === 0 ? version : null, executable,
      error: ok ? null : result.error?.message ?? (result.status === 0 ? 'Unsupported version' : 'Version check failed')});
  }
  checks.push({id:'node', ok:Number(process.versions.node.split('.')[0]) >= 22, version:process.version});
  try {
    await fs.access(supervisorFile, constants.R_OK);
    checks.push({id:'process-manager', ok:true});
  } catch (error) {
    checks.push({id:'process-manager', ok:false, error:String(error)});
  }
  let directory = data;
  try {
    while (!(await fs.stat(directory).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    }))) directory = path.dirname(directory);
    if (!(await fs.stat(directory)).isDirectory()) throw Error('Expected a directory');
    await checkControlLocation(directory);
    await fs.access(directory, constants.R_OK | constants.W_OK | constants.X_OK);
    checks.push({id:'data-directory', ok:true, directory, requested:data});
  } catch (error) {
    checks.push({id:'data-directory', ok:false, directory, error:String(error)});
  }
  return {mode:'check-only', executor, status:checks.every(check => check.ok) ? 'PASS' : 'BLOCKED',
    checks, untested:['authentication','model execution','process isolation','session recovery','browser execution']};
}
