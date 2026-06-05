#Requires -Version 5.1
$ErrorActionPreference = "Stop"

$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $Root

function Test-Command($Name) {
  return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

function Install-WingetPackage($Id, $Name) {
  if (-not (Test-Command winget)) {
    throw "winget이 없습니다. Microsoft App Installer를 먼저 설치하거나 Microsoft Store에서 winget을 활성화하세요."
  }
  Write-Host "Installing $Name..."
  winget install --id $Id --exact --silent --accept-source-agreements --accept-package-agreements
}

if (-not (Test-Command git)) {
  Install-WingetPackage "Git.Git" "Git"
}

if (-not (Test-Command bun)) {
  Install-WingetPackage "Oven-sh.Bun" "Bun"
}

if (-not (Test-Command uv)) {
  Install-WingetPackage "astral-sh.uv" "uv"
}

if (-not (Test-Command node)) {
  Install-WingetPackage "OpenJS.NodeJS.LTS" "Node.js LTS"
}

if (-not (Test-Command blender)) {
  Install-WingetPackage "BlenderFoundation.Blender" "Blender"
}

bun install

Write-Host ""
Write-Host "설치 완료. 새 터미널을 열어 PATH를 갱신한 뒤 아래를 실행하세요."
Write-Host "  `$env:GITHUB_PERSONAL_ACCESS_TOKEN='ghp_...'"
Write-Host "  bun run mcp:config"
Write-Host "  bun run dev"
