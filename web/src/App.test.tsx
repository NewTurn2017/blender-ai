import { render, screen } from "@testing-library/react"
import React from "react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { App } from "./App"

afterEach(() => {
  vi.restoreAllMocks()
})

describe("Blender AI web UI", () => {
  it("renders the minimal Blender AI shell without voice controls or side copy", () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          server: { ok: true, surface: "blender-ai-web" },
          mcp: { configured: false, ok: false, detail: "BLENDER_MCP_SERVER_URL 미설정" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    )

    render(React.createElement(App))

    expect(screen.getByRole("heading", { name: /Blender AI/i })).toBeInTheDocument()
    expect(screen.getByLabelText(/모델링 요청/i)).toBeInTheDocument()
    expect(screen.getByLabelText(/이미지 첨부/i)).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /음성 입력/i })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: /Blender 실행/i })).toBeDisabled()
    expect(screen.queryByText(/왜 채팅-first인가/i)).not.toBeInTheDocument()
  })
})
