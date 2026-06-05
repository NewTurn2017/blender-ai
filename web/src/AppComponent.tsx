import { useEffect, useState, type ChangeEvent, type DragEvent, type ReactElement } from "react"
import { createRoot } from "react-dom/client"

type ModelingPlan = {
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly analysis?: readonly string[]
  readonly steps: readonly string[]
  readonly safety: string
  readonly executionPrompt?: string
  readonly markdown?: string
  readonly tags?: readonly string[]
}

type PlanResponse = {
  readonly plan: ModelingPlan
}

type ExecuteResponse = {
  readonly ok: boolean
  readonly objectCount: number
  readonly message: string
  readonly connector?: string
}

type StreamEvent = {
  readonly id: number
  readonly phase: "user" | "planner" | "model" | "server" | "blender" | "done" | "error"
  readonly title: string
  readonly detail: string
}

type LedStatus = "checking" | "online" | "offline" | "missing"
type WorkflowStatus = "idle" | "planning" | "planned" | "executing" | "complete" | "error"
type TableAlignment = "left" | "center" | "right"


type ConnectionState = {
  readonly server: LedStatus
  readonly mcp: LedStatus
  readonly serverDetail: string
  readonly mcpDetail: string
}

type McpStatusResponse = {
  readonly server?: {
    readonly ok?: boolean
    readonly surface?: string
  }
  readonly mcp?: {
    readonly ok?: boolean
    readonly configured?: boolean
    readonly detail?: string
    readonly url?: string
  }
  readonly error?: string
}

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

type SceneResponse = {
  readonly scene?: SceneInfo
  readonly error?: string
}

type AttachedImage = {
  readonly file: File
}

const INITIAL_CONNECTION: ConnectionState = {
  server: "checking",
  mcp: "checking",
  serverDetail: "서버 상태 확인 중",
  mcpDetail: "MCP 연결 확인 중",
}

const WAVE_BARS = [12, 18, 28, 46, 76, 38, 22, 34, 58, 96, 54, 30, 18, 26, 42, 72, 40, 24, 14] as const
const DEFAULT_PLAN_TAGS = ["형태 분석", "재질 추론", "MCP 실행 패키지"] as const

