import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/mcp/status', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        server: { ok: true, surface: 'blender-ai-web' },
        mcp: { configured: true, ok: true, detail: 'MCP endpoint 연결됨 (HTTP 200)' }
      })
    });
  });
});

test('minimal Blender AI flow plans from prompt and image then executes local connector', async ({ page }) => {
  await page.route('**/api/modeling-plan', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        plan: {
          id: 'plan_browser',
          title: '브라우저 의자 모델링 플랜',
          summary: '이미지와 프롬프트를 바탕으로 의자 실루엣을 구성합니다.',
          analysis: ['이미지 실루엣 분석', '재질 후보 추론'],
          steps: ['좌석 큐브 생성', '다리 4개 배치', '등받이 곡선 추가'],
          safety: '승인 후 로컬 커넥터 실행',
          markdown: '# 브라우저 의자 모델링 플랜\n\n## 실행 단계\n\n1. 좌석 큐브 생성',
          tags: ['실루엣', '목재', '의자']
        }
      })
    });
  });
  await page.route('**/api/local-connector/execute', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, objectCount: 6, connector: 'blender-mcp-socket', message: 'Blender MCP 실행 완료' })
    });
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Blender AI/i })).toBeVisible();
  await expect(page.getByRole('button', { name: /음성 입력/i })).toHaveCount(0);
  await expect(page.getByLabel(/서버 현황/i).getByText(/연결됨/i)).toHaveCount(2);

  await page.getByLabel(/모델링 요청/i).fill('레퍼런스 의자처럼 만들어줘');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'chair.png',
    mimeType: 'image/png',
    buffer: Buffer.from('fake-image')
  });
  await expect(page.getByText(/chair.png/)).toHaveCount(0);
  await expect(page.getByRole('img', { name: /chair\.png preview/i })).toBeVisible();

  await page.getByRole('button', { name: /작업 계획 생성/i }).click();
  await expect(page.getByRole('heading', { name: /브라우저 의자 모델링 플랜/i }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /Blender 실행/i })).toBeEnabled();

  await page.getByRole('button', { name: /Blender 실행/i }).click();
  await expect(page.getByText(/Blender MCP 실행 완료/i)).toBeVisible();
  await page.screenshot({ path: '../.omx/ultrawork-artifacts/browser-blender-ai-plan-execute.png', fullPage: true });
});

test('execute button stays disabled until a generated plan exists', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Blender AI/i })).toBeVisible();
  await expect(page.getByRole('button', { name: /Blender 실행/i })).toBeDisabled();
  await expect(page.getByText(/왜 채팅-first인가/i)).toHaveCount(0);
  await page.screenshot({ path: '../.omx/ultrawork-artifacts/browser-blender-ai-disabled.png', fullPage: true });
});
