import { mergeProcessEnv } from "./env"

type DevServerOptions = {
  readonly host: string
  readonly apiPort: number
  readonly uiPort: number
  readonly mcpUrl?: string
}

type ManagedProcess = {
  readonly name: string
  readonly process: Bun.Subprocess
}

const DEFAULT_HOST = "127.0.0.1"
const DEFAULT_API_PORT = 8787
const DEFAULT_UI_PORT = 5173

const options = parseOptions(process.argv.slice(2))
const env = buildChildEnv(options)
const children: ManagedProcess[] = []
let shuttingDown = false

console.log(`Blender AI dev servers`)
console.log(`  API: http://${options.host}:${options.apiPort}`)
console.log(`  UI : http://${options.host}:${options.uiPort}`)
console.log(`  MCP: ${env["BLENDER_MCP_SERVER_URL"] ?? "not configured"}`)

children.push(startProcess("api", [process.execPath, "src/nodeServer.ts"], env))
children.push(startProcess("ui", [process.execPath, "run", "vite", "--host", options.host, "--port", String(options.uiPort)], env))

void waitForReadiness(options)

for (const child of children) {
  void child.process.exited.then((code) => {
    if (!shuttingDown) {
      console.error(`[${child.name}] exited with code ${code}`)
      shutdown(code === 0 ? 0 : code)
    }
  })
}

process.on("SIGINT", () => shutdown(0))
process.on("SIGTERM", () => shutdown(0))

await Promise.all(children.map((child) => child.process.exited))

function parseOptions(args: readonly string[]): DevServerOptions {
  const mcpUrl = getStringOption(args, "mcp-url")
  return {
    host: getStringOption(args, "host") ?? process.env["HOST"] ?? DEFAULT_HOST,
    apiPort: getNumberOption(args, "api-port") ?? Number(process.env["PORT"] ?? DEFAULT_API_PORT),
    uiPort: getNumberOption(args, "ui-port") ?? Number(process.env["UI_PORT"] ?? DEFAULT_UI_PORT),
    ...(mcpUrl ? { mcpUrl } : {}),
  }
}

function buildChildEnv(serverOptions: DevServerOptions): Record<string, string> {
  const next = mergeProcessEnv()
  next["HOST"] = serverOptions.host
  next["PORT"] = String(serverOptions.apiPort)
  if (serverOptions.mcpUrl) {
    next["BLENDER_MCP_SERVER_URL"] = serverOptions.mcpUrl
  }
  return next
}

function startProcess(name: string, command: readonly string[], childEnv: Record<string, string>): ManagedProcess {
  const child = Bun.spawn([...command], {
    cwd: process.cwd(),
    env: childEnv,
    stdout: "pipe",
    stderr: "pipe",
  })
  pipeWithPrefix(name, child.stdout, false)
  pipeWithPrefix(name, child.stderr, true)
  return { name, process: child }
}

function pipeWithPrefix(name: string, stream: ReadableStream<Uint8Array> | null, error: boolean): void {
  if (!stream) {
    return
  }
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ""

  void (async () => {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ""
      for (const line of lines) {
        if (line) {
          writePrefixedLine(name, line, error)
        }
      }
    }
    if (buffer) {
      writePrefixedLine(name, buffer, error)
    }
  })()
}

function writePrefixedLine(name: string, line: string, error: boolean): void {
  const text = `[${name}] ${line}`
  if (error) {
    console.error(text)
  } else {
    console.log(text)
  }
}

async function waitForReadiness(serverOptions: DevServerOptions): Promise<void> {
  const apiReady = await waitForUrl(`http://${serverOptions.host}:${serverOptions.apiPort}/api/health`)
  console.log(apiReady ? `[ready] API server is ready` : `[ready] API server did not become ready in time`)
  const uiReady = await waitForUrl(`http://${serverOptions.host}:${serverOptions.uiPort}/`)
  console.log(uiReady ? `[ready] Vite UI is ready` : `[ready] Vite UI did not become ready in time`)
}

async function waitForUrl(url: string): Promise<boolean> {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(800) })
      if (response.ok) {
        return true
      }
    } catch {
      // keep polling until deadline
    }
    await Bun.sleep(300)
  }
  return false
}

function shutdown(code: number): void {
  shuttingDown = true
  for (const child of children) {
    child.process.kill("SIGTERM")
  }
  setTimeout(() => {
    for (const child of children) {
      child.process.kill("SIGKILL")
    }
    process.exit(code)
  }, 1_500).unref()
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

function getNumberOption(args: readonly string[], name: string): number | undefined {
  const raw = getStringOption(args, name)
  if (!raw) {
    return undefined
  }
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0 || value > 65_535) {
    throw new Error(`Invalid --${name}: ${raw}`)
  }
  return value
}
