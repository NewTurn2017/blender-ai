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

type LedStatus = "checking" | "online" | "offline" | "missing"
type WorkflowStatus = "idle" | "planning" | "planned" | "executing" | "complete" | "error"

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

export function App(): ReactElement {
  const [prompt, setPrompt] = useState("")
  const [image, setImage] = useState<AttachedImage | null>(null)
  const [plan, setPlan] = useState<ModelingPlan | null>(null)
  const [status, setStatus] = useState<WorkflowStatus>("idle")
  const [notice, setNotice] = useState<string | null>(null)
  const [connection, setConnection] = useState<ConnectionState>(INITIAL_CONNECTION)
  const [isDraggingImage, setIsDraggingImage] = useState(false)

  useEffect(() => {
    void refreshConnections()
  }, [])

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
    setPlan(null)
    setStatus("idle")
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

  async function generatePlan(): Promise<void> {
    if (!prompt.trim()) {
      setStatus("error")
      setNotice("모델 요청을 입력해 주세요.")
      return
    }

    setStatus("planning")
    setNotice(null)
    setPlan(null)
    try {
      const imagePayload = image
        ? {
            name: image.file.name,
            type: image.file.type,
            size: image.file.size,
            dataUrl: await readImageDataUrl(image.file),
          }
        : undefined

      const response = await fetch("/api/modeling-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt,
          ...(imagePayload ? { image: imagePayload } : {}),
        }),
      })
      const body = (await response.json()) as Partial<PlanResponse> & { readonly error?: string }
      if (!response.ok || !body.plan) {
        throw new Error(body.error ?? "작업 계획 생성에 실패했습니다.")
      }
      setPlan(body.plan)
      setStatus("planned")
      setNotice("전문 Blender 시스템 프롬프트로 실행 계획을 만들었습니다.")
    } catch (error) {
      setStatus("error")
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
    try {
      const response = await fetch("/api/local-connector/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approved: true, planId: plan.id, steps: plan.steps }),
      })
      const body = (await response.json()) as Partial<ExecuteResponse> & { readonly error?: string }
      if (!response.ok || !body.ok) {
        throw new Error(body.error ?? "Blender 로컬 커넥터 실행에 실패했습니다.")
      }
      setStatus("complete")
      setNotice(`${body.message} · 생성/수정 오브젝트 ${body.objectCount ?? 0}개`)
      void refreshConnections()
    } catch (error) {
      setStatus("error")
      setNotice(error instanceof Error ? error.message : "Blender 로컬 커넥터 실행에 실패했습니다.")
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
          </div>
        </header>

        <HeartbeatWave state={status} />

        <section className="chat-stack" aria-live="polite">
          {image ? (
            <article className="attachment-chip">
              <span className="attachment-icon">IMG</span>
              <span>
                <strong>{image.file.name}</strong>
                <small>{formatBytes(image.file.size)}</small>
              </span>
              <button type="button" aria-label="첨부 이미지 제거" onClick={() => setImage(null)}>
                ×
              </button>
            </article>
          ) : null}
          {status === "planning" ? <ThinkingCard /> : null}

          {plan ? <PlanCard plan={plan} /> : null}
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
              <button type="submit" className="primary-action" disabled={status === "planning" || !prompt.trim()}>
                {status === "planning" ? "계획 생성 중" : "작업 계획 생성"}
              </button>
              <button type="button" className="approve-action" disabled={!plan || status === "executing"} onClick={() => void executePlan()}>
                {status === "executing" ? "Blender 실행 중" : "Blender 실행"}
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

function PlanCard(props: { readonly plan: ModelingPlan }): ReactElement {
  return (
    <article className="plan-card compact-plan" aria-label="생성된 Blender 작업 계획">
      <p className="eyebrow">AI PLAN SEALED</p>
      <h2>{props.plan.title}</h2>
      <p>{props.plan.summary}</p>
      <div className="plan-seal">
        <span>형태 분석</span>
        <span>재질 추론</span>
        <span>MCP 실행 패키지</span>
      </div>
      <p className="safety-copy">{props.plan.safety}</p>
    </article>
  )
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

function formatBytes(size: number): string {
  if (size < 1024) {
    return `${size} B`
  }
  if (size < 1024 * 1024) {
    return `${Math.round(size / 102.4) / 10} KB`
  }
  return `${Math.round(size / 1024 / 102.4) / 10} MB`
}

function readImageDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error("첨부 이미지를 읽지 못했습니다."))
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "")
    reader.readAsDataURL(file)
  })
}
