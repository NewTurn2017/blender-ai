import { existsSync, readFileSync } from "node:fs"
import { createConnection } from "node:net"
import { resolve } from "node:path"
import { mergeProcessEnv } from "./env"


import { serve } from "@hono/node-server"
import { Hono } from "hono"

export type ServerEnv = {
  readonly BLENDER_MCP_SERVER_URL?: string | undefined
  readonly OPENAI_API_KEY?: string | undefined
  readonly OPENAI_MODEL?: string | undefined
  readonly OPENAI_MODEL_FALLBACKS?: string | undefined
  readonly OPENAI_REASONING_EFFORT?: string | undefined
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>

type ServerDeps = {
  readonly env?: ServerEnv
  readonly fetchImpl?: FetchLike
  readonly mcpConfigPath?: string | null
  readonly blenderExecutor?: BlenderExecutor
  readonly blenderSceneReader?: BlenderSceneReader
}

type ErrorPayload = {
  readonly error: string
}

type AttachedImageInput = {
  readonly name?: string
  readonly type?: string
  readonly size?: number
  readonly dataUrl?: string
}

type ModelingPlan = {
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly analysis: readonly string[]
  readonly steps: readonly string[]
  readonly safety: string
  readonly executionPrompt: string
  readonly markdown: string
  readonly tags: readonly string[]
}

type ModelingPlanRequest = {
  readonly prompt?: unknown
  readonly image?: unknown
  readonly previousPlan?: unknown
  readonly scene?: unknown
}

type LocalConnectorExecuteRequest = {
  readonly approved?: unknown
  readonly planId?: unknown
  readonly steps?: unknown
}

type BlenderExecutionResult = {
  readonly objectCount: number
  readonly output: string
}

type BlenderExecutor = (input: {
  readonly plan: ModelingPlan
  readonly code: string
}) => Promise<BlenderExecutionResult>

type SceneObject = {
  readonly name: string
  readonly type: string
  readonly location: readonly number[]
}

type SceneInfo = {
  readonly name: string
  readonly objectCount: number
  readonly objects: readonly SceneObject[]
  readonly materialsCount: number
}

type BlenderSceneReader = (configPaths: readonly string[]) => Promise<SceneInfo>

type McpConnectionStatus = {
  readonly configured: boolean
  readonly ok: boolean
  readonly detail: string
  readonly url?: string
  readonly transport?: "http" | "stdio"
}

type LocalBlenderMcpConfig = {
  readonly host: string
  readonly port: number
  readonly path: string
}

type OpenAiChatCompletion = {
  readonly choices?: readonly {
    readonly message?: {
      readonly content?: string | null
    }
  }[]
  readonly error?: {
    readonly message?: string
    readonly code?: string
  }
}

type AiPlanPayload = {
  readonly title?: unknown
  readonly summary?: unknown
  readonly analysis?: unknown
  readonly steps?: unknown
  readonly safety?: unknown
  readonly markdown?: unknown
  readonly tags?: unknown
}

type OpenAiCodePayload = {
  readonly python?: unknown
}

type BlenderSocketResponse = {
  readonly status?: string
  readonly message?: string
  readonly result?: {
    readonly executed?: boolean
    readonly result?: string
  }
}

export const BLENDER_MODELING_SYSTEM_PROMPT = [
  "You are Blender AI, a senior Blender technical director and Python automation specialist.",
  "Convert vague user requests into executable Blender modeling plans without asking follow-up questions unless safety would be compromised.",
  "When an image is supplied, infer silhouette, primary forms, proportions, materials, lighting, camera angle, and construction order before producing execution steps.",
  "Prefer clean parametric primitives, bevels, curves, modifiers, named collections, physically plausible materials, and non-destructive organization.",
  "Every plan must be concrete enough for a Blender MCP connector to generate Python actions immediately.",
].join("\n")

const OPENAI_CHAT_COMPLETIONS_URL = "https://api.openai.com/v1/chat/completions"
const DEFAULT_PLANNING_MODELS = ["gpt-5.5", "gpt-4.1", "gpt-4o"] as const

export function createServer(deps: ServerDeps = {}): Hono {
  const app = new Hono()
  const env = deps.env ?? {}
  const fetchImpl = deps.fetchImpl ?? fetch
  const blenderExecutor = deps.blenderExecutor
  const blenderSceneReader = deps.blenderSceneReader
  const mcpConfigPaths =
    deps.mcpConfigPath === undefined ? defaultMcpConfigPaths() : deps.mcpConfigPath === null ? [] : [deps.mcpConfigPath]
  const generatedPlans = new Map<string, ModelingPlan>()

  app.get("/api/health", (context) => context.json({ ok: true, surface: "blender-ai-web" }))

  app.get("/api/mcp/status", async (context) => {
    return context.json({
      server: { ok: true, surface: "blender-ai-web" },
      mcp: await buildMcpConnectionStatus(env, fetchImpl, { configPaths: mcpConfigPaths }),
    })
  })

  app.post("/api/modeling-plan", async (context) => {
    const body = await readJson<ModelingPlanRequest>(context.req.raw)
    const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : ""
    if (!prompt) {
      return context.json<ErrorPayload>({ error: "모델링 요청을 입력해야 작업 계획을 만들 수 있습니다." }, 400)
    }
    if (!env.OPENAI_API_KEY) {
      return context.json<ErrorPayload>(
        { error: "OPENAI_API_KEY가 설정되어야 AI가 Blender 작업 계획을 생성할 수 있습니다." },
        503,
      )
    }

    try {
      const plan = await buildModelingPlan(
        prompt,
        normalizeImage(body?.image),
        normalizePreviousPlan(body?.previousPlan),
        normalizeSceneInput(body?.scene),
        env,
        fetchImpl,
      )
      generatedPlans.set(plan.id, plan)
      return context.json({ plan })
    } catch (error) {
      return context.json<ErrorPayload>(
        { error: error instanceof Error ? error.message : "AI 작업 계획 생성에 실패했습니다." },
        502,
      )
    }
  })

  app.get("/api/blender/scene", async (context) => {
    try {
      const scene = blenderSceneReader ? await blenderSceneReader(mcpConfigPaths) : await getBlenderSceneInfo(mcpConfigPaths)
      return context.json({ scene })
    } catch (error) {
      return context.json<ErrorPayload>(
        { error: error instanceof Error ? error.message : "Blender scene 정보를 가져오지 못했습니다." },
        502,
      )
    }
  })

  app.post("/api/local-connector/execute", async (context) => {
    const body = await readJson<LocalConnectorExecuteRequest>(context.req.raw)
    const suppliedSteps = Array.isArray(body?.steps)
      ? body.steps.filter((step): step is string => typeof step === "string" && step.trim().length > 0)
      : []
    const planId = typeof body?.planId === "string" ? body.planId.trim() : ""
    const storedPlan = planId ? generatedPlans.get(planId) : undefined

    if (body?.approved !== true || !storedPlan) {
      return context.json<ErrorPayload>(
        { error: "A generated approved plan is required before local connector execution." },
        400,
      )
    }

    if (!sameSteps(suppliedSteps, storedPlan.steps)) {
      return context.json<ErrorPayload>({ error: "Approved plan steps do not match the generated plan." }, 400)
    }

    try {
      const execution = await executePlanInBlender(storedPlan, env, fetchImpl, mcpConfigPaths, blenderExecutor)
      generatedPlans.delete(planId)
      return context.json({
        ok: true,
        connector: "blender-mcp-socket",
        objectCount: execution.objectCount,
        message: "Blender MCP 실행 완료",
        output: execution.output,
      })
    } catch (error) {
      return context.json<ErrorPayload>(
        { error: error instanceof Error ? error.message : "Blender MCP 실행에 실패했습니다." },
        502,
      )
    }
  })

  return app
}

export function startServer(env: ServerEnv = processEnvToServerEnv()): void {
  const port = Number(process.env["PORT"] ?? "8787")
  const host = process.env["HOST"] ?? "127.0.0.1"
  serve({ fetch: createServer({ env }).fetch, hostname: host, port })
  console.log(`Blender AI API server: http://${host}:${port}`)
}

if (import.meta.main) {
  startServer()
}

async function readJson<T>(request: Request): Promise<T | null> {
  try {
    return (await request.json()) as T
  } catch {
    return null
  }
}

function normalizeImage(image: unknown): AttachedImageInput | null {
  if (!image || typeof image !== "object") {
    return null
  }
  const raw = image as Record<string, unknown>
  const normalized: { name?: string; type?: string; size?: number; dataUrl?: string } = {}
  if (typeof raw["name"] === "string" && raw["name"].trim()) {
    normalized.name = raw["name"].trim()
  }
  if (typeof raw["type"] === "string" && raw["type"].trim()) {
    normalized.type = raw["type"].trim()
  }
  if (typeof raw["size"] === "number" && Number.isFinite(raw["size"])) {
    normalized.size = raw["size"]
  }
  if (typeof raw["dataUrl"] === "string" && raw["dataUrl"].startsWith("data:image/")) {
    normalized.dataUrl = raw["dataUrl"]
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

function normalizePreviousPlan(plan: unknown): ModelingPlan | null {
  if (!plan || typeof plan !== "object") {
    return null
  }
  const raw = plan as Record<string, unknown>
  const title = getString(raw["title"], "")
  const summary = getString(raw["summary"], "")
  const steps = getStringList(raw["steps"], [])
  const safety = getString(raw["safety"], "")
  if (!title || !summary || steps.length === 0 || !safety) {
    return null
  }
  const analysis = getStringList(raw["analysis"], [])
  const tags = getStringList(raw["tags"], ["형태 분석", "재질 추론", "MCP 실행 패키지"])
  const markdown = getString(raw["markdown"], buildPlanMarkdown({ title, summary, analysis, steps, safety, tags }))
  return {
    id: getString(raw["id"], "previous"),
    title,
    summary,
    analysis,
    steps,
    safety,
    executionPrompt: getString(raw["executionPrompt"], buildExecutionPrompt(summary, "이전 계획", analysis, steps)),
    markdown,
    tags,
  }
}

function normalizeSceneInput(scene: unknown): SceneInfo | null {
  if (!scene || typeof scene !== "object") {
    return null
  }
  const raw = scene as Record<string, unknown>
  const name = getString(raw["name"], "")
  const objectCount = typeof raw["objectCount"] === "number" ? raw["objectCount"] : typeof raw["object_count"] === "number" ? raw["object_count"] : 0
  const materialsCount =
    typeof raw["materialsCount"] === "number" ? raw["materialsCount"] : typeof raw["materials_count"] === "number" ? raw["materials_count"] : 0
  const objects: SceneObject[] = Array.isArray(raw["objects"])
    ? raw["objects"]
        .map((item) => {
          if (!item || typeof item !== "object") {
            return null
          }
          const object = item as Record<string, unknown>
          const location = Array.isArray(object["location"])
            ? object["location"].filter((value): value is number => typeof value === "number").slice(0, 3)
            : []
          return {
            name: getString(object["name"], "Unnamed"),
            type: getString(object["type"], "UNKNOWN"),
            location,
          }
        })
        .filter((item): item is NonNullable<typeof item> => item !== null)
    : []
  if (!name && objects.length === 0) {
    return null
  }
  return {
    name: name || "Scene",
    objectCount,
    objects,
    materialsCount,
  }
}

function buildSceneMarkdown(scene: SceneInfo): string {
  return [
    `Scene: ${scene.name}`,
    `Object Count: ${scene.objectCount}`,
    `Materials Count: ${scene.materialsCount}`,
    ...scene.objects.map((object) => `- ${object.name} (${object.type}) @ ${object.location.join(", ")}`),
  ].join("\n")
}

function buildPlanMarkdown(plan: {
  readonly title: string
  readonly summary: string
  readonly analysis: readonly string[]
  readonly steps: readonly string[]
  readonly safety: string
  readonly tags: readonly string[]
}): string {
  return [
    `# ${plan.title}`,
    "",
    `> ${plan.summary}`,
    "",
    "## 핵심 배지",
    "",
    plan.tags.map((tag) => `\`${tag}\``).join(" · "),
    "",
    "## 분석 요약",
    "",
    ...plan.analysis.map((item) => `- ${item}`),
    "",
    "## 실행 단계",
    "",
    ...plan.steps.map((step, index) => `${index + 1}. ${step}`),
    "",
    "## 안전 조건",
    "",
    `- ${plan.safety}`,
  ].join("\n")
}

async function buildModelingPlan(
  prompt: string,
  image: AttachedImageInput | null,
  previousPlan: ModelingPlan | null,
  scene: SceneInfo | null,
  env: ServerEnv,
  fetchImpl: FetchLike,
): Promise<ModelingPlan> {
  const normalizedPrompt = prompt.replace(/\s+/g, " ").trim()
  const imageReference = image ? describeImageReference(image) : "첨부 이미지 없음"
  const aiPayload = await requestAiModelingPlan(normalizedPrompt, image, previousPlan, scene, env, fetchImpl)
  const titleSeed = getString(aiPayload.title, normalizedPrompt.slice(0, 28))
  const analysis = getStringList(aiPayload.analysis, [
    image
      ? `이미지 레퍼런스(${imageReference})에서 실루엣, 덩어리 비율, 반복 패턴, 재질 후보를 우선 추출합니다.`
      : "텍스트 요청에서 핵심 오브젝트, 스타일, 스케일, 사용 장면을 추론합니다.",
    "Blender 씬 단위, 기준 원점, 컬렉션 이름, 카메라 검토 각도를 먼저 고정합니다.",
    "메시/커브/베벨/서브디비전/불리언 중 가장 적은 조작으로 형태를 재현하는 제작 순서를 선택합니다.",
  ])
  const steps = getStringList(aiPayload.steps, [
    "Scene Setup: 단위, 기준 원점, 컬렉션, 카메라, 기본 조명을 정리하고 기존 선택 오브젝트를 보존합니다.",
    `Reference Breakdown: ${image ? "첨부 이미지 기반" : "요청 문장 기반"} 실루엣·비율·주요 곡면·하드서피스 경계를 모델링 체크리스트로 변환합니다.`,
    "Blockout: 큰 덩어리를 큐브/UV sphere/cylinder/curve primitive로 배치하고 실제 비례가 보이도록 스케일을 고정합니다.",
    "Detail Modeling: bevel, shade smooth, solidify, array, mirror, curve bevel_depth 등 Blender 표준 modifier로 디테일을 쌓습니다.",
    "Material & Lighting: 이미지/요청에서 추론한 재질 색, roughness, metallic, transmission 값을 적용하고 검토용 3점 조명을 배치합니다.",
    "Execution: Blender MCP 커넥터가 위 계획을 Python 액션으로 실행하고 생성 오브젝트와 로그를 반환합니다.",
  ])
  const summary = getString(
    aiPayload.summary,
    `${image ? "이미지 분석 단계와 " : ""}전문 Blender 시스템 프롬프트를 적용해 바로 실행 가능한 모델링 계획으로 정리했습니다.`,
  )
  const safety = getString(
    aiPayload.safety,
    "사용자 승인 후에만 로컬 Blender/MCP 커넥터로 전달되며, 임의 코드나 자동 실행은 허용하지 않습니다.",
  )
  const tags = getStringList(aiPayload.tags, ["형태 분석", "재질 추론", "MCP 실행 패키지"]).slice(0, 6)
  const markdown = getString(aiPayload.markdown, buildPlanMarkdown({ title: titleSeed, summary, analysis, steps, safety, tags }))

  return {
    id: `plan_${hashText(`${normalizedPrompt}:${image?.name ?? "no-image"}:${image?.size ?? 0}:${JSON.stringify(aiPayload)}`)}`,
    title: titleSeed.endsWith("플랜") ? titleSeed : `${titleSeed} 플랜`,
    summary,
    analysis,
    steps,
    safety,
    executionPrompt: buildExecutionPrompt(normalizedPrompt, imageReference, analysis, steps),
    markdown,
    tags,
  }
}

async function requestAiModelingPlan(
  prompt: string,
  image: AttachedImageInput | null,
  previousPlan: ModelingPlan | null,
  scene: SceneInfo | null,
  env: ServerEnv,
  fetchImpl: FetchLike,
): Promise<AiPlanPayload> {
  const content: unknown[] = [
    {
      type: "text",
      text: [
        `사용자 요청: ${prompt}`,
        `이미지 메타데이터: ${image ? describeImageReference(image) : "없음"}`,
        "응답은 JSON object 하나만 반환하세요.",
        "스키마: {\"title\":\"string\",\"summary\":\"string\",\"analysis\":[\"string\"],\"steps\":[\"string\"],\"safety\":\"string\",\"markdown\":\"string\",\"tags\":[\"string\"]}",
        "analysis는 화면에 전부 노출되지 않는 내부 판단 근거입니다.",
        "steps는 Blender MCP/Python 실행기로 바로 변환 가능한 구체적인 작업 순서여야 합니다.",
        "markdown은 사용자가 읽는 최종 계획서입니다. heading, bullet, table을 포함한 아름다운 Markdown으로 작성하세요.",
        "tags는 상단 배지에 표시될 3~6개의 짧은 한국어 키워드입니다.",
        previousPlan ? `이전 계획 Markdown:\n${previousPlan.markdown}` : "이전 계획 없음",
        scene ? `현재 Blender Scene:\n${buildSceneMarkdown(scene)}` : "현재 Scene 정보 없음",
      ].join("\n"),
    },
  ]
  if (image?.dataUrl) {
    content.push({ type: "image_url", image_url: { url: image.dataUrl } })
  }

  let lastModelError: string | null = null
  for (const model of getPlanningModels(env)) {
    const response = await fetchImpl(OPENAI_CHAT_COMPLETIONS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.OPENAI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        ...(requiresDefaultTemperature(model) ? {} : { temperature: 0.25 }),
        ...reasoningParams(model, env),
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: [
              BLENDER_MODELING_SYSTEM_PROMPT,
              "You are planning for real Blender execution through MCP, not writing a generic art prompt.",
              "Return concise Korean JSON. Do not include markdown fences.",
            ].join("\n"),
          },
          {
            role: "user",
            content,
          },
        ],
      }),
    })

    const body = (await response.json()) as OpenAiChatCompletion
    if (!response.ok) {
      const message = body.error?.message ?? `OpenAI planning request failed with HTTP ${response.status}`
      if (isModelAvailabilityError(response.status, body) && model !== getPlanningModels(env).at(-1)) {
        lastModelError = `${model}: ${message}`
        continue
      }
      throw new Error(message)
    }

    const contentText = body.choices?.[0]?.message?.content
    if (!contentText) {
      throw new Error("OpenAI planning response did not include content.")
    }
    return parseAiPlanPayload(contentText)
  }

  throw new Error(lastModelError ?? "OpenAI planning request failed before selecting a model.")
}
async function executePlanInBlender(
  plan: ModelingPlan,
  env: ServerEnv,
  fetchImpl: FetchLike,
  configPaths: readonly string[],
  blenderExecutor: BlenderExecutor | undefined,
): Promise<BlenderExecutionResult> {
  const code = await requestBlenderPython(plan, env, fetchImpl)
  assertSafeBlenderPython(code)
  if (blenderExecutor) {
    return blenderExecutor({ plan, code })
  }
  return executeBlenderCodeViaSocket(code, configPaths)
}

