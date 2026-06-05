import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

const DEFAULT_ENV_FILES = ["../.env", "../.env.local", ".env", ".env.local"] as const

export function loadEnvFiles(cwd = process.cwd(), files: readonly string[] = DEFAULT_ENV_FILES): Record<string, string> {
  const env: Record<string, string> = {}
  for (const file of files) {
    const path = resolve(cwd, file)
    if (!existsSync(path)) {
      continue
    }
    Object.assign(env, parseEnvFile(readFileSync(path, "utf8")))
  }
  return env
}

export function mergeProcessEnv(fileEnv: Record<string, string> = loadEnvFiles()): Record<string, string> {
  const env: Record<string, string> = { ...fileEnv }
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") {
      env[key] = value
    }
  }
  return env
}

export function setEnvFileValue(path: string, key: string, value: string): void {
  const existing = existsSync(path) ? readFileSync(path, "utf8") : ""
  const lines = existing ? existing.split(/\r?\n/) : []
  const nextLine = `${key}=${quoteEnvValue(value)}`
  let replaced = false
  const next = lines.map((line) => {
    const parsedKey = getEnvLineKey(line)
    if (parsedKey !== key) {
      return line
    }
    replaced = true
    return nextLine
  })

  if (!replaced) {
    if (next.length > 0 && next[next.length - 1] !== "") {
      next.push("")
    }
    next.push(nextLine)
  }

  writeFileSync(path, `${next.join("\n").replace(/\n+$/, "")}\n`, "utf8")
}

function parseEnvFile(content: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith("#")) {
      continue
    }
    const parsedKey = getEnvLineKey(line)
    if (!parsedKey) {
      continue
    }
    const equalsIndex = line.indexOf("=")
    env[parsedKey] = unquoteEnvValue(line.slice(equalsIndex + 1).trim())
  }
  return env
}

function getEnvLineKey(line: string): string | null {
  const normalized = line.trim().replace(/^export\s+/, "")
  const equalsIndex = normalized.indexOf("=")
  if (equalsIndex <= 0) {
    return null
  }
  const key = normalized.slice(0, equalsIndex).trim()
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? key : null
}

function unquoteEnvValue(value: string): string {
  const hashIndex = value.search(/\s+#/)
  const withoutComment = hashIndex >= 0 ? value.slice(0, hashIndex).trimEnd() : value
  if (withoutComment.startsWith('"') && withoutComment.endsWith('"')) {
    return withoutComment.slice(1, -1).replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\")
  }
  if (withoutComment.startsWith("'") && withoutComment.endsWith("'")) {
    return withoutComment.slice(1, -1)
  }
  return withoutComment
}

function quoteEnvValue(value: string): string {
  if (/^[A-Za-z0-9_./:@-]+$/.test(value)) {
    return value
  }
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`
}
