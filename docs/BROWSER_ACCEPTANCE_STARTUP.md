# Browser acceptance startup repair

Observed run: `next-2026-11-03T15-47-03-579Z`. The original run remains DEADLINE, with all failure history preserved. No application run was started, resumed or edited by this repair.

The last completed verification failed during `real-browser-launch-and-setup`: Playwright looked for chromium_headless_shell-1248 under the command's private HOME instead of the installed browser cache. The managed-service wrapper exposed only stderr warnings, while the actual exception was written to stdout. Earlier inspections exhausted their file selection on nested generated copies instead of requested root files. Repeated planning, invalid empty requirement updates and timeouts consumed the original two-hour deadline.

Changes:

- Command children retain private HOME and TMPDIR. The runtime supplies an absolute PLAYWRIGHT_BROWSERS_PATH derived from its installed Playwright executable and grants only read access to that browser cache. Plans cannot override this environment variable through command.env.
- Managed-service early-exit errors include exit status and bounded stdout/stderr tails. Missing browser executables and macOS nested browser Mach-port denial have separate diagnostics. Controller context preserves service output tails and raw log references.
- Explicit inspection paths are selected before automatically discovered files; automatic discovery excludes generated .local, .cache, delivery and dist copies.
- Decision generation disallows empty requirement arrays and instructs the controller to use taskView=null for unchanged registered scope. Existing exact-quote and immutable-contract gates remain intact.
- Verifier instructions require runtime-managed browser interactions and prompt product startup. They prohibit embedding a whole browser suite in service readiness, deriving browser caches from temporary HOME, or disabling browser sandboxing. Reusing a corrected plan does not reuse prior PASS results.

Validation:

- Production TypeScript build passed.
- Node 24 and Node 22 regression suites: 213 tests passed on each runtime.
- A real command-isolation browser probe now located Chromium, then observed macOS MachPortRendezvous denial when trying to launch it inside the command sandbox. This failure is retained in `/tmp/avenrail-browser-path-probe.json`; cache availability does not make nested browser launch supported.
- A real runtime-managed browser check with a sandboxed loopback service passed: navigate, click, assert changed text, audit Chromium sandbox arguments, close browser and confirm service cleanup. Evidence: `/tmp/avenrail-hosted-browser-probe.json`.
- These probes used temporary pages, no database and no annotation application. They establish the repaired runtime path, not complete annotation-system acceptance. Instructions improve future planning but do not guarantee a model will always produce a valid or timely plan. The original task deadline is not extended by resume.