async function requestBlenderPython(plan: ModelingPlan, env: ServerEnv, fetchImpl: FetchLike): Promise<string> {
  let lastModelError: string | null = null
  for (const model of getPlanningModels(env)) {
    const response = await fetchImpl(OPENAI_CHAT_COMPLETIONS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.OPENAI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        ...(requiresDefaultTemperature(model) ? {} : { temperature: 0.15 }),
        ...reasoningParams(model, env),
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: [
              "Generate executable Blender Python for bpy.",
              "Return JSON only: {\"python\":\"...\"}.",
              "The script must visibly create or modify objects in the current scene.",
              "Use named objects/materials, camera, light, and a collection named Blender AI.",
              "Do not use files, network, subprocesses, eval, exec, or destructive scene clearing.",
              // ponytail: 단일 execute_code는 메인 스레드를 잡아 뷰포트가 안 그려진다. 스텝마다 강제 리드로우로 과정을 보이게 한다.
              "Build the scene progressively so the user can watch it happen in the Blender viewport.",
              "Import time at the top and define this helper exactly once, then call it after every meaningful step:",
              [
                "def blender_ai_step(label):",
                "    print(f'BLENDER_AI_STEP={label}')",
                "    bpy.context.view_layer.update()",
                "    try:",
                "        bpy.ops.wm.redraw_timer(type='DRAW_WIN_SWAP', iterations=1)",
                "    except RuntimeError:",
                "        pass",
                "    time.sleep(0.2)",
              ].join("\n"),
              "Use a short Korean label per step. Keep the total number of steps under 30.",
              "At the end print BLENDER_AI_OBJECT_COUNT=<number of created or meaningfully modified objects>.",
            ].join("\n"),
          },
          {
            role: "user",
            content: [
              "Approved Blender modeling plan:",
              plan.executionPrompt,
              "",
              `Plan title: ${plan.title}`,
              `Plan summary: ${plan.summary}`,
            ].join("\n"),
          },
        ],
      }),
    })

    const body = (await response.json()) as OpenAiChatCompletion
    if (!response.ok) {
      const message = body.error?.message ?? `OpenAI code generation failed with HTTP ${response.status}`
      if (isModelAvailabilityError(response.status, body) && model !== getPlanningModels(env).at(-1)) {
        lastModelError = `${model}: ${message}`
        continue
      }
      throw new Error(message)
    }

    const contentText = body.choices?.[0]?.message?.content
    if (!contentText) {
      throw new Error("OpenAI code generation response did not include content.")
    }
    return getString(parseAiCodePayload(contentText).python, "")
  }

  throw new Error(lastModelError ?? "OpenAI code generation failed before selecting a model.")
}