export function App(): ReactElement {
  const [prompt, setPrompt] = useState("")
  const [image, setImage] = useState<AttachedImage | null>(null)
  const [plan, setPlan] = useState<ModelingPlan | null>(null)
  const [status, setStatus] = useState<WorkflowStatus>("idle")
  const [notice, setNotice] = useState<string | null>(null)
  const [connection, setConnection] = useState<ConnectionState>(INITIAL_CONNECTION)
  const [isDraggingImage, setIsDraggingImage] = useState(false)
  const [planTags, setPlanTags] = useState<readonly string[]>(DEFAULT_PLAN_TAGS)
  const [streamEvents, setStreamEvents] = useState<readonly StreamEvent[]>([])
  const [lastPlanPrompt, setLastPlanPrompt] = useState("")
  const [sceneInfo, setSceneInfo] = useState<SceneInfo | null>(null)
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null)

  useEffect(() => {
    void refreshConnections()
  }, [])

  useEffect(() => {
    if (!image) {
      setImagePreviewUrl(null)
      return
    }
    const nextUrl = URL.createObjectURL(image.file)
    setImagePreviewUrl(nextUrl)
    return () => URL.revokeObjectURL(nextUrl)
  }, [image])

  function attachImage(file: File | null): void {
    if (!file) {
      return
    }
    if (!file.type.startsWith("image/")) {
      setStatus("error")
      setNotice("이미지 파일만 첨부할 수 있습니다.")
      return
    }
    setImage({ file })
    setPlan(null)
    setStatus("idle")
    setNotice("이미지가 채팅 상단에 첨부되었습니다.")
  }

  function onImageChange(event: ChangeEvent<HTMLInputElement>): void {
    attachImage(event.currentTarget.files?.[0] ?? null)
    event.currentTarget.value = ""
  }

  function onPromptChange(value: string): void {
    setPrompt(value)
    if (!plan) {
      setStatus("idle")
    }
    if (notice) {
      setNotice(null)
    }
  }

  function onDragOver(event: DragEvent<HTMLElement>): void {
    event.preventDefault()
    setIsDraggingImage(true)
  }

  function onDragLeave(event: DragEvent<HTMLElement>): void {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setIsDraggingImage(false)
    }
  }

  function onDrop(event: DragEvent<HTMLElement>): void {
    event.preventDefault()
    setIsDraggingImage(false)
    attachImage(Array.from(event.dataTransfer.files).find((file) => file.type.startsWith("image/")) ?? null)
  }

  async function refreshConnections(): Promise<void> {
    setConnection(INITIAL_CONNECTION)
    try {
      const response = await fetch("/api/mcp/status")
      const body = (await response.json()) as McpStatusResponse
      if (!response.ok || body.error) {
        throw new Error(body.error ?? "서버 상태를 확인하지 못했습니다.")
      }

      setConnection({
        server: body.server?.ok === true ? "online" : "offline",
        mcp: body.mcp?.ok === true ? "online" : body.mcp?.configured === false ? "missing" : "offline",
        serverDetail: body.server?.surface ? `${body.server.surface} 연결됨` : "로컬 API 서버 연결됨",
        mcpDetail: body.mcp?.detail ?? "MCP 상태를 확인하지 못했습니다.",
      })
    } catch (error) {
      setConnection({
        server: "offline",
        mcp: "offline",
        serverDetail: "로컬 API 서버 응답 없음",
        mcpDetail: error instanceof Error ? error.message : "MCP 상태를 확인하지 못했습니다.",
      })
    }
  }

  function pushStream(phase: StreamEvent["phase"], title: string, detail: string): void {
    setStreamEvents((events) => [
      ...events,
      {
        id: Date.now() + events.length,
        phase,
        title,
        detail,
      },
    ])
  }

  async function refreshScene(reason = "현재 Blender scene 구성 요소를 가져오는 중입니다."): Promise<void> {
    pushStream("server", "구성 요소 조회", reason)
    try {
      const response = await fetch("/api/blender/scene")
      const body = (await response.json()) as SceneResponse
      if (!response.ok || !body.scene) {
        throw new Error(body.error ?? "Blender scene 정보를 가져오지 못했습니다.")
      }
      setSceneInfo(body.scene)
      pushStream("blender", "구성 요소 동기화", `${body.scene.objectCount} objects · ${body.scene.materialsCount} materials`)
    } catch (error) {
      pushStream("error", "구성 요소 조회 실패", error instanceof Error ? error.message : "Blender scene 정보를 가져오지 못했습니다.")
      setNotice(error instanceof Error ? error.message : "Blender scene 정보를 가져오지 못했습니다.")
    }
  }

  const canRegenerate =
    Boolean(plan) && prompt.trim().length > 0 && prompt.trim() !== lastPlanPrompt.trim() && status !== "planning" && status !== "executing"

  async function generatePlan(): Promise<void> {
    if (!prompt.trim()) {
      setStatus("error")
      setNotice("모델 요청을 입력해 주세요.")
      return
    }

    const previousPlan = plan
    const isRegenerating = Boolean(previousPlan)
    setStatus("planning")
    setNotice(null)
    if (!isRegenerating) {
      setPlan(null)
    }
    setStreamEvents([])
    pushStream("user", isRegenerating ? "수정 요청 수신" : "모델링 요청 수신", prompt.trim())
    try {
      const imagePayload = image
        ? {
            name: image.file.name,
            type: image.file.type,
            size: image.file.size,
            dataUrl: await readImageDataUrl(image.file),
          }
        : undefined

      pushStream(
        "planner",
        "플래너 컨텍스트 구성",
        `${imagePayload ? `이미지 ${imagePayload.name} 포함` : "텍스트 요청만 사용"} · 이전 계획 ${previousPlan ? "포함" : "없음"} · scene ${sceneInfo ? `${sceneInfo.objectCount} objects` : "없음"}`,
      )
      pushStream("model", "OpenAI 플래너 호출", "요청, 이미지 메타데이터, 이전 Markdown 계획, 현재 Scene 구성 요소를 서버로 전송했습니다.")
      const response = await fetch("/api/modeling-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt,
          ...(imagePayload ? { image: imagePayload } : {}),
          ...(previousPlan ? { previousPlan } : {}),
          ...(sceneInfo ? { scene: sceneInfo } : {}),
        }),
      })
      const body = (await response.json()) as Partial<PlanResponse> & { readonly error?: string }
      if (!response.ok || !body.plan) {
        throw new Error(body.error ?? "작업 계획 생성에 실패했습니다.")
      }
      setPlan(body.plan)
      setPlanTags(body.plan.tags?.length ? body.plan.tags : DEFAULT_PLAN_TAGS)
      setLastPlanPrompt(prompt.trim())
      setStatus("planned")
      pushStream("done", isRegenerating ? "수정 계획 재생성 완료" : "Markdown 계획 생성 완료", `${body.plan.title} · ${body.plan.steps.length} execution steps`)
      setNotice(isRegenerating ? "수정 요청을 반영해 Markdown 작업 계획을 재생성했습니다." : "전문 Blender 시스템 프롬프트로 Markdown 실행 계획을 만들었습니다.")
    } catch (error) {
      setStatus("error")
      pushStream("error", "계획 생성 실패", error instanceof Error ? error.message : "작업 계획 생성에 실패했습니다.")
      setNotice(error instanceof Error ? error.message : "작업 계획 생성에 실패했습니다.")
    }
  }

  async function executePlan(): Promise<void> {
    if (!plan) {
      setStatus("error")
      setNotice("실행할 작업 계획이 없습니다.")
      return
    }

    setStatus("executing")
    setNotice(null)
    pushStream("server", "승인 계획 실행 요청", `planId=${plan.id} · steps=${plan.steps.length}`)
    pushStream("model", "Blender Python 생성", "승인된 Markdown 계획을 실행 가능한 bpy 스크립트로 변환 중입니다.")
    try {
      const response = await fetch("/api/local-connector/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approved: true, planId: plan.id, steps: plan.steps }),
      })
      const body = (await response.json()) as Partial<ExecuteResponse> & { readonly error?: string }
      if (!response.ok || !body.ok) {
        throw new Error(body.error ?? "Blender MCP 실행에 실패했습니다.")
      }
      setStatus("complete")
      pushStream("blender", "Blender MCP socket 전송", `${body.connector ?? "blender-mcp-socket"} · 생성/수정 오브젝트 ${body.objectCount ?? 0}개`)
      pushStream("done", "실행 완료", body.message ?? "Blender MCP 실행 완료")
      setNotice(`${body.message} · 생성/수정 오브젝트 ${body.objectCount ?? 0}개`)
      await refreshScene("실행 완료 후 최신 Scene 구성 요소를 다시 읽는 중입니다.")
      void refreshConnections()
    } catch (error) {
      setStatus("error")
      pushStream("error", "Blender 실행 실패", error instanceof Error ? error.message : "Blender MCP 실행에 실패했습니다.")
      setNotice(error instanceof Error ? error.message : "Blender MCP 실행에 실패했습니다.")
    }
  }

  return (
    <main className="app-shell">
      <section className="blender-ai-stage" aria-label="Blender AI">
        <header className="top-bar">
          <h1>Blender AI</h1>
          <div className="connection-strip" aria-label="서버 현황">
            <ConnectionLed label="서버" status={connection.server} detail={connection.serverDetail} />
            <ConnectionLed label="MCP" status={connection.mcp} detail={connection.mcpDetail} />
            <button type="button" className="refresh-status" aria-label="서버 및 MCP 상태 새로고침" onClick={() => void refreshConnections()}>
              ↻
            </button>
            <button type="button" className="refresh-status" aria-label="Blender 구성 요소 가져오기" onClick={() => void refreshScene()}>
              ◫
            </button>
          </div>
        </header>

        <HeartbeatWave state={status} />

        <section className="chat-stack" aria-live="polite">
          {image ? (
            <article className="attachment-chip">
              {imagePreviewUrl ? (
                <img className="attachment-preview" src={imagePreviewUrl} alt={`${image.file.name} preview`} />
              ) : (
                <span className="attachment-icon">IMG</span>
              )}
              <button type="button" aria-label="첨부 이미지 제거" onClick={() => setImage(null)}>
                ×
              </button>
            </article>
          ) : null}
          {status === "planning" ? <ThinkingCard /> : null}

          {status === "executing" ? <ExecutionCard /> : null}
          {plan ? <PlanCard plan={plan} tags={planTags} onTagsChange={setPlanTags} /> : null}
          {sceneInfo ? <SceneComponentsCard scene={sceneInfo} /> : null}
          {streamEvents.length > 0 ? <ProgressStream events={streamEvents} status={status} /> : null}
          {notice ? <p className="notice-copy" role="status">{notice}</p> : null}
        </section>

        <form
          className="composer-card"
          aria-label="모델 입력 영역"
          data-dragging={isDraggingImage}
          onSubmit={(event) => {
            event.preventDefault()
            void generatePlan()
          }}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
        >
          <label className="composer-label" htmlFor="modeling-prompt">
            모델링 요청
          </label>
          <textarea
            id="modeling-prompt"
            className="composer"
            value={prompt}
            onChange={(event) => onPromptChange(event.currentTarget.value)}
            placeholder="대충 말해도 됩니다. 예: 이 이미지처럼 곡선형 미래 의자를 만들어줘"
            rows={4}
          />

          <div className="composer-footer">
            <label className="file-action">
              이미지 드롭/첨부
              <input type="file" accept="image/*" aria-label="이미지 첨부" onChange={onImageChange} />
            </label>
            <div className="run-actions">
              <button type="submit" className="primary-action" disabled={status === "planning" || status === "executing" || !prompt.trim()}>
                {status === "planning" ? <ButtonBusy label="계획 생성 중" /> : canRegenerate ? "수정 계획 재생성" : "작업 계획 생성"}
              </button>
              <button type="button" className="approve-action" disabled={!plan || status === "executing"} onClick={() => void executePlan()}>
                {status === "executing" ? <ButtonBusy label="Blender 실행 중" /> : "Blender 실행"}
              </button>
            </div>
          </div>

          <p className="drop-hint">이미지는 이 입력 영역에 바로 드래그 앤 드롭할 수 있습니다.</p>
        </form>
      </section>
    </main>
  )
}

