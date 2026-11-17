# ACP executor experiment

Branch: `feature/acp-executor`. Native remains the default. This is an experimental transport, **not a claim that Codex/Claude model tasks work end to end**.

## Scope

`--executor codex|claude` selects the provider; `--executor-transport native|acp` selects only the **executor role** transport. Controller, verifier, coverage, and supervisor continue using their native backends and structured-output contracts. The ACP channel returns at most `GENERATED`; acceptance, candidate manifests, checkpoint recovery, and delivery rules are unchanged.

```sh
node lib/cli/cli.js run --task task.md --repo /absolute/input \
  --data-dir /absolute/separate-data --executor codex \
  --executor-transport acp --acp-config /absolute/acp.json
```

The explicit config is trusted operator configuration, not model-generated content. Paths must be absolute. Install and pin an official adapter yourself in a separate dependency directory; Avenrail never downloads or auto-upgrades adapters during a task. Do not put credentials in argv: command arguments are recorded as process evidence. For opt-in API-key authentication use a private file outside the task workspace:

```json
{
  "provider": "codex",
  "argv": ["/absolute/node", "/absolute/adapters/node_modules/@agentclientprotocol/codex-acp/dist/index.js"],
  "readRoots": ["/absolute/adapters/node_modules"],
  "network": "none",
  "adapterVersion": "2.6.0",
  "auth": {"kind": "api-key-file", "file": "/absolute/private/acp-codex-key"},
  "permissionPolicy": "sandboxed-once"
}
```

`readRoots` grant read access, so keep them narrow. `network: "none"` is the default unauthenticated experiment. Explicit `network: "model"` restricts egress to `api.openai.com`/`chatgpt.com` for Codex or `api.anthropic.com` for Claude. It is mandatory when `auth` is present. This is not arbitrary network access, dependency installation, or localhost access. Provider-specific gateways require separate policy design.

### Opt-in API key file (experimental)

- Create a key file outside the Avenrail task workspace and control/data directory. It must be an **owner-owned regular file with mode 0600** (no symlinks), contain one token with no whitespace, and be no larger than 8 KiB. Avenrail opens it with `O_NOFOLLOW` and checks ownership and permissions. Never put a key in the ACP config JSON, argv, `--env-file`, a Git repository, or the task prompt.
- Codex: `auth.kind=api-key-file` injects `CODEX_API_KEY` **only** in the trusted adapter process environment, disables browser login, and performs the advertised ACP v1 `authenticate({methodId:'api-key'})` before session creation. Claude: injects `ANTHROPIC_API_KEY` in its adapter process environment; no unsupported authenticate call is sent. A rotated secret changes the transport identity and invalidates reusable verification on resume.
- **Security limitation:** An adapter can pass its environment to spawned commands. Therefore a key supplied here is **not isolated from code executed by that trusted adapter**. Use only a trusted, pinned adapter and an expendable scoped API key; never use a privileged organizational key or untrusted task/repository under this mode. A separate host-side credential broker and network mediation will be required for production-grade secret isolation. An authorized model connection is not proof of agent completion.
- `permissionPolicy` defaults to `deny`. An operator may explicitly select `sandboxed-once`: only advertised `allow_once` choices are auto-approved, with a hard cap of 64 per Executor call. Persistent approvals (`allow_always`) and undeclared client terminal/file tools are never granted. **This authorizes agent actions inside the OS sandbox, including destructive changes to the task workspace; it is not safe for untrusted code or high-value credentials.** A request without an `allow_once` option remains blocked.
- This path does not inherit the host `HOME` or existing provider login; it does not weaken the existing OS sandbox. Unauthenticated `network:none` probes still work as before.

## Fail-closed boundaries

- The **entire adapter and its descendants** run under the existing Codex OS sandbox and owned-process machinery. Native tools inside an adapter cannot escape this outer filesystem/network boundary. ACP permission messages alone are not a sandbox. There is no bare-process fallback.
- No client filesystem/terminal capabilities or MCP servers are advertised. Permission requests are cancelled by default; only an explicit trusted `permissionPolicy:sandboxed-once` authorizes bounded single-use approvals inside the OS sandbox. Unsupported client requests, malformed frames, oversized output, mismatched sessions, unsupported protocol versions and incomplete responses fail closed. Accepted `session/update` messages are appended incrementally to private per-call `acp-events.jsonl` as `{type:'acp-update',at,seq,update}`, and can be tailed while a role is running. The Supervisor recognizes successful ACP tool completions as progress, but text chunks alone are not task progress. This is a local event stream, **not yet a Platform push API**.
- On `end_turn`, Avenrail terminates the owned process tree and requires stop evidence. `end_turn` itself is never stop evidence. Cancellation and an independent protocol deadline enter cleanup even when an RPC never resolves.
- Fresh ACP sessions and adapter configuration directories are created per executor call. No native session is passed to ACP; no ACP session is returned for reuse. Checkpoint restoration and transport/config identity changes invalidate old sessions and verification. The ordinary task handoff supplies context instead of opaque session loading.
- Explicit `--model` and schema-constrained ACP requests are unsupported and rejected. No silent native fallback occurs after ACP starts. Use native transport for model selection.
- Host authentication/configuration is not inherited. Existing `--env-file` **rejects model credential names** and has not been relaxed. An explicitly configured operator API-key file is now a limited experimental credential path; it does not imply safe production secret isolation, provider subscriptions, browser login, or real end-to-end model acceptance. Do not copy host auth stores into the task or put secrets in config/argv.
- A CLI provider label does not attest the adapter implementation. Config identity includes provider, argv, read roots, network policy, and the declared adapter version; the operator must ensure this matches the installed adapter. It is not a cryptographic package provenance attestation.

