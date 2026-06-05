import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';

afterEach(() => {
  vi.restoreAllMocks();
});

function statusResponse(): Response {
  return new Response(JSON.stringify({
    server: { ok: true, surface: 'blender-ai-web' },
    mcp: { configured: true, ok: true, detail: 'MCP endpoint 연결됨 (HTTP 200)', url: 'http://127.0.0.1:3333/mcp' }
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

describe('Minimal Blender AI workflow UI', () => {
  it('shows only the Blender AI shell, connection LEDs, and disabled execute action before planning', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(statusResponse());

    render(<App />);

    expect(screen.getByRole('heading', { name: /Blender AI/i })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Blender Copilot/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /음성 입력/i })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/서버 현황/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Blender 실행/i })).toBeDisabled();
    expect(await screen.findAllByText(/연결됨/i)).toHaveLength(2);
  });

  it('animates dropped images into the chat stack above the central composer', () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(statusResponse());
    render(<App />);

    const file = new File(['fake-image'], 'chair.png', { type: 'image/png' });
    fireEvent.drop(screen.getByLabelText(/모델 입력 영역/i), {
      dataTransfer: { files: [file] }
    });

    expect(screen.getByText(/chair.png/)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/채팅 상단/);
  });

  it('renders Markdown pipe tables as semantic table layouts', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/mcp/status') {
        return statusResponse();
      }
      if (url === '/api/modeling-plan') {
        return new Response(JSON.stringify({
          plan: {
            id: 'plan_table',
            title: '테이블 계획',
            summary: '표 형식 계획을 렌더링합니다.',
            analysis: ['표 파싱'],
            steps: ['좌석 구성', '재질 지정'],
            safety: '실행 전 승인 필요',
            markdown: '# 테이블 계획\n\n| 단계 | 작업 | 상태 |\n| --- | :---: | ---: |\n| 1 | 좌석 구성 | 완료 |\n| 2 | 재질 지정 | 대기 |',
            tags: ['표', '계획', '렌더링'],
          }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } });
    });

    render(<App />);

    fireEvent.change(screen.getByLabelText(/모델링 요청/i), { target: { value: '표가 있는 계획을 만들어줘' } });
    fireEvent.click(screen.getByRole('button', { name: /작업 계획 생성/i }));

    const table = await screen.findByRole('table');
    expect(within(table).getByRole('columnheader', { name: '단계' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: '작업' })).toBeInTheDocument();
    expect(within(table).getByRole('cell', { name: '재질 지정' })).toBeInTheDocument();
    expect(within(table).getByRole('cell', { name: '대기' })).toBeInTheDocument();
  });

  it('plans from prompt and image data then approves connector execution', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/api/mcp/status') {
        return statusResponse();
      }
      if (url === '/api/modeling-plan') {
        const body = JSON.parse(String(init?.body));
        expect(body.prompt).toContain('레퍼런스 의자');
        expect(body.image?.name).toBe('chair.png');
        expect(body.image?.dataUrl).toMatch(/^data:image\/png;base64,/);
        return new Response(JSON.stringify({
          plan: {
            id: 'plan_test',
            title: '레퍼런스 의자 모델링 플랜',
            summary: '이미지를 바탕으로 의자 실루엣을 구성합니다.',
            analysis: ['이미지 실루엣 분석', '재질 후보 추론'],
            steps: ['좌석 큐브 생성', '다리 4개 배치', '등받이 곡선 추가'],
            safety: '실행 전 승인 필요',
            markdown: '# 레퍼런스 의자 모델링 플랜\n\n> 이미지를 바탕으로 의자 실루엣을 구성합니다.\n\n## 실행 단계\n\n1. 좌석 큐브 생성\n2. 다리 4개 배치',
            tags: ['실루엣', '목재', '의자'],
          }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === '/api/local-connector/execute') {
        const body = JSON.parse(String(init?.body));
        expect(body.approved).toBe(true);
        expect(body.planId).toBe('plan_test');
        return new Response(JSON.stringify({ ok: true, objectCount: 6, connector: 'blender-mcp-socket', message: 'Blender MCP 실행 완료' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } });
    });

    render(<App />);

    fireEvent.change(screen.getByLabelText(/모델링 요청/i), { target: { value: '레퍼런스 의자처럼 만들어줘' } });
    const file = new File(['fake-image'], 'chair.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText(/이미지 첨부/i), { target: { files: [file] } });
    expect(screen.getByText(/chair.png/)).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /chair\.png preview/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /작업 계획 생성/i }));
    expect((await screen.findAllByRole('heading', { name: /레퍼런스 의자 모델링 플랜/i })).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /Blender 실행/i })).toBeEnabled();
    expect(screen.getByLabelText('계획 배지 1')).toHaveValue('실루엣');
    fireEvent.change(screen.getByLabelText('계획 배지 1'), { target: { value: '곡선 실루엣' } });
    expect(screen.getByLabelText('계획 배지 1')).toHaveValue('곡선 실루엣');

    fireEvent.change(screen.getByLabelText(/모델링 요청/i), { target: { value: '등받이를 더 둥글게 수정해줘' } });
    expect(screen.getByRole('button', { name: /수정 계획 재생성/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/플래너 진행 과정 스트림/i)).toHaveTextContent(/Markdown 계획 생성 완료/i);

    fireEvent.click(screen.getByRole('button', { name: /Blender 실행/i }));
    expect((await screen.findAllByText(/Blender MCP 실행 완료/i)).length).toBeGreaterThan(0);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/local-connector/execute', expect.objectContaining({ method: 'POST' })));
  });
});

