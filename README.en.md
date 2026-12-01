<div align="center">

<h1>Avenrail</h1>

<p><a href="README.md" lang="zh-CN">简体中文</a> · <strong>English</strong></p>

<p><strong>Ship AI-written code with the evidence that it meets your requirements.</strong></p>

<p>Give Avenrail a task, choose your coding CLI, and run it locally or in a container.<br/>
The delivery includes the source, the checks that ran against it, and a report you can review.</p>

<p><a href="#quick-start">Quick start</a> · <a href="#four-clis-one-deepseek-key">Docker + DeepSeek</a> · <a href="docs/configuration.md">Configuration (中文)</a> · <a href="docs/architecture.md">Architecture (中文)</a></p>

</div>

**Copyright and licensing.** Original Avenrail code is proprietary. Any deployment (including internal, test, and production deployments) and any commercial use require prior written authorization from the applicable rights holder. The Moby-derived seccomp configuration is licensed under Apache 2.0. [Full proprietary terms](LICENSE) · [Moby configuration license](runtime/moby-profiles.LICENSE)

## What does a delivery look like?

One Docker run had a seven-byte acceptance criterion: create `routing.txt` containing exactly `ROUTED` followed by a newline. Here are the files a reviewer can use to check the result:

```text
delivery-1-1796047947107/
├── source/routing.txt         # Delivered file
├── review.html                # Acceptance results, organized by requirement
├── report.json                # Candidate and verification IDs
└── review/
    ├── contract.json          # Requirements extracted from the request
    ├── plan.json              # Planned checks
    ├── checks/                # Records of individual checks
    └── coverage.json          # Evidence supporting each requirement
```

Running `od -An -tx1 source/routing.txt` in that directory produced `52 4f 55 54 45 44 0a`. The final byte confirms the requested newline. For a web app, Avenrail can start the service, exercise it over HTTP or in a browser, and associate the observations with the source version it checked.

