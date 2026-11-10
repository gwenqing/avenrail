#!/usr/bin/env bash
set -euo pipefail
if [[ "$(uname -s)" != Linux ]]; then
  echo 'Run this script inside Ubuntu/WSL2, not macOS or PowerShell.' >&2
  exit 3
fi
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
case "$PWD" in /mnt/[a-z]/*|/tmp/*) echo 'Copy the source to ~/avenrail in the Linux filesystem first.' >&2; exit 3;; esac
sudo apt-get -o Acquire::Retries=3 update
sudo apt-get -o Acquire::Retries=3 -o DPkg::Lock::Timeout=120 install -y python3 git lsof procps ca-certificates curl xz-utils build-essential
if ! command -v node >/dev/null || ! node -e 'process.exit(process.platform === "linux" && Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'; then
  case "$(uname -m)" in x86_64) arch=x64;; aarch64) arch=arm64;; *) echo 'Install a native Node.js 22+ for this architecture.' >&2; exit 3;; esac
  version=v22.22.2
  archive="node-${version}-linux-${arch}.tar.xz"
  stage=$(mktemp -d)
  trap 'rm -r -- "$stage"' EXIT
  curl -fsSL --retry 2 "https://nodejs.org/dist/${version}/${archive}" -o "$stage/$archive"
  curl -fsSL --retry 2 "https://nodejs.org/dist/${version}/SHASUMS256.txt" -o "$stage/SHASUMS256.txt"
  (cd "$stage"; awk -v file="$archive" '$2 == file { print; found=1 } END { if (!found) exit 1 }' SHASUMS256.txt | sha256sum --check -)
  mkdir -p "$HOME/.local/share"
  tar -xJf "$stage/$archive" -C "$HOME/.local/share"
  export PATH="$HOME/.local/share/node-${version}-linux-${arch}/bin:$PATH"
  pathline="export PATH=\"\$HOME/.local/share/node-${version}-linux-${arch}/bin:\$PATH\""
  touch "$HOME/.profile"
  if ! grep -Fqx "$pathline" "$HOME/.profile"; then printf '\n%s\n' "$pathline" >> "$HOME/.profile"; fi
fi
npm ci
npm run build
export PATH="$HOME/.local/bin:$PATH"
touch "$HOME/.profile"
pathline='export PATH="$HOME/.local/bin:$PATH"'
if ! grep -Fqx "$pathline" "$HOME/.profile"; then printf '\n%s\n' "$pathline" >> "$HOME/.profile"; fi
npm install --global --prefix "$HOME/.local" @openai/codex@0.163.0
node scripts/setup-linux-apparmor.mjs
npm run check:platform
printf '\nChecking actual filesystem isolation (no model calls).\n'
node --import tsx tests/native/isolation-native-smoke.ts "$HOME/avenrail-checks/setup-isolation-$(date +%s)"
printf '\nSetup complete. Reopen the Ubuntu terminal, then run: codex login; npm test\n'
