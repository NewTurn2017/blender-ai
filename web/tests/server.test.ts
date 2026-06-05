import { describe, expect, it, vi } from 'vitest';
import { BLENDER_MODELING_SYSTEM_PROMPT, createServer } from '../src/server';

async function request(server: ReturnType<typeof createServer>, path: string, init?: RequestInit) {
  return server.fetch(new Request(`http://127.0.0.1${path}`, init));
}

function openAiPlanFetch(plan: {
  readonly title?: string
  readonly summary?: string
  readonly analysis?: readonly string[]
  readonly steps?: readonly string[]
  readonly safety?: string
} = {}) {
  return vi.fn(async (_url: string, init: RequestInit) => {
    expect(init.method).toBe('POST');
    expect(String((init.headers as Record<string, string>)['Authorization'])).toMatch(/^Bearer sk-test/);
    const payload = JSON.parse(String(init.body)) as { messages?: Array<{ content?: unknown }> };
    const systemContent = String(payload.messages?.[0]?.content ?? '');
    if (systemContent.includes('Generate executable Blender Python')) {
      return new Response(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              python: "import bpy\nbpy.ops.mesh.primitive_uv_sphere_add()\nprint('BLENDER_AI_OBJECT_COUNT=1')"
            })
          }
        }]
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            title: plan.title ?? 'AI 미래형 의자 모델링 플랜',
            summary: plan.summary ?? '전문 Blender 시스템 프롬프트로 형태와 재질을 추론했습니다.',
            analysis: plan.analysis ?? ['이미지 레퍼런스 실루엣 분석', '곡면 좌석 재질 추론'],
            steps: plan.steps ?? ['Scene Setup', 'Reference Breakdown', 'Blockout', 'Material & Lighting'],
            safety: plan.safety ?? '승인 후 로컬 커넥터 실행',
            markdown: '# AI 미래형 의자 모델링 플랜\n\n## 실행 단계\n\n1. Scene Setup',
            tags: ['실루엣', '재질', 'MCP']
          })
        }
      }]
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
}

describe('Blender AI local API server', () => {
  it('reports local API and MCP LED status', async () => {
    const upstream = vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.method).toBe('HEAD');
      return new Response('', { status: 200 });
    });
    const server = createServer({
      env: { BLENDER_MCP_SERVER_URL: 'http://127.0.0.1:3333/mcp' },
      fetchImpl: upstream
    });

    const response = await request(server, '/api/mcp/status');
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.server).toEqual({ ok: true, surface: 'blender-ai-web' });
    expect(body.mcp).toMatchObject({
      configured: true,
      ok: true,
      url: 'http://127.0.0.1:3333/mcp'
    });
    expect(body.mcp.detail).toMatch(/HTTP 200/);
    expect(upstream).toHaveBeenCalledOnce();
  });

  it('reports missing MCP configuration for the connection LED', async () => {
    const upstream = vi.fn();
    const server = createServer({ env: {}, fetchImpl: upstream, mcpConfigPath: null });

    const response = await request(server, '/api/mcp/status');
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.server.ok).toBe(true);
    expect(body.mcp).toEqual({
      configured: false,
      ok: false,
      detail: 'BLENDER_MCP_SERVER_URL 또는 config/mcp-servers.local.json 미설정'
    });
    expect(upstream).not.toHaveBeenCalled();
  });

  it('uses local Blender MCP config as the UI status fallback', async () => {
    const upstream = vi.fn();
    const server = createServer({ env: {}, fetchImpl: upstream, mcpConfigPath: '../config/mcp-servers.example.json' });

    const response = await request(server, '/api/mcp/status');
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.server.ok).toBe(true);
    expect(body.mcp.configured).toBe(true);
    expect(body.mcp.transport).toBe('stdio');
    expect(body.mcp.url).toMatch(/blender:\/\/localhost:9876/);
    expect(body.mcp.detail).toMatch(/Blender MCP 설정 발견/);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('rejects non-MCP URLs in MCP status checks', async () => {
    const upstream = vi.fn();
    const server = createServer({
      env: { BLENDER_MCP_SERVER_URL: 'http://127.0.0.1:3333/not-blender' },
      fetchImpl: upstream
    });

    const response = await request(server, '/api/mcp/status');
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.mcp.ok).toBe(false);
    expect(body.mcp.detail).toMatch(/MCP endpoint/);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('returns current Blender scene components through the local scene endpoint', async () => {
    const blenderSceneReader = vi.fn(async () => ({
      name: 'Scene',
      objectCount: 2,
      materialsCount: 1,
      objects: [
        { name: 'BlenderAI_BaseSphere', type: 'MESH', location: [0, 0, 1.2] },
        { name: 'Area', type: 'LIGHT', location: [1, -2, 3] }
      ]
    }));
    const server = createServer({ env: {}, fetchImpl: vi.fn(), blenderSceneReader });

    const response = await request(server, '/api/blender/scene');
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.scene.objectCount).toBe(2);
    expect(body.scene.objects[0].name).toBe('BlenderAI_BaseSphere');
    expect(blenderSceneReader).toHaveBeenCalledOnce();
  });
});