function parseAiCodePayload(content: string): OpenAiCodePayload {
  const parsed = JSON.parse(content) as unknown
  return typeof parsed === "object" && parsed !== null ? (parsed as OpenAiCodePayload) : {}
}

function assertSafeBlenderPython(code: string): void {
  if (!code.trim()) {
    throw new Error("AI가 실행 가능한 Blender Python을 생성하지 않았습니다.")
  }
  const forbidden = /\b(?:subprocess|socket|requests|urllib|shutil|pathlib|builtins|__import__|eval|exec|open)\b/i
  if (forbidden.test(code)) {
    throw new Error("AI가 생성한 Blender Python에 허용되지 않은 작업이 포함되어 실행을 중단했습니다.")
  }
}

async function executeBlenderCodeViaSocket(code: string, configPaths: readonly string[]): Promise<BlenderExecutionResult> {
  const localConfig = loadLocalBlenderMcpConfig(configPaths)
  if (!localConfig) {
    throw new Error("config/mcp-servers.local.json에서 Blender MCP 설정을 찾지 못했습니다.")
  }
  const response = await sendBlenderSocketCommand(localConfig.host, localConfig.port, "execute_code", { code })
  if (response.status === "error") {
    throw new Error(response.message ?? "Blender add-on reported an execution error.")
  }
  const output = response.result?.result ?? ""
  return {
    objectCount: parseObjectCount(output),
    output,
  }
}

