# ACP CLI inside Docker — isolation-first validation

The `feature/acp-executor` branch has a dedicated GitHub Actions workflow at
`.github/workflows/docker-acp.yml`. It builds `runtime/Dockerfile`, runs
the compiled CLI in Docker, then runs `tests/native/acp-smoke.ts` **inside**
the container with a synthetic ACP adapter. The smoke must prove a writable
task artifact, a denied outside write and confirmed process cleanup; it does
not use model credentials.

## Why the default `docker run` fails

The first **actual Docker run** proved the image builds and the CLI starts,
but the ACP isolation smoke returned `BLOCKED` with the real error:

```
bwrap: No permissions to create a new namespace
```

This is a Docker outer-security-profile incompatibility, not evidence of
success or an ACP protocol error. Codex Linux isolation needs Bubblewrap to
construct its inner namespaces and seccomp sandbox. Running the CLI without
this isolation is explicitly **not** an acceptable fallback.

## Nested-sandbox CI experiment

The image includes an explicitly setuid-installed system `/usr/bin/bwrap`
while the Avenrail process remains the non-root `node` user. The CI workflow
tries a constrained nested-sandbox Docker profile, with:

- `--network none` for the no-model fixture, plus process/memory limits;
- explicit capability additions needed to exercise Bubblewrap, including NET_ADMIN/NET_RAW to configure inner loopback;
- `seccomp=unconfined` and `apparmor=unconfined` on the **outer** Docker
  process, allowing Bubblewrap to install its own isolation inside;
- **no** `--privileged`, **no** bypass of Avenrail/Codex sandboxing and
  **no** inherited host credentials.

**Security warning:** This outer Docker profile is broad: `SYS_ADMIN`,
setuid Bubblewrap, and disabled outer seccomp/AppArmor increase kernel-facing
attack surface. A passing CI fixture would prove function on that ephemeral
host only, **not production-grade tenant isolation**. Do not deploy it on a
shared Worker for untrusted tenants without an independent hardened VM/host
boundary and a reviewed container/security profile. Future work should
prefer a narrower custom seccomp policy or a separately isolated worker VM,
and confirm the selected OpenSandbox runtime supports user namespaces.

## Reproduce

```sh
docker build -f runtime/Dockerfile -t avenrail-acp:ci .
docker run --rm --entrypoint node avenrail-acp:ci /opt/avenrail/lib/cli/cli.js version

# CI-only nested sandbox validation:
docker run --rm --init --network none --pids-limit 256 --memory 2g \
  --cap-add SYS_ADMIN --cap-add SYS_CHROOT --cap-add SETUID --cap-add SETGID --cap-add SYS_PTRACE \
  --cap-add NET_ADMIN --cap-add NET_RAW \
  --security-opt seccomp=unconfined --security-opt apparmor=unconfined \
  --workdir /opt/avenrail --entrypoint node avenrail-acp:ci \
  --import tsx tests/native/acp-smoke.ts
```

Do **not** claim live Codex/Claude model access, API authentication,
container recovery across restart, or end-to-end task delivery from this
no-model smoke. Those require separate on-host, explicit tests and evidence.

### CI observation after first nested-profile attempt

The first nested-profile smoke advanced past user namespace creation but failed at
`bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted`. This is
permission to configure the **inner** network namespace loopback, not a model
endpoint call. The dedicated CI profile now tests `NET_ADMIN` and
`NET_RAW`, with the Docker outer network still disabled. These extra
capabilities **further increase the risk** if used on multi-tenant shared hosts.

### Native helper alias fix

Codex uses `CODEX_HOME/tmp/arg0-*/...` launcher aliases for its nested
`codex-linux-sandbox` helper. The task runner previously forced
`TMPDIR=<work>` while putting `CODEX_HOME` below the same directory.
Codex intentionally rejected this directory layout with
`Refusing to create helper binaries under temporary dir`; the next Bubblewrap
step failed with `execvp codex-linux-sandbox: No such file or directory`.
ACP now uses a fresh, private `<work>/.acp-runtime-*/tmp` directory as
`TMPDIR`, disjoint from its sibling `CODEX_HOME`. The runner verifies this
path remains inside the authorized task work root, without inheriting the
host's environment or widening the sandbox write roots.

### Node stdio socket-to-pipe bridge

The Docker probes established a second, independent issue after the outer
namespace permissions were corrected. A direct `docker run -i codex sandbox`
received an ACP JSON-RPC `initialize` request, but Codex launched through
Node's `child_process.spawn()` did not. On Linux, the Node/libuv stdio handles
observed at the Codex parent were Unix socketpair endpoints. The fixture
started but received no request; the direct Docker invocation used a kernel
pipe and returned the expected response.

The Linux process guardian now bridges all three streams while retaining
process ownership: it reads Node's stdin socket and forwards bytes into a real
anonymous pipe connected to the sandboxed command; stdout and stderr use the
reverse path. This keeps the task's JSON-RPC protocol on stdio and does not
change the sandbox's filesystem/network policy. The bridge is active only for
commands launched inside Avenrail's process-ownership scope (the normal
`runNext` path); standalone native probes and the manual authenticated smoke
must acquire a lease and use `inProcessScope`, just like production execution.

The Docker workflow verifies direct Codex input, direct fixture protocol,
process-supervisor stdin forwarding, Avenrail `startCommand` framing, and the
full ACP filesystem-isolation smoke. It remains a CI-only nested-sandbox
profile with the security limitations described above.

The native Docker probes set `AVENRAIL_TEST_ROOT=/workspace` deliberately. The `/tmp` deny rule is intended to prevent writes outside the task's explicitly granted workspace; placing the test workspace itself under `/tmp` would correctly be rejected. Production workers should likewise mount the project at an explicit workspace path (for example `/workspace/project`) and keep task state outside the writable project tree.