## Verification

```sh
npm run build
node --import tsx --test tests/unit/acp.test.ts tests/unit/acp-auth-stream.test.ts
node --import tsx tests/native/acp-smoke.ts
```

The unit suites use synthetic ACP processes and a **test-only passthrough isolation dependency**, covering protocol state, refusal paths, cancellation, deadline, descendant cleanup, fresh session policy and transport switching; the added suite covers operator-secret file validation, opt-in mock authentication, bounded sandboxed-once permissions and live JSONL updates. It does not claim sandbox or vendor authentication evidence.

The explicit native smoke uses the **real macOS OS sandbox** plus a synthetic ACP agent. It verifies that an artifact can be written inside the work directory, an outside write is denied, and the adapter stops after end_turn. It does not invoke a vendor model or consume model quota. macOS sandbox/process privileges are required; permission denial is a blocked test, never a pass.

A separate real-adapter probe used the published `@agentclientprotocol/codex-acp@2.6.0` in the OS sandbox with networking disabled: initialize returned Codex 2.6.0; session creation returned `Authentication required`; cleanup was confirmed. This historical probe establishes initialization compatibility and fail-closed authentication only; it predates operator-supplied API-key support and was unauthenticated. Authenticated real Codex/Claude model execution, remote workers, provider session loading, streaming UI integration, and production deployment are **not verified**.

The real Claude adapter `@agentclientprotocol/claude-agent-acp@0.107.0` also returned its agentInfo during initialize. Final probe: session creation returned `Authentication required` and cleanup was confirmed. Earlier probes saw a transient SDK spawn/watcher error and optional auth-status notifications. The client now ignores only the two observed auth-status notification names (they grant no permission and complete no request); no sandbox permission was relaxed. No model execution is claimed.

Reproduce the initialization-only probe after installing a pinned official package:

```sh
node --import tsx tests/native/acp-adapter-probe.ts codex /absolute/package/dist/index.js 2.6.0
node --import tsx tests/native/acp-adapter-probe.ts claude /absolute/package/dist/index.js 0.107.0
```

### Manual authenticated model smoke (not CI)

After installing a **trusted pinned official adapter**, creating the private 0600 API-key file, and setting `auth`, `network: "model"`, and optionally `permissionPolicy: "sandboxed-once"` in the ACP config, run:

```sh
node --import tsx tests/native/acp-live-smoke.ts codex /absolute/acp.json
# Or: node --import tsx tests/native/acp-live-smoke.ts claude /absolute/acp-claude.json
```

This probe has a three-minute deadline and asks the real model to write a fixed sentinel file inside the sandbox. It emits `modelExecutionVerified: true` **only** when the ACP role finishes, process cleanup is confirmed and the file content matches. All evidence remains in the printed temporary directory. No credential material is copied into Git or sent as CLI arguments. A successful smoke **does not** establish general task success, a full Controller→Verifier→Delivery run, or safety against malicious adapters. Real authenticated model execution has **not been performed as part of this PR**; run it explicitly on your worker with disposable credentials.

The probe's zero exit status means **only** agentInfo was received and process cleanup confirmed. Inspect `roleStatus` and `modelExecutionVerified`; it deliberately retains failure evidence. A future upstream-style local mock-model test needs an explicit loopback/provider configuration, which this experiment does not grant, and would still not constitute real model verification.

Baseline regression on macOS (before the auth/event changes): `npm run build`, all **324** tests in `npm test`, and `git diff --check` passed. Re-run the updated CI after any new commit; do not treat baseline results as verification of new code. The two official adapter probes are separate from that count. The native fixture smoke separately passed actual filesystem isolation and cleanup.

The cleanup regression also starts a real escaped test descendant that holds stderr open. The shared runner now returns STOP_UNCONFIRMED after bounded ownership cleanup instead of waiting forever for the log stream; it releases capture handles without deleting the ownership journal or claiming the writer stopped. This regression is a real-process test with test-only passthrough isolation, not an OS isolation test. Observed nonzero exit rejection is tested deterministically with injected exit evidence; it does not promise to predict a future exit code after active termination.
