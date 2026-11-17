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
- only explicit capability additions needed to exercise Bubblewrap;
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
  --security-opt seccomp=unconfined --security-opt apparmor=unconfined \
  --workdir /opt/avenrail --entrypoint node avenrail-acp:ci \
  --import tsx tests/native/acp-smoke.ts
```

Do **not** claim live Codex/Claude model access, API authentication,
container recovery across restart, or end-to-end task delivery from this
no-model smoke. Those require separate on-host, explicit tests and evidence.