async function getBlenderSceneInfo(configPaths: readonly string[]): Promise<SceneInfo> {
  const localConfig = loadLocalBlenderMcpConfig(configPaths)
  if (!localConfig) {
    throw new Error("config/mcp-servers.local.json에서 Blender MCP 설정을 찾지 못했습니다.")
  }
  const response = await sendBlenderSocketCommand(localConfig.host, localConfig.port, "get_scene_info", {})
  if (response.status === "error") {
    throw new Error(response.message ?? "Blender scene 정보를 읽는 중 오류가 발생했습니다.")
  }
  return parseSceneInfoResponse(response.result)
}

function parseSceneInfoResponse(result: unknown): SceneInfo {
  const scene = normalizeSceneInput(result)
  if (!scene) {
    throw new Error("Blender scene 응답 형식이 올바르지 않습니다.")
  }
  return scene
}

function sendBlenderSocketCommand(
  host: string,
  port: number,
  type: string,
  params: Record<string, unknown>,
): Promise<BlenderSocketResponse> {
  return new Promise((resolveCommand, rejectCommand) => {
    const socket = createConnection({ host, port })
    const chunks: Buffer[] = []
    let settled = false
    const finish = (error: Error | null, response?: BlenderSocketResponse): void => {
      if (settled) {
        return
      }
      settled = true
      socket.destroy()
      if (error) {
        rejectCommand(error)
      } else {
        resolveCommand(response ?? {})
      }
    }

    socket.setTimeout(180_000)
    socket.once("connect", () => {
      socket.write(JSON.stringify({ type, params }), "utf8")
    })
    socket.on("data", (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as BlenderSocketResponse
        finish(null, parsed)
      } catch {
        // wait for more chunks
      }
    })
    socket.once("timeout", () => finish(new Error("Blender add-on socket timed out.")))
    socket.once("error", (error) => finish(error))
    socket.once("close", () => {
      if (!settled && chunks.length > 0) {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as BlenderSocketResponse
          finish(null, parsed)
        } catch {
          finish(new Error("Blender add-on returned incomplete JSON."))
        }
      } else if (!settled) {
        finish(new Error("Blender add-on socket closed without a response."))
      }
    })
  })
}

