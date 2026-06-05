#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const args = process.argv.slice(2)
const dryRun = args.includes("--dry-run")
const writeClaude = args.includes("--write-claude")
const githubToken = getOption("github-token") ?? process.env.GITHUB_PERSONAL_ACCESS_TOKEN ?? "ghp_replace_with_your_token"
const blenderHost = getOption("blender-host") ?? "localhost"
const blenderPort = getOption("blender-port") ?? "9876"
const config = buildConfig({ githubToken, blenderHost, blenderPort })
const localConfigPath = resolve(repoRoot, "config/mcp-servers.local.json")

if (!dryRun) {
  mkdirSync(dirname(localConfigPath), { recursive: true })
  writeFileSync(localConfigPath, `${JSON.stringify(config, null, 2)}\n`, "utf8")
}

console.log(`MCP config ${dryRun ? "preview" : "written"}: ${localConfigPath}`)
console.log(JSON.stringify(maskSecretConfig(config), null, 2))

if (githubToken === "ghp_replace_with_your_token") {
  console.log("\nGitHub MCP를 쓰려면 GITHUB_PERSONAL_ACCESS_TOKEN을 설정하거나 --github-token=... 옵션을 사용하세요.")
}

if (writeClaude) {
  const claudePath = getClaudeDesktopConfigPath()
  if (!claudePath) {
    console.error("이 OS의 Claude Desktop config 경로를 자동으로 찾지 못했습니다.")
    process.exit(1)
  }
  if (!dryRun) {
    writeMergedClaudeConfig(claudePath, config)
  }
  console.log(`Claude Desktop config ${dryRun ? "preview" : "updated"}: ${claudePath}`)
}

function buildConfig(options) {
  return {
    mcpServers: {
      blender: {
        command: "uvx",
        args: ["--from", resolve(repoRoot, "blender-mcp"), "blender-mcp"],
        env: {
          BLENDER_HOST: options.blenderHost,
          BLENDER_PORT: options.blenderPort,
        },
      },
      github: {
        command: process.platform === "win32" ? "npx.cmd" : "npx",
        args: ["-y", "@modelcontextprotocol/server-github"],
        env: {
          GITHUB_PERSONAL_ACCESS_TOKEN: options.githubToken,
        },
      },
    },
  }
}

function maskSecretConfig(config) {
  return {
    ...config,
    mcpServers: {
      ...config.mcpServers,
      github: {
        ...config.mcpServers.github,
        env: {
          ...config.mcpServers.github.env,
          GITHUB_PERSONAL_ACCESS_TOKEN: maskToken(config.mcpServers.github.env.GITHUB_PERSONAL_ACCESS_TOKEN),
        },
      },
    },
  }
}

function maskToken(token) {
  if (!token || token === "ghp_replace_with_your_token") {
    return token
  }
  return "<set>"
}

function writeMergedClaudeConfig(path, nextConfig) {
  mkdirSync(dirname(path), { recursive: true })
  const current = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {}
  const merged = {
    ...current,
    mcpServers: {
      ...(current.mcpServers ?? {}),
      ...nextConfig.mcpServers,
    },
  }
  writeFileSync(path, `${JSON.stringify(merged, null, 2)}\n`, "utf8")
}

function getClaudeDesktopConfigPath() {
  if (process.platform === "darwin") {
    return resolve(process.env.HOME ?? "", "Library/Application Support/Claude/claude_desktop_config.json")
  }
  if (process.platform === "win32") {
    const appData = process.env.APPDATA
    return appData ? resolve(appData, "Claude/claude_desktop_config.json") : null
  }
  return null
}

function getOption(name) {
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