export function renderApp(root: HTMLElement): void {
  createRoot(root).render(<App />)
}

function HeartbeatWave(props: { readonly state: WorkflowStatus }): ReactElement {
  return (
    <div className="heartbeat-wave" data-state={props.state} aria-hidden="true">
      {WAVE_BARS.map((height, index) => (
        <span key={`${height}-${index}`} style={{ height: `${height}px` }} />
      ))}
    </div>
  )
}

function ConnectionLed(props: { readonly label: string; readonly status: LedStatus; readonly detail: string }): ReactElement {
  return (
    <span className="connection-led" data-status={props.status} title={props.detail}>
      <span className="led-dot" />
      <span className="led-copy">
        <strong>{props.label}</strong>
        <small>{ledStatusCopy(props.status)}</small>
      </span>
    </span>
  )
}

function PlanCard(props: {
  readonly plan: ModelingPlan
  readonly tags: readonly string[]
  readonly onTagsChange: (tags: readonly string[]) => void
}): ReactElement {
  const markdown = props.plan.markdown ?? fallbackMarkdown(props.plan)
  function updateTag(index: number, value: string): void {
    props.onTagsChange(props.tags.map((tag, tagIndex) => (tagIndex === index ? value : tag)).filter((tag) => tag.trim().length > 0))
  }

  return (
    <article className="plan-card compact-plan" aria-label="생성된 Blender 작업 계획">
      <p className="eyebrow">AI PLAN SEALED</p>
      <h2>{props.plan.title}</h2>
      <p>{props.plan.summary}</p>
      <div className="plan-seal editable-seal" aria-label="계획 배지 직접 수정">
        {props.tags.map((tag, index) => (
          <label key={`${tag}-${index}`}>
            <span>배지 {index + 1}</span>
            <input aria-label={`계획 배지 ${index + 1}`} value={tag} onChange={(event) => updateTag(index, event.currentTarget.value)} />
          </label>
        ))}
        <button type="button" onClick={() => props.onTagsChange([...props.tags, "새 배지"])}>+ 배지</button>
      </div>
      <MarkdownView markdown={markdown} />
      <p className="safety-copy">{props.plan.safety}</p>
    </article>
  )
}