You can replay a check even if someone else ran the task. Set `DELIVERY` to the delivery directory, list its checks, then set `CHECK_ID` to the one you want to run. [Delivery review guide (中文)](docs/configuration.md#review)

```sh
node lib/cli/cli.js replay "$DELIVERY" --list
node lib/cli/cli.js replay "$DELIVERY" --check "$CHECK_ID" --out ./replay-one
```

## Quick start

From the repository root, use Node.js 22 or later, Git, Python 3, and a configured model backend. This example uses a signed-in Codex CLI. On Windows, run the commands inside WSL2. [Platform setup (中文)](docs/platforms.md)

**1. Build and check your environment.**

```sh
npm ci
npm run build
node lib/cli/cli.js version
node lib/cli/cli.js doctor --check-only --executor codex
```

`version` shows the project root and data directory. `doctor --check-only` checks the local dependencies and paths. Its `untested` field lists capabilities that still need a real run.

**2. Run the sample task.** The bundled request asks for a Node.js library exporting `sum(numbers)`. It must return zero for an empty array, preserve the input, and include tests and a usage example. This step calls the model and consumes credits. [Sample request (中文)](examples/sum.md)

```sh
node lib/cli/cli.js run --task examples/sum.md
```

A standard run stores its state under `runtime-data` in the project root. Add `--repo /absolute/project` to use an existing repository as input. Avenrail records the baseline and makes changes in the task workspace.

**3. Inspect the result.** Replace `RUN_ID` with the `id` from the final JSON summary.

```sh
node lib/cli/cli.js inspect RUN_ID --summary
```

On a standard run, `SUCCESS` means the delivery is ready. Follow `delivery` to the files, `review` to the browser-readable report, or `report` to the JSON record. If the run stopped earlier, inspect `phase`, `reason`, and the latest verification record before resuming. [States, recovery, and exit codes (中文)](docs/configuration.md#operations)

## Four CLIs, one DeepSeek key

Build the default image from the repository root. It includes Git, Codex CLI, Claude Code, OpenCode, and CodeBuddy. The build checks each CLI's version as the container user.

```sh
docker build -t avenrail:four-cli -f runtime/Dockerfile .
```

Export `DEEPSEEK_API_KEY` in your shell and set `STATE_DIR` to the absolute path of an existing host directory writable by the container user. The image includes the role policy. This command starts a supervised run using real model calls:

```sh
docker run --rm --cap-drop=ALL --security-opt no-new-privileges \
  -e DEEPSEEK_API_KEY --mount "type=bind,source=${STATE_DIR:?Set an existing state directory},target=/state" \
  avenrail:four-cli run --data-dir /state \
  --role-policy /opt/avenrail/examples/mixed-deepseek.json \
  --prompt 'Create routing.txt containing exactly ROUTED followed by a single newline.'
```

| Role | Primary CLI | Fallback |
|---|---|---|
| `controller` | OpenCode | — |
| `executor` | Codex | CodeBuddy |
| `verifier` | Claude Code | — |
| `reviewer` | CodeBuddy | Claude Code |
| `supervisor` | OpenCode | Codex |

Each role binding specifies a backend and can select its model and API connection. The example uses `deepseek-flash` throughout and disables the independent review requirements. Roles with a fallback can switch bindings under the policy. [Example policy](examples/mixed-deepseek.json) · [Routing and fallback rules (中文)](docs/configuration.md#routing)

## Work on your own repository

| Goal | Arguments after `run` | What to review |
|---|---|---|
| Produce a verified delivery from an existing repository | `--repo /absolute/project --task request.md` | Avenrail records the baseline and works in a task workspace. Open `delivery` after success. |
| Edit a Git working tree directly | `--in-place --repo /absolute/project --task request.md` | Generation ends in `REVIEW_REQUIRED`. Review the patch against the starting state. |
| Use five roles in the same working tree | Add `--five-roles` to the in-place arguments | Inspect the role handoffs and the final patch. |

Task commands run with the operating system permissions of the user who launched the CLI. Avenrail records this as `current-user`. The default applies without `--full-access`. In Docker the default user is `node` (UID 1000), and host file access depends on the mounts and their permissions. [In-place execution (中文)](docs/configuration.md#in-place)

For CI or a separately deployed Avenrail Platform, stream **stderr** for progress and read **stdout** for the final JSON result. The CLI manages the worker and any services started for the task. [CLI and platform responsibilities (中文)](docs/decisions/cli-worker-boundary.md)

## Guides

The detailed guides are in Simplified Chinese.

| Goal | Guide |
|---|---|
| Select backends and models per role and limit model calls | [Role policies](docs/configuration.md#routing) |
| Connect an API or database, or set custom CLI paths | [Model connections](docs/configuration.md#connections) · [Environment](docs/configuration.md#environment) |
| Extend a run's budget or investigate a stalled run | [Budgets](docs/configuration.md#budgets) · [Operations](docs/configuration.md#operations) |
| Export reports, replay checks, or preview a verified service | [Delivery review](docs/configuration.md#review) |
| Deploy a worker on WSL2 or in a container | [Platforms](docs/platforms.md) |

## Source map

| Directory | Responsibility |
|---|---|
| `src/cli/` | Commands, diagnostics, report export, and replay |
| `src/orchestration/` | Task loop, delegation, supervision, workers, and recovery |
| `src/agents/`, `src/backends/` | Role permissions and routing, native CLI adapters, and model connections |
| `src/acceptance/`, `src/verification/` | Requirements, plans, coverage review, check execution, and evidence collection |
| `src/runtime/`, `src/workspace/` | Process ownership, dependencies, managed services, baselines, and candidate workspaces |
| `src/state/`, `src/delivery/` | Run records, checkpoints, usage, source snapshots, patches, and delivery reports |

For development, `npm run dev -- version` runs the CLI from source. `npm test` runs unit and integration tests serially without calling a real model. Native validation is opt-in for each backend and platform. [Development and testing (中文)](docs/development.md)