function parseObjectCount(output: string): number {
  const match = output.match(/BLENDER_AI_OBJECT_COUNT=(\d+)/)
  return match ? Number(match[1]) : 0
}
function getPlanningModels(env: ServerEnv): readonly string[] {
  const configured = splitModelList(env.OPENAI_MODEL)
  const fallbacks = splitModelList(env.OPENAI_MODEL_FALLBACKS)
  return uniqueStrings([
    ...configured,
    ...(fallbacks.length > 0 ? fallbacks : DEFAULT_PLANNING_MODELS),
  ])
}

function splitModelList(value: string | undefined): readonly string[] {
  return value?.split(",").map((model) => model.trim()).filter(Boolean) ?? []
}

function uniqueStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values)]
}

function requiresDefaultTemperature(model: string): boolean {
  return /^gpt-5(?:[.-]|$)/i.test(model)
}

// gpt-4 계열은 reasoning_effort를 거부하므로 gpt-5 계열에만 붙인다.
function reasoningParams(model: string, env: ServerEnv): { readonly reasoning_effort?: string } {
  const effort = env.OPENAI_REASONING_EFFORT?.trim()
  return effort && requiresDefaultTemperature(model) ? { reasoning_effort: effort } : {}
}
function isModelAvailabilityError(status: number, body: OpenAiChatCompletion): boolean {
  const message = `${body.error?.code ?? ""} ${body.error?.message ?? ""}`
  return status === 404 || /model|not found|does not exist|unsupported/i.test(message)
}