function SceneComponentsCard(props: { readonly scene: SceneInfo }): ReactElement {
  return (
    <article className="plan-card scene-card" aria-label="현재 Blender 구성 요소">
      <p className="eyebrow">LIVE SCENE COMPONENTS</p>
      <h2>{props.scene.name}</h2>
      <p>{props.scene.objectCount} objects · {props.scene.materialsCount} materials</p>
      <div className="markdown-table-wrap">
        <table className="markdown-table scene-table">
          <thead>
            <tr>
              <th>이름</th>
              <th>타입</th>
              <th>좌표</th>
            </tr>
          </thead>
          <tbody>
            {props.scene.objects.map((object) => (
              <tr key={object.name}>
                <td>{object.name}</td>
                <td>{object.type}</td>
                <td>{object.location.join(", ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </article>
  )
}

function ExecutionCard(): ReactElement {
  return (
    <article className="execution-card" aria-label="Blender 실행이 진행 중">
      <div className="thinking-orb execution-orb" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <div>
        <p className="eyebrow">BLENDER EXECUTION</p>
        <h2>Blender Python 생성 및 MCP 실행 중</h2>
        <p>승인된 계획을 bpy 스크립트로 변환하고 Blender add-on socket으로 전송하고 있습니다.</p>
      </div>
      <div className="execution-pill">
        <span className="button-spinner" aria-hidden="true" />
        <strong>진행 중</strong>
      </div>
    </article>
  )
}

function ButtonBusy(props: { readonly label: string }): ReactElement {
  return (
    <span className="button-busy">
      <span className="button-spinner" aria-hidden="true" />
      {props.label}
    </span>
  )
}

function ProgressStream(props: { readonly events: readonly StreamEvent[]; readonly status: WorkflowStatus }): ReactElement {
  const pending = props.status === "planning" || props.status === "executing"
  return (
    <aside className="progress-stream" aria-label="플래너 진행 과정 스트림">
      <p className="eyebrow">LIVE PLANNER STREAM</p>
      <ol>
        {props.events.map((event, index) => {
          const state =
            event.phase === "error"
              ? "error"
              : pending && index === props.events.length - 1
                ? "pending"
                : "complete"

          return (
            <li key={event.id} data-phase={event.phase} data-state={state}>
              <span>{event.phase}</span>
              <strong>{event.title}</strong>
              <em>{state === "pending" ? "진행 중" : state === "error" ? "오류" : "완료"}</em>
              <p>{event.detail}</p>
            </li>
          )
        })}
      </ol>
    </aside>
  )
}

function MarkdownView(props: { readonly markdown: string }): ReactElement {
  return <section className="markdown-plan" aria-label="Markdown 작업 계획">{renderMarkdownBlocks(props.markdown)}</section>
}

function renderMarkdownBlocks(markdown: string): ReactElement[] {
  const lines = markdown.split(/\r?\n/)
  const blocks: ReactElement[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trimEnd() ?? ""
    if (!line.trim()) {
      continue
    }
    const table = parseMarkdownTable(lines, index)
    if (table) {
      blocks.push(renderMarkdownTable(table, index))
      index = table.nextIndex - 1
      continue
    }
    if (line.startsWith("### ")) {
      blocks.push(<h4 key={index}>{line.slice(4)}</h4>)
      continue
    }
    if (line.startsWith("## ")) {
      blocks.push(<h3 key={index}>{line.slice(3)}</h3>)
      continue
    }
    if (line.startsWith("# ")) {
      blocks.push(<h2 key={index}>{line.slice(2)}</h2>)
      continue
    }
    if (line.startsWith("> ")) {
      blocks.push(<blockquote key={index}>{line.slice(2)}</blockquote>)
      continue
    }
    if (/^\d+\.\s+/.test(line)) {
      blocks.push(<p className="markdown-step" key={index}>{line}</p>)
      continue
    }
    if (line.startsWith("- ")) {
      blocks.push(<p className="markdown-bullet" key={index}>{line.slice(2)}</p>)
      continue
    }
    if (line.includes("|")) {
      blocks.push(<pre className="markdown-code" key={index}>{line}</pre>)
      continue
    }
    blocks.push(<p key={index}>{line}</p>)
  }
  return blocks
}

function parseMarkdownTable(lines: readonly string[], startIndex: number): {
  readonly headers: readonly string[]
  readonly alignments: readonly TableAlignment[]
  readonly rows: readonly (readonly string[])[]
  readonly nextIndex: number
} | null {
  const headerLine = lines[startIndex]?.trimEnd() ?? ""
  const separatorLine = lines[startIndex + 1]?.trimEnd() ?? ""
  if (!headerLine.includes("|") || !isMarkdownTableSeparator(separatorLine)) {
    return null
  }

  const headers = splitMarkdownTableRow(headerLine)
  const alignments = splitMarkdownTableRow(separatorLine).map(getMarkdownTableAlignment)
  if (headers.length < 2 || alignments.length < 2) {
    return null
  }

  const rows: string[][] = []
  let nextIndex = startIndex + 2
  while (nextIndex < lines.length) {
    const rowLine = lines[nextIndex]?.trimEnd() ?? ""
    if (!rowLine.trim() || !rowLine.includes("|") || isMarkdownTableSeparator(rowLine)) {
      break
    }
    rows.push(splitMarkdownTableRow(rowLine))
    nextIndex += 1
  }

  const columnCount = Math.max(headers.length, alignments.length, ...rows.map((row) => row.length))
  return {
    headers: normalizeMarkdownTableRow(headers, columnCount),
    alignments: normalizeMarkdownTableAlignments(alignments, columnCount),
    rows: rows.map((row) => normalizeMarkdownTableRow(row, columnCount)),
    nextIndex,
  }
}

function renderMarkdownTable(
  table: {
    readonly headers: readonly string[]
    readonly alignments: readonly TableAlignment[]
    readonly rows: readonly (readonly string[])[]
  },
  key: number,
): ReactElement {
  return (
    <div className="markdown-table-wrap" key={key}>
      <table className="markdown-table">
        <thead>
          <tr>
            {table.headers.map((cell, columnIndex) => (
              <th data-align={table.alignments[columnIndex] ?? "left"} key={`header-${columnIndex}`}>
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, rowIndex) => (
            <tr key={`row-${rowIndex}`}>
              {row.map((cell, columnIndex) => (
                <td data-align={table.alignments[columnIndex] ?? "left"} key={`cell-${rowIndex}-${columnIndex}`}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function isMarkdownTableSeparator(line: string): boolean {
  const cells = splitMarkdownTableRow(line)
  return cells.length >= 2 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()))
}

function splitMarkdownTableRow(line: string): string[] {
  const trimmed = line.trim()
  const withoutLeadingPipe = trimmed.startsWith("|") ? trimmed.slice(1) : trimmed
  const row = withoutLeadingPipe.endsWith("|") ? withoutLeadingPipe.slice(0, -1) : withoutLeadingPipe
  const cells: string[] = []
  let cell = ""

  for (let index = 0; index < row.length; index += 1) {
    const character = row[index]
    if (character === "\\" && row[index + 1] === "|") {
      cell += "|"
      index += 1
      continue
    }
    if (character === "|") {
      cells.push(cell.trim())
      cell = ""
      continue
    }
    cell += character
  }

  cells.push(cell.trim())
  return cells
}

function getMarkdownTableAlignment(separatorCell: string): TableAlignment {
  const cell = separatorCell.trim()
  if (cell.startsWith(":") && cell.endsWith(":")) {
    return "center"
  }
  if (cell.endsWith(":")) {
    return "right"
  }
  return "left"
}

function normalizeMarkdownTableRow(cells: readonly string[], columnCount: number): string[] {
  return Array.from({ length: columnCount }, (_, index) => cells[index] ?? "")
}

function normalizeMarkdownTableAlignments(alignments: readonly TableAlignment[], columnCount: number): TableAlignment[] {
  return Array.from({ length: columnCount }, (_, index) => alignments[index] ?? "left")
}

function fallbackMarkdown(plan: ModelingPlan): string {
  return [
    `# ${plan.title}`,
    "",
    `> ${plan.summary}`,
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

function ThinkingCard(): ReactElement {
  return (
    <article className="thinking-card" aria-label="AI가 Blender 작업 계획을 생성하는 중">
      <div className="thinking-orb" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <div>
        <p className="eyebrow">AI PLANNING</p>
        <h2>Blender 장면을 상상하는 중</h2>
        <p>이미지 실루엣, 메시 구조, 재질과 조명, MCP 실행 순서를 조용히 맞추고 있습니다.</p>
      </div>
      <ul className="thinking-steps" aria-hidden="true">
        <li>visual inference</li>
        <li>mesh strategy</li>
        <li>execution graph</li>
      </ul>
    </article>
  )
}

function ledStatusCopy(status: LedStatus): string {
  switch (status) {
    case "checking":
      return "확인 중"
    case "online":
      return "연결됨"
    case "missing":
      return "미설정"
    case "offline":
      return "오프라인"
  }
}


function readImageDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error("첨부 이미지를 읽지 못했습니다."))
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "")
    reader.readAsDataURL(file)
  })
}
