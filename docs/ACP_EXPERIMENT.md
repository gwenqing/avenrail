# ACP executor experiment

Branch: `feature/acp-executor`. Native remains the default. This is an experimental transport, **not a claim that Codex/Claude model tasks work end to end**.

## Scope

`--executor codex|claude` selects the provider; `--executor-transport native|acp` selects only the **executor role** transport. Controller, verifier, coverage, and supervisor continue using their native backends and structured-output contracts. The ACP channel returns at most `GENERATED`; acceptance, candidate manifests, checkpoint recovery, and delivery rules are unchanged.

```sh
node lib/cli/cli.js run --task task.md --repo /absolute/input \
  --data-dir /absolute/separate-data --executor codex \
  --executor-transport acp --acp-config /absolute/acp.json
```

The explicit config is trusted operator configuration, not model-generated content. Paths must be absolute. Install and pin an official adapter yourself in a separate dependency directory; Avenrail never downloads or auto-upgrades adapters during a task. Do not put credentials in argv: command arguments are recorded as process evidence.

```json
{
  "provider": "codex",
  "argv": ["/absolute/node", "/absolute/adapters/node_modules/@agentclientprotocol/codex-acp/dist/index.js"],
  "readRoots": ["/absolute/adapters/node_modules"],
  "network": "none",
  "adapterVersion": "2.6.0"
}
```

`readRoots` grant read access, so keep them narrow. `network: "none"` is the default recommended experiment. Explicit `network: "model"` restricts egress to `api.openai.com`/`chatgpt.com` for Codex or `api.anthropic.com` for Claude. This is not arbitrary network access, dependency installation, or localhost access. Its model connectivity has **not** been validated. Provider-specific gateways require separate policy design.

## Fail-closed boundaries

- The **entire adapter and its descendants** run under the existing Codex OS sandbox and owned-process machinery. Native tools inside an adapter cannot escape this outer filesystem/network boundary. ACP permission messages alone are not a sandbox. There is no bare-process fallback.
- No client filesystem/terminal capabilities or MCP servers are advertised. Permission requests return cancelled and prevent signing the role as generated. Unsupported client requests, malformed frames, oversized output, mismatched sessions, unsupported protocol versions and incomplete responses fail closed.
- On `end_turn`, Avenrail terminates the owned process tree and requires stop evidence. `end_turn` itself is never stop evidence. Cancellation and an independent protocol deadline enter cleanup even when an RPC never resolves.
- Fresh ACP sessions and adapter configuration directories are created per executor call. No native session is passed to ACP; no ACP session is returned for reuse. Checkpoint restoration and transport/config identity changes invalidate old sessions and verification. The ordinary task handoff supplies context instead of opaque session loading.
- Explicit `--model` and schema-constrained ACP requests are unsupported and rejected. No silent native fallback occurs after ACP starts. Use native transport for model selection.
- Host authentication/configuration is not inherited. Existing `--env-file` **rejects model credential names** and has not been relaxed. There is currently **no supported model authentication channel for this experiment**. Do not copy host auth stores into the task or put secrets in config/argv. A dedicated authorization/credential design is required before real model-task acceptance.
- A CLI provider label does not attest the adapter implementation. Config identity includes provider, argv, read roots, network policy, and the declared adapter version; the operator must ensure this matches the installed adapter. It is not a cryptographic package provenance attestation.

## Verification

```sh
npm run build
node --import tsx --test tests/unit/acp.test.ts
node --import tsx tests/native/acp-smoke.ts
```

The first suite uses synthetic ACP processes and a **test-only passthrough isolation dependency**, covering protocol state, refusal paths, cancellation, deadline, descendant cleanup, fresh session policy and transport switching. It does not claim sandbox evidence.

The explicit native smoke uses the **real macOS OS sandbox** plus a synthetic ACP agent. It verifies that an artifact can be written inside the work directory, an outside write is denied, and the adapter stops after end_turn. It does not invoke a vendor model or consume model quota. macOS sandbox/process privileges are required; permission denial is a blocked test, never a pass.

A separate real-adapter probe used the published `@agentclientprotocol/codex-acp@2.6.0` in the OS sandbox with networking disabled: initialize returned Codex 2.6.0; session creation returned `Authentication required`; cleanup was confirmed. This establishes initialization compatibility and fail-closed authentication only. Authenticated Codex/Claude execution, remote workers, provider session loading, streaming UI, and production deployment are **not verified**.

The real Claude adapter `@agentclientprotocol/claude-agent-acp@0.107.0` also returned its agentInfo during initialize. Final probe: session creation returned `Authentication required` and cleanup was confirmed. Earlier probes saw a transient SDK spawn/watcher error and optional auth-status notifications. The client now ignores only the two observed auth-status notification names (they grant no permission and complete no request); no sandbox permission was relaxed. No model execution is claimed.

Reproduce the initialization-only probe after installing a pinned official package:

```sh
node --import tsx tests/native/acp-adapter-probe.ts codex /absolute/package/dist/index.js 2.6.0
node --import tsx tests/native/acp-adapter-probe.ts claude /absolute/package/dist/index.js 0.107.0
```

The probe's zero exit status means **only** agentInfo was received and process cleanup confirmed. Inspect `roleStatus` and `modelExecutionVerified`; it deliberately retains failure evidence. A future upstream-style local mock-model test needs an explicit loopback/provider configuration, which this experiment does not grant, and would still not constitute real model verification.

Final regression on macOS: `npm run build`, all **324** tests in `npm test`, and `git diff --check` passed. The two official adapter probes are separate from that count. The native fixture smoke separately passed actual filesystem isolation and cleanup.

The cleanup regression also starts a real escaped test descendant that holds stderr open. The shared runner now returns STOP_UNCONFIRMED after bounded ownership cleanup instead of waiting forever for the log stream; it releases capture handles without deleting the ownership journal or claiming the writer stopped. This regression is a real-process test with test-only passthrough isolation, not an OS isolation test. Observed nonzero exit rejection is tested deterministically with injected exit evidence; it does not promise to predict a future exit code after active termination.
