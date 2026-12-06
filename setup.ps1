$ErrorActionPreference = 'Stop'
$RepoDirectory = Join-Path $env:USERPROFILE 'slack-sidebrowser'
$repoUrl = 'https://github.com/zunaidhasan/slack-sidebrowser.git'
if (-not (Get-Command git.exe -ErrorAction SilentlyContinue)) { throw 'Install Git for Windows, then retry.' }
if (Test-Path "$RepoDirectory\.git") {
  $origin = (& git.exe -C $RepoDirectory remote get-url origin).Trim()
  if ($LASTEXITCODE -or $origin -notin @($repoUrl, $repoUrl.TrimEnd('.git'))) { throw "Unexpected Git origin: $origin" }
  & git.exe -C $RepoDirectory pull --ff-only origin main
} elseif (Test-Path $RepoDirectory) { throw "Not a Git checkout: $RepoDirectory" }
else { & git.exe clone --depth 1 $repoUrl $RepoDirectory }
if ($LASTEXITCODE) { throw 'Git sync failed. Check your connection and local changes.' }
& "$RepoDirectory\sb.cmd" install
if ($LASTEXITCODE) { throw "Install failed with exit code $LASTEXITCODE." }