function parseAiPlanPayload(content: string): AiPlanPayload {
  const parsed = JSON.parse(content) as unknown
  return typeof parsed === "object" && parsed !== null ? (parsed as AiPlanPayload) : {}
}

function getString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback
}

function getStringList(value: unknown, fallback: readonly string[]): readonly string[] {
  if (!Array.isArray(value)) {
    return fallback
  }
  const strings = value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
  return strings.length > 0 ? strings : fallback
}

function describeImageReference(image: AttachedImageInput): string {
  const parts = [
    image.name ? `파일명 ${image.name}` : null,
    image.type ? `형식 ${image.type}` : null,
    typeof image.size === "number" ? `크기 ${image.size} bytes` : null,
    image.dataUrl ? "브라우저가 전달한 이미지 데이터 포함" : null,
  ].filter((part): part is string => Boolean(part))
  return parts.length > 0 ? parts.join(", ") : "이름 없는 이미지"
}

function buildExecutionPrompt(
  prompt: string,
  imageReference: string,
  analysis: readonly string[],
  steps: readonly string[],
): string {
  return [
    BLENDER_MODELING_SYSTEM_PROMPT,
    "",
    `USER_REQUEST: ${prompt}`,
    `IMAGE_REFERENCE: ${imageReference}`,
    "",
    "VISUAL_AND_MODELING_ANALYSIS:",
    ...analysis.map((item, index) => `${index + 1}. ${item}`),
    "",
    "EXECUTION_PLAN:",
    ...steps.map((step, index) => `${index + 1}. ${step}`),
    "",
    "OUTPUT_CONSTRAINTS: produce safe Blender Python/MCP actions only; name objects and materials; preserve existing scene data unless explicitly asked to replace it.",
  ].join("\n")
}