describe('local Blender connector workflow API', () => {
  it('rejects malformed local connector execution payload', async () => {
    const server = createServer({ env: {}, fetchImpl: vi.fn() });

    const response = await request(server, '/api/local-connector/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approved: false, steps: [] })
    });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.error).toMatch(/approved plan/i);
    expect(JSON.stringify(body)).not.toContain('sk-');
  });

  it('rejects forged approval for an unknown generated plan', async () => {
    const server = createServer({ env: {}, fetchImpl: vi.fn() });

    const response = await request(server, '/api/local-connector/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approved: true, planId: 'made_up', steps: ['delete all objects', 'run python'] })
    });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.error).toMatch(/generated approved plan/i);
  });

  it('generates an expert Blender system-prompt plan with image analysis fields', async () => {
    const server = createServer({ env: { OPENAI_API_KEY: 'sk-test' }, fetchImpl: openAiPlanFetch() });

    const response = await request(server, '/api/modeling-plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: '대충 미래형 의자 만들어줘',
        image: {
          name: 'chair.png',
          type: 'image/png',
          size: 12,
          dataUrl: 'data:image/png;base64,ZmFrZQ=='
        }
      })
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.plan.summary).toMatch(/전문 Blender 시스템 프롬프트/);
    expect(body.plan.analysis[0]).toMatch(/이미지 레퍼런스/);
    expect(body.plan.steps.join('\n')).toMatch(/Reference Breakdown/);
    expect(body.plan.executionPrompt).toContain(BLENDER_MODELING_SYSTEM_PROMPT);
    expect(body.plan.executionPrompt).toContain('USER_REQUEST: 대충 미래형 의자 만들어줘');
    expect(body.plan.executionPrompt).toContain('브라우저가 전달한 이미지 데이터 포함');
    expect(body.plan.markdown).toMatch(/^#/);
    expect(body.plan.tags).toContain('실루엣');
  });

  it('tries the requested premium model before configured fallbacks', async () => {
    const attemptedModels: string[] = [];
    const upstream = vi.fn(async (_url: string, init: RequestInit) => {
      const payload = JSON.parse(String(init.body)) as { model: string };
      attemptedModels.push(payload.model);
      if (payload.model === 'gpt-5.5') {
        return new Response(JSON.stringify({ error: { message: 'model not found', code: 'model_not_found' } }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          title: '고급 모델 fallback 플랜',
          summary: 'fallback 모델이 전문 계획을 완성했습니다.',
          analysis: ['fallback 분석'],
          steps: ['fallback step'],
          safety: '승인 후 실행'
        }) } }]
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const server = createServer({
      env: { OPENAI_API_KEY: 'sk-test', OPENAI_MODEL: 'gpt-5.5', OPENAI_MODEL_FALLBACKS: 'gpt-4.1,gpt-4o' },
      fetchImpl: upstream
    });

    const response = await request(server, '/api/modeling-plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '고급 모델로 계획해줘' })
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.plan.title).toBe('고급 모델 fallback 플랜');
    expect(attemptedModels).toEqual(['gpt-5.5', 'gpt-4.1']);
  });

  it('rejects tampered steps for a generated plan', async () => {
    const server = createServer({ env: { OPENAI_API_KEY: 'sk-test' }, fetchImpl: openAiPlanFetch() });
    const planResponse = await request(server, '/api/modeling-plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '작은 탑 만들어줘' })
    });
    const planBody = (await planResponse.json()) as { plan: { id: string; steps: string[] } };

    const response = await request(server, '/api/local-connector/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approved: true, planId: planBody.plan.id, steps: ['다른 단계'] })
    });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.error).toMatch(/steps/i);
  });

  it('executes only a valid generated and approved plan once', async () => {
    const blenderExecutor = vi.fn(async () => ({ objectCount: 1, output: 'BLENDER_AI_OBJECT_COUNT=1' }));
    const server = createServer({ env: { OPENAI_API_KEY: 'sk-test' }, fetchImpl: openAiPlanFetch(), blenderExecutor });
    const planResponse = await request(server, '/api/modeling-plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '둥근 의자 만들어줘', image: { name: 'chair.png', type: 'image/png', size: 10 } })
    });
    const planBody = (await planResponse.json()) as { plan: { id: string; steps: string[] } };

    const response = await request(server, '/api/local-connector/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approved: true, planId: planBody.plan.id, steps: planBody.plan.steps })
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.message).toMatch(/Blender MCP 실행 완료/);
    expect(body.connector).toBe('blender-mcp-socket');
    expect(body.objectCount).toBe(1);
    expect(blenderExecutor).toHaveBeenCalledOnce();

    const replay = await request(server, '/api/local-connector/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approved: true, planId: planBody.plan.id, steps: planBody.plan.steps })
    });
    expect(replay.status).toBe(400);
  });
});
