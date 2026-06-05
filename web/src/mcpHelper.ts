import { resolve } from "node:path"

import { loadEnvFiles, mergeProcessEnv, setEnvFileValue } from "./env"
import { buildMcpConnectionStatus, type ServerEnv } from "./server"

type HelperOptions = {
  readonly action: "check" | "connect" | "help"
  readonly mcpUrl?: string
  readonly apiUrl: string
  readonly uiUrl: string
  readonly strict: boolean
}

const DEFAULT_API_URL = "http://127.0.0.1:8787"
const DEFAULT_UI_URL = "http://127.0.0.1:5173"

const options = parseOptions(process.argv.slice(2))

if (options.action === "help") {
  printHelp()
  process.exit(0)
}

if (options.action === "connect") {
  if (!options.mcpUrl) {
    console.error("MCP URL이 필요합니다. 예: bun run mcp:connect http://127.0.0.1:3333/mcp")
    process.exit(1)
  }
  const envPath = resolve(process.cwd(), ".env.local")
  setEnvFileValue(envPath, "BLENDER_MCP_SERVER_URL", options.mcpUrl)
  console.log(`.env.local에 BLENDER_MCP_SERVER_URL 저장: ${options.mcpUrl}`)
}

const result = await runCheck(options)
if (options.strict && !result.ok) {
  process.exit(1)
}

async function runCheck(helperOptions: HelperOptions): Promise<{ readonly ok: boolean }> {
  const env = buildServerEnv(helperOptions)
  console.log("Blender AI 연결 점검")
  console.log(`  API: ${helperOptions.apiUrl}`)
  console.log(`  UI : ${helperOptions.uiUrl}`)
  console.log(`  MCP: ${env.BLENDER_MCP_SERVER_URL ?? "not configured"}`)

  const api = await probeHttp(`${helperOptions.apiUrl}/api/health`)
  printProbe("API 서버", api)

  const ui = await probeHttp(helperOptions.uiUrl)
  printProbe("Vite UI", ui)

  const mcp = await buildMcpConnectionStatus(env)
  console.log(`  MCP 설정: ${mcp.configured ? "있음" : "없음"}`)
  console.log(`  MCP 연결: ${mcp.ok ? "OK" : "확인 필요"}`)
  console.log(`  MCP 상세: ${mcp.detail}`)

  if (!mcp.configured) {
    console.log("  연결 도움: bun run mcp:connect http://127.0.0.1:3333/mcp")
  } else if (!mcp.ok) {
    console.log("  연결 도움: Blender MCP endpoint가 실행 중인지, URL path에 /mcp가 포함되는지 확인하세요.")
  }

  return { ok: api.ok && ui.ok && mcp.ok }
}

function buildServerEnv(helperOptions: HelperOptions): ServerEnv {
  const env = mergeProcessEnv(loadEnvFiles())
  if (helperOptions.mcpUrl) {
    env["BLENDER_MCP_SERVER_URL"] = helperOptions.mcpUrl
  }
  return {
    ...(env["BLENDER_MCP_SERVER_URL"] ? { BLENDER_MCP_SERVER_URL: env["BLENDER_MCP_SERVER_URL"] } : {}),
  }
}

async function probeHttp(url: string): Promise<{ readonly ok: boolean; readonly detail: string }> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1_500) })
    return {
      ok: response.ok,
      detail: `HTTP ${response.status}`,
    }
  } catch (error) {
    return {
      ok: false,
      detail: error instanceof Error ? error.message : "응답 없음",
    }
  }
}

function printProbe(label: string, probe: { readonly ok: boolean; readonly detail: string }): void {
  console.log(`  ${label}: ${probe.ok ? "OK" : "오프라인"} (${probe.detail})`)
}

function parseOptions(args: readonly string[]): HelperOptions {
  const action = parseAction(args[0])
  const positionalUrl = action === "connect" ? getPositionalUrl(args) : undefined
  const mcpUrl = getStringOption(args, "mcp-url") ?? positionalUrl
  return {
    action,
    ...(mcpUrl ? { mcpUrl } : {}),
    apiUrl: stripTrailingSlash(getStringOption(args, "api-url") ?? DEFAULT_API_URL),
    uiUrl: stripTrailingSlash(getStringOption(args, "ui-url") ?? DEFAULT_UI_URL),
    strict: args.includes("--strict"),
  }
}

function parseAction(raw: string | undefined): HelperOptions["action"] {
  if (!raw || raw === "check") {
    return "check"
  }
  if (raw === "connect" || raw === "help") {
    return raw
  }
  if (raw === "--help" || raw === "-h") {
    return "help"
  }
  throw new Error(`Unknown mcp helper action: ${raw}`)
}

function getPositionalUrl(args: readonly string[]): string | undefined {
  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index]
    const previous = args[index - 1]
    if (!arg || arg.startsWith("--") || previous?.startsWith("--")) {
      continue
    }
    return arg
  }
  return undefined
}

function getStringOption(args: readonly string[], name: string): string | undefined {
  const prefix = `--${name}=`
  const inline = args.find((arg) => arg.startsWith(prefix))
  if (inline) {
    return inline.slice(prefix.length)
  }
  const index = args.indexOf(`--${name}`)
  if (index >= 0) {
    return args[index + 1]
  }
  return undefined
}

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "")
}

function printHelp(): void {
  console.log([
    "Blender AI MCP helper",
    "",
    "Commands:",
    "  bun run mcp:check",
    "  bun run mcp:connect http://127.0.0.1:3333/mcp",
    "",
    "Options:",
    "  --mcp-url=<url>   저장 없이 특정 MCP URL을 점검",
    "  --api-url=<url>   API 서버 URL override",
    "  --ui-url=<url>    Vite UI URL override",
    "  --strict          API/UI/MCP 중 하나라도 실패하면 exit 1",
  ].join("\n"))
}
