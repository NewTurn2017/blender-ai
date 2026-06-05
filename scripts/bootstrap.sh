#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

need_cmd() {
  command -v "$1" >/dev/null 2>&1
}

install_homebrew() {
  if need_cmd brew; then
    return
  fi
  echo "Homebrew를 설치합니다. macOS 관리자 암호가 필요할 수 있습니다."
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
  if [ -x /opt/homebrew/bin/brew ]; then
    eval "$(/opt/homebrew/bin/brew shellenv)"
  elif [ -x /usr/local/bin/brew ]; then
    eval "$(/usr/local/bin/brew shellenv)"
  fi
}

if [ "$(uname -s)" != "Darwin" ]; then
  echo "이 스크립트는 macOS용입니다. Windows는 scripts/bootstrap.ps1을 사용하세요." >&2
  exit 1
fi

if ! xcode-select -p >/dev/null 2>&1; then
  echo "Xcode Command Line Tools 설치 창을 엽니다. 설치 완료 후 다시 실행하세요."
  xcode-select --install || true
  exit 1
fi

install_homebrew

brew update
brew install git bun uv node

if ! command -v blender >/dev/null 2>&1; then
  echo "Blender가 없으면 Homebrew cask로 설치합니다."
  brew install --cask blender || true
fi

bun install

cat <<'MSG'

설치 완료.

다음 단계:
  1) GitHub MCP용 PAT를 만들고 환경 변수로 설정
     export GITHUB_PERSONAL_ACCESS_TOKEN=ghp_...

  2) MCP 클라이언트 설정 파일 생성
     bun run mcp:config

  3) 웹 UI/API 동시 실행
     bun run dev

MSG
