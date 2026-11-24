param(
  [string]$Image = 'avenrail:local',
  [string]$StateVolume = 'avenrail-state',
  [string]$AuthVolume = 'avenrail-codex-auth',
  [string]$ProjectPath,
  [string]$TaskFile,
  [Parameter(ValueFromRemainingArguments = $true)][string[]]$CliArgs
)
$ErrorActionPreference = 'Stop'
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw 'Install Docker Desktop and select Linux containers first.' }
$seccomp = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../runtime/docker-seccomp.json')).Path
$dockerArgs = @(
  'run', '--rm', '--init',
  '--cap-drop', 'ALL',
  '--security-opt', 'no-new-privileges',
  '--security-opt', "seccomp=$seccomp",
  '--mount', "type=volume,source=$StateVolume,target=/state",
  '--mount', "type=volume,source=$AuthVolume,target=/home/node/.codex"
)
if ($ProjectPath) {
  $resolved = (Resolve-Path -LiteralPath $ProjectPath).Path
  if ($resolved.Contains(',')) { throw 'Project path must not contain a comma.' }
  $dockerArgs += @('--mount', "type=bind,source=$resolved,target=/input,readonly")
}
if ($TaskFile) {
  $resolved = (Resolve-Path -LiteralPath $TaskFile).Path
  if ($resolved.Contains(',')) { throw 'Task path must not contain a comma.' }
  $dockerArgs += @('--mount', "type=bind,source=$resolved,target=/request/task.md,readonly")
}
if (-not $CliArgs) { $CliArgs = @('--help') }
$dockerArgs += @($Image) + $CliArgs + @('--data-dir', '/state')
if ($ProjectPath) { $dockerArgs += @('--repo', '/input') }
if ($TaskFile) { $dockerArgs += @('--task', '/request/task.md') }
& docker @dockerArgs
exit $LASTEXITCODE