function sameSteps(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((step, index) => step === right[index])
}

function hashText(value: string): string {
  let hash = 5381
  for (const char of value) {
    hash = (hash * 33) ^ char.charCodeAt(0)
  }
  return (hash >>> 0).toString(36)
}

export async function buildMcpConnectionStatus(
  env: ServerEnv,
  fetchImpl: FetchLike = fetch,
  options: { readonly configPaths?: readonly string[] } = {},
): Promise<McpConnectionStatus> {
  const rawUrl = env.BLENDER_MCP_SERVER_URL?.trim()
  if (!rawUrl) {
    const localConfig = loadLocalBlenderMcpConfig(options.configPaths ?? defaultMcpConfigPaths())
    if (!localConfig) {
      return {
        configured: false,
        ok: false,
        detail: "BLENDER_MCP_SERVER_URL 또는 config/mcp-servers.local.json 미설정",
      }
    }

    const probe = await probeBlenderSocket(localConfig.host, localConfig.port)
    return {
      configured: true,
      ok: probe.ok,
      url: `blender://${localConfig.host}:${localConfig.port}`,
      transport: "stdio",
      detail: probe.ok
        ? `Blender MCP 설정 발견 및 Blender add-on socket 연결됨 (${localConfig.host}:${localConfig.port})`
        : `Blender MCP 설정 발견, Blender add-on socket 연결 실패 (${localConfig.host}:${localConfig.port}) · ${probe.detail}`,
    }
  }

  try {
    validateMcpEndpointUrl(rawUrl)
  } catch (error) {
    return {
      configured: true,
      ok: false,
      url: rawUrl,
      detail: error instanceof Error ? error.message : "MCP URL 검증 실패",
    }
  }

  const probe = await probeMcpEndpoint(rawUrl, fetchImpl)
  if (!probe.ok) {
    const localConfig = loadLocalBlenderMcpConfig(options.configPaths ?? defaultMcpConfigPaths())
    if (localConfig) {
      const socketProbe = await probeBlenderSocket(localConfig.host, localConfig.port)
      return {
        configured: true,
        ok: socketProbe.ok,
        url: `blender://${localConfig.host}:${localConfig.port}`,
        transport: "stdio",
        detail: socketProbe.ok
          ? `HTTP MCP endpoint 실패(${probe.detail}); Blender MCP 설정 발견 및 Blender add-on socket 연결됨 (${localConfig.host}:${localConfig.port})`
          : `HTTP MCP endpoint 실패(${probe.detail}); Blender MCP 설정 발견, Blender add-on socket 연결 실패 (${localConfig.host}:${localConfig.port}) · ${socketProbe.detail}`,
      }
    }
  }

  return {
    configured: true,
    ok: probe.ok,
    url: rawUrl,
    detail: probe.detail,
    transport: "http",
  }
}

