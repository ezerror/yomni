import { test, expect } from '@playwright/test';

test('switching the preview language updates the document language', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('tab', { name: 'EN', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.getByRole('tab', { name: '中文', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
});

test('workspace chat inherits automatic and custom conversation dimensions', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto('/tests/fixtures/sidebar-conversation-preview.html');
  const shell = page.locator('.yomni-chat-app[data-variant="workspace"]');
  await expect(shell).toHaveCSS('--yomni-conversation-width', 'calc(860px + 2 * 20px)');
  await page.setViewportSize({ width: 1440, height: 800 });
  await expect(shell).toHaveCSS('--yomni-conversation-width', 'calc(1120px + 2 * 20px)');
  await page.locator('.yomni-scope').evaluate(scope => {
    (scope as HTMLElement).style.setProperty('--yomni-conversation-width', '1080px');
    (scope as HTMLElement).style.setProperty('--yomni-conversation-padding', '24px');
  });
  await expect(shell).toHaveCSS('--yomni-conversation-width', '1080px');
  await expect(shell).toHaveCSS('--yomni-conversation-padding', '24px');
});

test('workspace composer follows both transcript edges with a scrollbar', async ({ page }) => {
  await page.goto('/tests/fixtures/chat-viewport-width.html');
  const viewport = page.locator('.conversation-scroller .messages');
  await expect(viewport).toHaveCSS('scrollbar-gutter', 'stable both-edges');
  for (const width of [1440, 700, 500, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(() => viewport.evaluate(element => {
      const transcript = element.querySelector('.standard-conversation')!.getBoundingClientRect();
      const composer = element.closest('.workspace')!.querySelector('.composer-with-accessory')!.getBoundingClientRect();
      return Math.max(Math.abs(transcript.left - composer.left), Math.abs(transcript.right - composer.right));
    })).toBeLessThan(1);
  }
});

test('motion preferences persist while preserving interactive drafts', async ({ page }) => {
  await page.goto('/#/sample/theme');
  const draft = page.getByRole('textbox', { name: '补充回答', exact: true });
  await draft.fill('保持输入');
  await page.locator('summary').filter({ hasText: '动画' }).click();
  for (const [label, option] of [['动画速度', '快速'], ['动画幅度', '轻微'], ['动画', '减少动态效果']]) {
    await page.getByRole('combobox', { name: label, exact: true }).click();
    await page.getByRole('option', { name: option, exact: true }).click();
    await expect(draft).toHaveValue('保持输入');
  }
  await expect(page.locator('.site-root')).toHaveAttribute('data-motion', 'reduced');
  await page.reload();
  await page.locator('summary').filter({ hasText: '动画' }).click();
  await expect(page.getByRole('combobox', { name: '动画速度', exact: true })).toContainText('快速');
  await expect(page.getByRole('combobox', { name: '动画幅度', exact: true })).toContainText('轻微');
  await expect(page.locator('.site-root')).toHaveAttribute('data-motion', 'reduced');
});

test('chat side panel opens and closes without breaking message and composer alignment', async ({ page }) => {
  await page.goto('/#/sample/chat');
  await page.getByRole('button', { name: '4+4', exact: true }).click();
  await page.getByRole('button', { name: '打开侧边面板', exact: true }).click();
  await expect(page.locator('.yomni-chat-side-panel')).toBeVisible();
  for (const width of [1800, 1100, 800]) {
    await page.setViewportSize({ width, height: 1100 });
    await expect.poll(() => page.locator('.yomni-chat-app').evaluate(node => {
      const panel = node.querySelector('.yomni-chat-side-panel')!.getBoundingClientRect();
      const app = node.getBoundingClientRect();
      return panel.left >= app.left && panel.right <= app.right + 1;
    })).toBe(true);
    await expect.poll(() => page.locator('.yomni-chat-app').evaluate(node => {
      const list = node.querySelector('.yomni-chat-message-list')!, input = node.querySelector('.yomni-prompt-input')!;
      const a = list.getBoundingClientRect(), b = input.getBoundingClientRect(), css = getComputedStyle(list);
      return Math.max(Math.abs(a.left + parseFloat(css.paddingLeft) - b.left), Math.abs(a.right - parseFloat(css.paddingRight) - b.right));
    })).toBeLessThan(1);
  }
  await page.getByRole('button', { name: '关闭侧边面板', exact: true }).click();
  await expect(page.locator('.yomni-chat-side-panel')).toHaveCount(0);
});

test('chat attachments can be selected, removed and retained on the sent message', async ({ page }) => {
  await page.goto('/#/sample/chat');
  await page.locator('.yomni-prompt-input input[type="file"]').setInputFiles([
    { name: 'news.txt', mimeType: 'text/plain', buffer: Buffer.from('News preview') },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Notes') },
  ]);
  await expect(page.locator('.yomni-chat-composer-dock .yomni-chat-attachment')).toHaveCount(2);
  await page.getByRole('button', { name: '移除附件: notes.txt', exact: true }).click();
  await page.locator('.yomni-prompt-input textarea').fill('整理附件新闻');
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
  await expect(page.locator('.yomni-chat-composer-dock .yomni-chat-attachment')).toHaveCount(0);
  await expect(page.locator('.yomni-chat-message[data-role="user"] .yomni-chat-attachment')).toContainText('news.txt');
  await expect(page.locator('.yomni-chat-message[data-role="user"]')).not.toContainText('notes.txt');
  await page.getByRole('button', { name: '停止生成', exact: true }).click();
});

test('message style changes independently and persists into chat', async ({ page }) => {
  await page.goto('/#/sample/theme');
  await page.getByRole('combobox', { name: '用户消息', exact: true }).click();
  await page.getByRole('option', { name: '纯文本', exact: true }).click();
  await expect(page.locator('.site-root')).toHaveAttribute('data-execution-style', 'standard');
  await page.goto('/#/sample/chat');
  await page.getByRole('button', { name: '4+4', exact: true }).click();
  await expect(page.locator('.yomni-chat-message[data-role="user"]')).toHaveAttribute('data-variant', 'plain');
  await expect(page.locator('.yomni-chat-message[data-role="user"]>div')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await page.reload();
  await expect(page.locator('.site-root')).toHaveAttribute('data-message-style', 'plain');
});

for (const scenario of ['搜索失败后重试', '读取失败后重试']) {
  test(`news demo ${scenario} preserves the failed tool and requests approval on retry`, async ({ page }) => {
    await page.goto('/#/sample/chat');
    await page.getByRole('combobox', { name: '新闻演示场景', exact: true }).click();
    await page.getByRole('option', { name: scenario, exact: true }).click();
    await page.getByRole('button', { name: '今日新闻', exact: true }).first().click();
    if (scenario.startsWith('读取')) await page.getByRole('button', { name: '允许一次', exact: true }).click();
    await expect(page.locator('.yomni-tool-execution[data-state="failed"]')).toBeVisible();
    await expect(page.getByRole('alert')).toContainText('失败');
    await expect(page.getByRole('region', { name: '执行审批', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '重新尝试', exact: true }).click();
    await expect(page.getByRole('region', { name: '执行审批', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '允许一次', exact: true }).click();
    await expect(page.getByText('以下是今日新闻的模拟摘要，已展示网络搜索和网页读取的过程。')).toBeVisible();
  });
}

test('chat projects create, rename, move conversations and remove without deleting history', async ({ page }) => {
  await page.goto('/#/sample/chat');
  await page.getByRole('button', { name: '新建项目', exact: true }).click();
  await page.getByRole('textbox', { name: '项目名称', exact: true }).fill('Research');
  await page.getByRole('button', { name: '保存项目', exact: true }).click();
  await expect(page.locator('.yomni-conversation-list-item')).toHaveCount(0);
  await page.getByRole('button', { name: 'Default', exact: true }).click();
  await page.getByRole('button', { name: '4+4', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '项目', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Research', exact: true }).click();
  await expect(page.getByRole('button', { name: '4+4', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Research', exact: true }).click();
  await page.getByRole('button', { name: '4+4', exact: true }).click();
  await expect(page.locator('.yomni-chat-message-list')).toContainText('8');
  await page.getByRole('button', { name: 'Research', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
  await page.getByRole('textbox', { name: '项目名称', exact: true }).fill('News');
  await page.getByRole('button', { name: '保存项目', exact: true }).click();
  await page.getByRole('button', { name: 'News', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '移除项目', exact: true }).click();
  await expect(page.getByRole('button', { name: 'News', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '4+4', exact: true }).click();
  await expect(page.locator('.yomni-chat-message-list')).toContainText('8');
  await page.getByRole('button', { name: '打开项目', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Default', exact: true }).click();
  await expect(page.getByRole('button', { name: '4+4', exact: true })).toHaveCount(0);
});

test('chat sidebar archives and restores without losing messages and filters pinned conversations', async ({ page }) => {
  await page.goto('/#/sample/chat');
  const conversation = page.getByRole('button', { name: '4+4', exact: true });
  await conversation.click();
  await expect(page.locator('.yomni-chat-message-list')).toContainText('8');
  await conversation.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '归档', exact: true }).click();
  await expect(conversation).toHaveCount(0);
  await expect(page.locator('.yomni-chat-message-list')).toContainText('8');
  await page.getByRole('button', { name: '显示已归档', exact: true }).click();
  await expect(conversation).toBeVisible();
  await conversation.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '取消归档', exact: true }).click();
  await expect(conversation).toHaveCount(0);
  await page.getByRole('button', { name: '显示已归档', exact: true }).click();
  await conversation.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '置顶', exact: true }).click();
  await page.getByRole('button', { name: '仅显示置顶', exact: true }).click();
  await expect(page.locator('.yomni-conversation-list-item')).toHaveCount(1);
  await expect(conversation).toBeVisible();
  await conversation.click();
  await expect(page.locator('.yomni-chat-message-list')).toContainText('8');
});

test('chat generation stops at approval and retries with a fresh approval', async ({ page }) => {
  await page.goto('/#/sample/chat');
  await page.getByRole('button', { name: '今日新闻', exact: true }).first().click();
  await expect(page.getByRole('region', { name: '执行审批', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '停止生成', exact: true }).click();
  await expect(page.getByRole('region', { name: '执行审批', exact: true })).toHaveCount(0);
  await expect(page.getByText('已停止生成。', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '发送消息', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '重新尝试', exact: true }).click();
  await expect(page.getByRole('region', { name: '执行审批', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '允许一次', exact: true }).click();
  await expect(page.getByText('以下是今日新闻的模拟摘要，已展示网络搜索和网页读取的过程。')).toBeVisible();
});

test('chat composer and message content share measured edges across viewport widths', async ({ page }) => {
  await page.goto('/#/sample/chat');
  await page.getByRole('button', { name: '今日新闻', exact: true }).first().click();
  await expect(page.getByRole('region', { name: '执行审批', exact: true })).toBeVisible();
  for (const width of [1600, 1100, 800]) {
    await page.setViewportSize({ width, height: 1100 });
    await expect.poll(async () => page.evaluate(() => {
      const list = document.querySelector('.yomni-chat-message-list')!;
      const input = document.querySelector('.yomni-prompt-input')!;
      const l = list.getBoundingClientRect(), i = input.getBoundingClientRect(), css = getComputedStyle(list);
      return Math.max(Math.abs(l.left + parseFloat(css.paddingLeft) - i.left), Math.abs(l.right - parseFloat(css.paddingRight) - i.right));
    })).toBeLessThan(1);
  }
  await page.getByRole('button', { name: '允许一次', exact: true }).click();
  await expect(page.getByRole('region', { name: '执行审批', exact: true })).toHaveCount(0);
  await expect(page.getByText('以下是今日新闻的模拟摘要，已展示网络搜索和网页读取的过程。')).toBeVisible();
  await page.setViewportSize({ width: 1600, height: 1100 });
  await page.getByRole('button', { name: '新对话', exact: true }).click();
  await page.locator('.yomni-chat-app').screenshot({ path: 'test-results/chat-layout.png' });
});

test('cancelling an activity question never proceeds to the read step', async ({ page }) => {
  await page.goto('/#/components/agent-activity');
  await page.getByRole('button', { name: '取消回答', exact: true }).click();
  await expect(page.locator('.yomni-agent-activity')).toHaveAttribute('data-status', 'denied');
  await page.locator('.yomni-agent-activity-toggle').click();
  await expect(page.getByText('已取消，本次没有提供答案。', { exact: true })).toBeVisible();
  await expect(page.getByText('读取来源网页', { exact: true })).toHaveCount(0);
});

test('activity stays expanded while waiting and collapses after the reply completes', async ({ page }) => {
  await page.goto('/#/components/agent-activity');
  const answer = page.getByRole('textbox', { name: '补充回答' });
  await expect(answer).toBeVisible();
  await answer.fill('先看科技新闻');
  const activity = page.locator('.yomni-agent-activity');
  const toggle = activity.locator('.yomni-agent-activity-toggle');
  await expect(toggle).toHaveAttribute('aria-disabled', 'true');
  await toggle.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(answer).toHaveValue('先看科技新闻');
  await expect(answer).toBeVisible();
  await page.getByRole('button', { name: '提交回答', exact: true }).click();
  await expect(activity).toHaveAttribute('data-status', 'complete');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.press('Enter');
  await expect(answer).toHaveValue('先看科技新闻');
  await expect(answer).toBeDisabled();
});

test('theme execution preview preserves input when expansion changes and resets explicitly', async ({ page }) => {
  await page.goto('/#/sample/theme');
  const preview = page.getByRole('region', { name: '执行效果预览', exact: true });
  const expansion = page.getByRole('combobox', { name: '执行过程展开方式', exact: true });
  const viewport = preview.locator('.yomni-agent-activity-viewport');
  const answer = preview.getByRole('textbox', { name: '补充回答' });
  await answer.fill('关注科技新闻');
  await answer.evaluate(node => { node.dataset.identity = 'original'; });
  for (const option of ['固定区域内滚动', '完整展开，与正文连续', '固定区域内滚动']) {
    await expansion.click();
    await page.getByRole('option', { name: option, exact: true }).click();
    await expect(expansion).toHaveText(option);
    await expect(viewport).toHaveAttribute('data-overflow', 'expanded');
    await expect(answer).toHaveValue('关注科技新闻');
    await expect(answer).toHaveAttribute('data-identity', 'original');
    await expect(answer).toBeEnabled();
  }
  await preview.getByRole('button', { name: '提交回答', exact: true }).click();
  await expect(preview.getByRole('button', { name: '预览过程已完成', exact: true })).toBeVisible();
  await expect(viewport).toHaveAttribute('data-overflow', 'scroll');
  await preview.getByRole('button', { name: '用户问答', exact: true }).press('Enter');
  await expect(answer).toBeDisabled();
  await expect(answer).toHaveValue('关注科技新闻');
  await preview.getByRole('button', { name: '重置预览', exact: true }).click();
  await expect(answer).toBeEnabled();
  await expect(answer).toHaveValue('');
  await expect(viewport).toHaveAttribute('data-overflow', 'expanded');
});

test('complete theme imports, persists and exports mode and accent', async ({ page }) => {
  await page.goto('/#/sample/theme');
  await page.getByLabel('导入配置', { exact: true }).setInputFiles({ name: 'theme.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ version: 2, mode: 'dark', accent: '#a855f7', appearance: { layout: 'connected', execution: 'standard' } })) });
  await page.reload();
  await expect(page.locator('.site-root')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('.site-root')).toHaveAttribute('data-execution-style', 'standard');
  expect(await page.locator('.site-root').evaluate(node => getComputedStyle(node).getPropertyValue('--yomni-accent').trim())).toBe('#a855f7');
  await page.locator('summary').filter({ hasText: '导入、导出与重置' }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出配置', exact: true }).click();
  const stream = await (await downloading).createReadStream();
  const chunks = [];
  for await (const chunk of stream!) chunks.push(chunk);
  expect(JSON.parse(Buffer.concat(chunks).toString())).toMatchObject({ version: 2, mode: 'dark', accent: '#a855f7', appearance: { layout: 'connected', execution: 'standard' } });
});

test('appearance preset, overrides and import survive reload', async ({ page }) => {
  await page.goto('/#/sample/theme');
  await page.getByRole('button', { name: 'Codex', exact: true }).click();
  await expect(page.locator('.site-root')).toHaveAttribute('data-layout', 'connected');
  await expect(page.locator('.site-root')).toHaveAttribute('data-execution-style', 'standard');
  const expansion = page.getByRole('combobox', { name: '执行过程展开方式', exact: true });
  await expansion.click();
  await page.getByRole('option', { name: '固定区域内滚动', exact: true }).click();
  await page.reload();
  await expect(page.locator('.site-root')).toHaveAttribute('data-layout', 'connected');
  await expect(expansion).toHaveText('固定区域内滚动');
  await page.getByLabel('导入配置', { exact: true }).setInputFiles({ name: 'appearance.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ version: 1, appearance: { layout: 'separated', panelGap: 22, execution: 'standard' } })) });
  await expect(page.locator('.site-root')).toHaveAttribute('data-layout', 'separated');
  await expect(page.locator('.site-root')).toHaveAttribute('data-execution-style', 'standard');
  await page.locator('summary').filter({ hasText: '尺寸与形状' }).click();
  await expect(page.getByRole('spinbutton', { name: '两栏间距', exact: true })).toHaveValue('22');
});


test('chat follows growing activity without pulling readers away from history', async ({ page }) => {
  await page.goto('/#/sample/chat');
  await page.locator('.yomni-prompt-input textarea').fill('请查询今日新闻。背景信息：'.repeat(160));
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
  const stage = page.locator('.yomni-chat-stage');
  await expect.poll(() => stage.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThan(25);
  await stage.evaluate(node => { node.scrollTop = 0; });
  await expect.poll(() => stage.evaluate(node => node.scrollTop)).toBe(0);
  await expect(page.getByRole('button', { name: '允许一次', exact: true })).toBeVisible();
  await expect.poll(() => stage.evaluate(node => node.scrollTop)).toBe(0);
  await stage.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await page.getByRole('button', { name: '允许一次', exact: true }).click();
  await expect(page.getByText('以下是今日新闻的模拟摘要，已展示网络搜索和网页读取的过程。', { exact: true })).toBeVisible();
  await expect.poll(() => stage.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThan(25);
});


test('conversation rename uses the themed dialog and preserves content on cancel', async ({ page }) => {
  await page.goto('/#/sample/chat');
  const conversation = page.getByRole('button', { name: '4+4', exact: true });
  await conversation.click();
  await conversation.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '重命名对话', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox', { name: '对话名称', exact: true }).fill('   ');
  await expect(dialog.getByRole('button', { name: '保存名称', exact: true })).toBeDisabled();
  await dialog.getByRole('textbox', { name: '对话名称', exact: true }).fill('算术记录');
  await dialog.getByRole('textbox', { name: '对话名称', exact: true }).press('Enter');
  await expect(dialog).toHaveCount(0);
  const renamed = page.getByRole('button', { name: '算术记录', exact: true });
  await expect(renamed).toBeVisible();
  await expect(page.locator('.yomni-chat-message[data-role="assistant"]')).toContainText('8');
  await renamed.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
  await dialog.getByRole('textbox', { name: '对话名称', exact: true }).fill('未保存');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(renamed).toBeVisible();
});


test('project submenu flips inside the viewport near its right edge', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 650 });
  await page.goto('/#/sample/chat');
  const conversation = page.getByRole('button', { name: '4+4', exact: true, includeHidden: true });
  await conversation.dispatchEvent('contextmenu', { clientX: 780, clientY: 560, bubbles: true });
  await page.getByRole('menuitem', { name: '项目', exact: true }).hover();
  const submenu = page.getByRole('menu', { name: '项目', exact: true });
  await expect(submenu).toBeVisible();
  await expect.poll(() => submenu.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return rect.left >= 7 && rect.top >= 7 && rect.right <= window.innerWidth - 7 && rect.bottom <= window.innerHeight - 7;
  })).toBe(true);
  await submenu.getByRole('menuitem', { name: '从项目中移除', exact: true }).click();
  await expect(conversation).toHaveCount(0);
});


test('narrow chat exposes project and conversation navigation', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 750 });
  await page.goto('/#/sample/chat');
  const open = page.getByRole('button', { name: '打开会话侧栏', exact: true });
  await expect(open).toBeVisible();
  await open.click();
  await expect(page.getByRole('button', { name: '4+4', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '4+4', exact: true }).click();
  await page.getByRole('button', { name: '关闭会话侧栏', exact: true }).click();
  await expect(page.locator('.yomni-chat-message[data-role="assistant"]')).toContainText('8');
  await expect(open).toHaveAttribute('aria-expanded', 'false');
  await open.click();
  await page.getByRole('button', { name: '4+4', exact: true }).focus();
  await page.keyboard.press('Escape');
  await expect(open).toHaveAttribute('aria-expanded', 'false');
  await expect(open).toBeFocused();
});


test('CSS tool animation follows speed while reduced motion takes priority', async ({ page }) => {
  await page.addInitScript(() => { if (!localStorage.getItem('packages/ui-appearance')) localStorage.setItem('packages/ui-appearance', JSON.stringify({ motionSpeed: 2 })); });
  await page.goto('/#/components/tools/web_search');
  await expect(page.locator('.yomni-tool-execution-detail')).toHaveCSS('animation-duration', '0.1s');
  await page.getByRole('combobox', { name: '执行状态', exact: true }).click();
  await page.getByRole('option', { name: '持续等待', exact: true }).click();
  await expect(page.locator('.yomni-tool-execution-spin').first()).toHaveCSS('animation-duration', '0.5s');
  await page.evaluate(() => localStorage.setItem('packages/ui-appearance', JSON.stringify({ motionSpeed: 2, motion: 'reduced' })));
  await page.reload();
  await expect(page.locator('.yomni-tool-execution-detail')).toHaveCSS('animation-duration', '1e-06s');
});

test('panel dock preview switches and closes tabs through shared primitives', async ({ page }) => {
  await page.goto('/#/components/panel-dock');
  const dock = page.locator('.yomni-panel-dock');
  await expect(dock).toBeVisible();
  await expect(dock.getByText('交互式终端', { exact: true })).toBeVisible();
  await dock.getByRole('tab', { name: '笔记', exact: true }).click();
  await expect(dock.getByText('项目笔记', { exact: true })).toBeVisible();
  await dock.getByRole('button', { name: '关闭标签', exact: true }).nth(1).click();
  await dock.getByRole('button', { name: '关闭标签', exact: true }).click();
  await expect(dock.getByRole('heading', { name: '打开面板', exact: true })).toBeVisible();
  const launcher = dock.locator('.yomni-panel-dock-launcher');
  await launcher.press('End');
  await expect(launcher.getByRole('button', { name: /^笔记/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dock.getByRole('tabpanel')).toContainText('项目笔记');
  await expect(dock.getByRole('tab', { name: '笔记', exact: true })).toBeFocused();
  await dock.getByRole('button', { name: '关闭标签', exact: true }).click();
  await launcher.press('1');
  await expect(dock.getByRole('tabpanel')).toContainText('交互式终端');
  await expect(dock.getByRole('tab', { name: '终端', exact: true })).toBeFocused();
  await expect.poll(() => dock.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
});
