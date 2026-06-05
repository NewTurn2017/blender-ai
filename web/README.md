# Blender AI Web UI

로컬 브라우저에서 **Blender AI** 모델링 워크플로우를 실행하는 최소 UI입니다. 화면에는 Blender AI 타이틀, 두근대는 파형, 서버/MCP LED 상태, 중앙 모델링 입력 영역만 둡니다. 음성 입력은 제거했고, 이미지는 입력 영역에 드래그 앤 드롭하거나 파일 버튼으로 첨부합니다.

## 기본 흐름

1. 중앙 입력 영역에 대략적인 모델 요청을 작성합니다.
2. 선택적으로 레퍼런스 이미지를 드래그 앤 드롭합니다.
3. `작업 계획 생성`이 전문 Blender 시스템 프롬프트와 이미지 레퍼런스를 반영한 실행 계획을 만듭니다.
4. `Blender 실행`이 승인된 계획만 로컬 Blender/MCP 커넥터로 전달합니다.

`/api/mcp/status`는 로컬 API 서버와 `BLENDER_MCP_SERVER_URL` 연결 상태를 LED UI에 표시합니다.

계획 결과는 Markdown 문서로 렌더링되며, 상단 배지는 UI에서 직접 수정할 수 있습니다. 기존 계획이 있는 상태에서 모델링 요청을 바꾸면 `수정 계획 재생성` 버튼이 나타나고, 이전 Markdown 계획을 포함해 다시 플래닝합니다. 계획 생성/실행 중에는 요청, 모델 호출, 서버 전송, Blender MCP 전송 과정을 스트림 카드로 표시합니다.

## AI 계획 생성

`작업 계획 생성`은 서버의 `OPENAI_API_KEY`로 OpenAI API를 호출해 이미지와 요청을 분석합니다. 권장 위치는 레포 루트 `.env.local`입니다.

```bash
cp .env.example .env.local
# OPENAI_API_KEY=sk_...
# OPENAI_MODEL=gpt-5.5
# OPENAI_MODEL_FALLBACKS=gpt-4.1,gpt-4o
```

## 실행

```bash
# repo root
bun install

# 한 터미널에서 로컬 API 서버(8787)와 Vite UI(5173)를 동시에 실행
bun run dev

# 필요하면 포트/호스트/MCP URL override
bun run --cwd web dev:all -- --api-port=8787 --ui-port=5173 --host=127.0.0.1 --mcp-url=http://127.0.0.1:3333/mcp

# 개별 실행도 유지
bun run --cwd web server
bun run --cwd web dev:ui
```

브라우저에서 `http://127.0.0.1:5173`을 엽니다.

## 로컬 API

### `POST /api/modeling-plan`

채팅 요청과 이미지 메타데이터/브라우저 이미지 데이터를 받아 전문 Blender 시스템 프롬프트가 포함된 실행 전 계획을 반환합니다.

```bash
curl -s -X POST http://127.0.0.1:8787/api/modeling-plan \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"이미지처럼 둥근 나무 의자 만들어줘","image":{"name":"chair.png","type":"image/png","size":1234,"dataUrl":"data:image/png;base64,..."}}'
```

### `GET /api/mcp/status`

서버와 MCP endpoint 연결 상태를 UI LED용 JSON으로 반환합니다. `BLENDER_MCP_SERVER_URL`이 없으면 MCP는 `configured:false`로 표시됩니다.

연결 도우미:

```bash
# 현재 API/UI/MCP 상태 점검
bun run mcp:check

# MCP URL을 web/.env.local에 저장하고 즉시 점검
bun run mcp:connect http://127.0.0.1:3333/mcp
```

### `POST /api/local-connector/execute`

승인된 계획만 Blender MCP add-on socket으로 실행합니다. 서버는 `/api/modeling-plan`이 발급한 plan id와 원본 steps를 기억하고, 임의 `approved:true` 또는 변조된 steps를 거부합니다. 잘못된 payload, 미승인 payload, 알 수 없는 plan id는 400 JSON 오류를 반환합니다.

```bash
# 1) 먼저 /api/modeling-plan 응답의 plan.id / plan.steps를 받습니다.
# 2) 그 값을 그대로 사용해 승인 실행을 호출합니다.
curl -s -X POST http://127.0.0.1:8787/api/local-connector/execute \
  -H 'Content-Type: application/json' \
  -d '{"approved":true,"planId":"<generated-plan-id>","steps":["<generated-step>"]}'
```

실행 단계에서는 AI가 승인된 계획을 Blender Python으로 변환하고, `config/mcp-servers.local.json`의 `BLENDER_HOST`/`BLENDER_PORT`로 Blender add-on socket에 `execute_code`를 전송합니다. Blender에서 add-on 서버가 실행 중이어야 실제 장면이 바뀝니다.

## 전체 설치

새 Windows/Mac에서 시작하는 전체 설치 순서는 루트 문서 [`../docs/SETUP.md`](../docs/SETUP.md)를 따르세요. GitHub MCP와 Blender MCP 클라이언트 설정은 루트의 `bun run mcp:config`가 생성합니다.

## 검증

```bash
bun run test
bun run lint
bun run build
bun run test:e2e
```

무키/무비용 수동 확인:

```bash
curl -i -X POST http://127.0.0.1:8787/api/local-connector/execute \
  -H 'Content-Type: application/json' \
  -d '{}'

curl -i http://127.0.0.1:8787/api/mcp/status

curl -i -X POST http://127.0.0.1:8787/api/modeling-plan \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"이미지처럼 의자 만들어줘","image":{"name":"chair.png","type":"image/png","size":10}}'
```