function validateMcpEndpointUrl(rawUrl: string): void {
  const url = new URL(rawUrl)
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Blender MCP server URL must use HTTP or HTTPS.")
  }
  if (!url.pathname.toLowerCase().includes("mcp")) {
    throw new Error("Blender MCP server URL must point to an MCP endpoint.")
  }
}

async function probeMcpEndpoint(url: string, fetchImpl: FetchLike): Promise<{ readonly ok: boolean; readonly detail: string }> {
  try {
    const head = await fetchImpl(url, {
      method: "HEAD",
      headers: { Accept: "application/json, text/event-stream" },
    })
    if (head.status !== 405) {
      return {
        ok: head.ok,
        detail: head.ok ? `MCP endpoint 연결됨 (HTTP ${head.status})` : `MCP endpoint 응답 오류 (HTTP ${head.status})`,
      }
    }

    const get = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json, text/event-stream" },
    })
    return {
      ok: get.ok,
      detail: get.ok ? `MCP endpoint 연결됨 (HTTP ${get.status})` : `MCP endpoint 응답 오류 (HTTP ${get.status})`,
    }
  } catch (error) {
    return {
      ok: false,
      detail: error instanceof Error ? `MCP endpoint 연결 실패: ${error.message}` : "MCP endpoint 연결 실패",
    }
  }
}

function loadLocalBlenderMcpConfig(paths: readonly string[]): LocalBlenderMcpConfig | null {
  for (const path of paths) {
    if (!existsSync(path)) {
      continue
    }
    try {
      const config = JSON.parse(readFileSync(path, "utf8")) as unknown
      const blender = getRecord(getRecord(config)["mcpServers"])["blender"]
      const env = getRecord(blender)["env"]
      const host = getRecord(env)["BLENDER_HOST"]
      const port = getRecord(env)["BLENDER_PORT"]
      if (typeof host !== "string" || typeof port !== "string") {
        continue
      }
      const parsedPort = Number(port)
      if (!Number.isInteger(parsedPort) || parsedPort <= 0 || parsedPort > 65_535) {
        continue
      }
      return { host, port: parsedPort, path }
    } catch {
      continue
    }
  }
  return null
}

function getRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

function probeBlenderSocket(host: string, port: number): Promise<{ readonly ok: boolean; readonly detail: string }> {
  return new Promise((resolveProbe) => {
    const socket = createConnection({ host, port })
    let settled = false
    const finish = (ok: boolean, detail: string): void => {
      if (settled) {
        return
      }
      settled = true
      socket.destroy()
      resolveProbe({ ok, detail })
    }

    socket.setTimeout(900)
    socket.once("connect", () => finish(true, "socket open"))
    socket.once("timeout", () => finish(false, "timeout"))
    socket.once("error", (error) => finish(false, error.message))
  })
}

function defaultMcpConfigPaths(): readonly string[] {
  return [
    resolve(process.cwd(), "config/mcp-servers.local.json"),
    resolve(process.cwd(), "../config/mcp-servers.local.json"),
  ]
}

function processEnvToServerEnv(): ServerEnv {
  const env = mergeProcessEnv()
  return {
    ...(env["BLENDER_MCP_SERVER_URL"] ? { BLENDER_MCP_SERVER_URL: env["BLENDER_MCP_SERVER_URL"] } : {}),
    ...(env["OPENAI_API_KEY"] ? { OPENAI_API_KEY: env["OPENAI_API_KEY"] } : {}),
    ...(env["OPENAI_MODEL"] ? { OPENAI_MODEL: env["OPENAI_MODEL"] } : {}),
    ...(env["OPENAI_MODEL_FALLBACKS"] ? { OPENAI_MODEL_FALLBACKS: env["OPENAI_MODEL_FALLBACKS"] } : {}),
    ...(env["OPENAI_REASONING_EFFORT"] ? { OPENAI_REASONING_EFFORT: env["OPENAI_REASONING_EFFORT"] } : {}),
  }
}
