/** Apply the original command assertion to the captured process result. */
export function commandObservation(check:any, result:any) {
  const passed = !result.timedOut && result.exit.code === check.expectedExit && result.stdout.includes(check.expectedStdout);
  const executionError = result.timedOut || [71,126,127].includes(result.exit.code ?? -1);
  return {expected:{exit:check.expectedExit,stdoutIncludes:check.expectedStdout},...result,
    status:passed ? 'PASS' : executionError ? 'ERROR' : 'FAIL'};
}
