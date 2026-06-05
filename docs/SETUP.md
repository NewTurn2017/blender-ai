# Blender AI 전체 세팅 가이드

목표: 아무것도 설치되지 않은 Windows/Mac에서 퍼블릭 레포지토리 하나로 Blender AI 웹 UI, Blender MCP, GitHub MCP 설정을 순서대로 완료합니다.

## 0. 준비물

- GitHub 계정
- GitHub Personal Access Token(PAT): GitHub MCP가 필요합니다.
  - 권장 scope: `repo`, `read:user`, `read:org`.
  - 조직/사내 정책에 따라 필요한 최소 권한만 부여하세요.
- Blender를 실행할 수 있는 PC.

## 1. 레포 받기

Git이 이미 있으면:

```bash
git clone <PUBLIC_REPO_URL> blender-ai
cd blender-ai
```

Git도 없다면 GitHub의 **Code → Download ZIP** 으로 받은 뒤 압축을 풀고 터미널에서 해당 폴더로 이동합니다. 이후 bootstrap이 Git을 설치합니다.

## 2. 한 번에 필수 도구 설치

### macOS

```bash
./scripts/bootstrap.sh
```

설치/확인 항목:

- Xcode Command Line Tools
- Homebrew
- Git
- Bun
- uv
- Node.js LTS
- Blender
- `web` 의존성

### Windows PowerShell

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
.\scripts\bootstrap.ps1
```

설치/확인 항목:

- Git
- Bun
- uv
- Node.js LTS
- Blender
- `web` 의존성

설치 직후 PATH 갱신이 필요하면 새 터미널을 열어 이어서 진행하세요.

## 3. GitHub MCP 토큰 설정

GitHub → Settings → Developer settings → Personal access tokens에서 토큰을 만듭니다.

macOS:

```bash
export GITHUB_PERSONAL_ACCESS_TOKEN=ghp_...
```

Windows PowerShell:

```powershell
$env:GITHUB_PERSONAL_ACCESS_TOKEN='ghp_...'
```

## 4. MCP 클라이언트 설정 생성

```bash
bun run mcp:config
```

생성 결과:

```text
config/mcp-servers.local.json
```

포함 서버:

- `blender`: 이 레포의 `blender-mcp` 소스를 `uvx --from ./blender-mcp blender-mcp` 형태로 실행합니다.
- `github`: `npx -y @modelcontextprotocol/server-github` 로 GitHub MCP를 실행합니다.

Claude Desktop 설정 파일에 바로 병합하려면:

```bash
bun run mcp:config -- --write-claude
```

수동으로 Cursor/Claude/다른 MCP 클라이언트에 붙일 때는 `config/mcp-servers.local.json` 내용을 해당 클라이언트의 MCP 설정에 복사합니다.

## 5. Blender add-on 설치

1. Blender 실행
2. `Edit → Preferences → Add-ons → Install...`
3. 이 레포의 `blender-mcp/addon.py` 선택
4. Add-on 목록에서 `Blender MCP` 활성화
5. 3D View 오른쪽 Sidebar에서 BlenderMCP 패널을 열고 서버 시작
6. 기본 포트는 `9876`입니다.

## 6. 웹 UI/API 동시 실행

```bash
bun run dev
```

열리는 주소:

- UI: `http://127.0.0.1:5173`
- API: `http://127.0.0.1:8787`

포트 변경:

```bash
bun run dev -- --api-port=8787 --ui-port=5173 --host=127.0.0.1
```

## 7. Blender MCP HTTP endpoint 연결

웹 UI의 LED는 `BLENDER_MCP_SERVER_URL` 로 MCP endpoint를 확인합니다.

```bash
bun run mcp:connect http://127.0.0.1:3333/mcp
bun run mcp:check
```

`mcp:connect` 는 `web/.env.local`에 URL을 저장합니다.

> 참고: `blender-mcp` 자체는 MCP stdio 서버와 Blender add-on 소켓을 사용합니다. 웹 UI의 `BLENDER_MCP_SERVER_URL`은 HTTP/SSE 형태 MCP endpoint를 사용하는 경우 LED 상태 표시용으로 연결합니다. stdio MCP 클라이언트 설정은 `config/mcp-servers.local.json`을 사용하세요.

## 8. 실행 순서 요약

1. 레포 clone 또는 ZIP 다운로드
2. `scripts/bootstrap.sh` 또는 `scripts/bootstrap.ps1`
3. GitHub PAT 환경 변수 설정
4. `bun run mcp:config`
5. Blender add-on 설치 및 시작
6. MCP 클라이언트에 `config/mcp-servers.local.json` 등록
7. `bun run dev`
8. 브라우저에서 `http://127.0.0.1:5173`

## 문제 해결

### `bun`/`uv`/`node` 명령을 못 찾는 경우

설치 직후 새 터미널을 열어 PATH를 다시 로드하세요.

### GitHub MCP가 인증 실패하는 경우

`GITHUB_PERSONAL_ACCESS_TOKEN` 값과 PAT 권한을 확인하세요.

### Blender MCP가 연결되지 않는 경우

- Blender add-on이 활성화되어 있는지 확인
- BlenderMCP 패널에서 서버가 시작되어 있는지 확인
- `BLENDER_HOST=localhost`, `BLENDER_PORT=9876` 값이 `config/mcp-servers.local.json`과 일치하는지 확인

### 웹 LED가 MCP 미설정으로 보이는 경우

```bash
bun run mcp:connect http://127.0.0.1:3333/mcp
bun run mcp:check
```

HTTP MCP endpoint를 쓰지 않는 stdio-only 구성에서는 웹 LED가 미설정으로 보여도 Claude/Cursor의 stdio MCP는 별도로 동작할 수 있습니다.
