# JARVIS setup for Windows (PowerShell 5+). Run from the repository root:
#   powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

function Need($cmd, $hint) {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { Write-Host "Missing: $cmd. $hint" -ForegroundColor Red; exit 1 }
}

Need node "Install Node.js 22 LTS or newer from https://nodejs.org (or: winget install OpenJS.NodeJS.LTS)"

if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
  Write-Host "Enabling pnpm via corepack..." -ForegroundColor Cyan
  corepack enable
  if ($LASTEXITCODE -ne 0) { npm install -g pnpm; if ($LASTEXITCODE -ne 0) { exit 1 } }
}

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  Write-Host "Docker not found. It is recommended for the database and sandboxed code execution:" -ForegroundColor Yellow
  Write-Host "  winget install Docker.DockerDesktop   (then start Docker Desktop and re-run this script)" -ForegroundColor Yellow
}

Write-Host "Installing dependencies..." -ForegroundColor Cyan
pnpm install
if ($LASTEXITCODE -ne 0) { exit 1 }

node scripts/setup.mjs
exit $LASTEXITCODE
