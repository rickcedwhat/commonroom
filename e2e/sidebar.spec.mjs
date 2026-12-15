import { test as base, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const test = base.extend({
  workspace: async ({ page }, use) => {
    const temp = await mkdtemp(join(tmpdir(), 'commonroom-browser-'));
    const directory = join(temp, 'project');
    const config = join(temp, 'projects.json');
    const state = join(temp, 'state.json');
    const createdAt = new Date().toISOString();
    const path = 'demo.ts';
    const projectId = 'fixture';
    let child;
    try {
      await mkdir(directory);
      await writeFile(join(directory, path), 'const ready = true;\n');
      await writeFile(config, JSON.stringify({ projects: [{ id: projectId, directory }] }));
      const messages = ['Keep this?', 'Please verify.', 'Looks good.'].map((text, i) => ({
        id: 'msg-' + i, text, author: i ? 'Codex' : 'Cedrick', source: i ? 'agent' : 'ui', createdAt,
      }));
      const thread = { id: 'discussion', projectId, path, status: 'open', createdAt, messages,
        anchor: { kind: 'line', line: 1, endLine: 1, uncertain: false } };
      const events = messages.map(({ id, author }, i) => ({
        id, projectId, path, threadId: thread.id, kind: i ? 'reply' : 'thread', createdAt, actor: author,
      }));
      await writeFile(state, JSON.stringify({ events, threads: [thread] }));
      child = spawn(process.execPath, ['server.mjs'], {
        env: { ...process.env, NODE_ENV: 'production', PORT: '0',
          LOCAL_DEV_DASHBOARD_CONFIG: config, COMMONROOM_STATE_PATH: state },
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      const output = createInterface({ input: child.stdout });
      let origin;
      for await (const line of output) {
        origin = line.match(/^Commonroom: (http:\/\/127\.0\.0\.1:\d+)$/)?.[1];
        if (origin) break;
      }
      if (!origin) throw new Error('Fixture server did not start');
      await page.goto(origin + '/?project=fixture&file=demo.ts');
      await expect(page.locator('.monaco-editor .view-line').first()).toBeVisible();
      await expect(page.locator('.event-row')).toHaveCount(3);
      // Add context from a second client so the normal poll sees a changed snapshot.
      await use(async () => {
        const response = await page.request.post(origin + '/api/context', {
          data: { project: projectId, title: 'Decision', text: 'Keep this.' },
        });
        expect(response.status()).toBe(201);
      });
    } finally {
      if (child?.pid && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill();
        await exited;
      }
      await rm(temp, { recursive: true, force: true });
    }
  },
});

test('Activity keeps the correct menu trigger and timestamp on repeated paths', async ({ page, workspace }) => {
  const row = page.locator('[data-event-id="msg-1"]');
  const trigger = row.locator('.activity-more');
  await row.hover();
  await trigger.click();
  await expect(page.getByRole('button', { name: 'Copy path' })).toBeFocused();
  await workspace();
  await expect(page.locator('.event-row')).toHaveCount(4);
  await expect(trigger).toBeFocused();
  const time = row.locator('.time-stamp');
  await time.focus();
  await workspace();
  await expect(page.locator('.event-row')).toHaveCount(5);
  await expect(time).toBeFocused();
});

test('sidebar navigation preserves a focused draft across unchanged and changed polls', async ({ page, workspace }) => {
  const tabs = page.locator('.panel-tabs');
  await tabs.getByText('Threads').click();
  await page.locator('.thread-card').click();
  const draft = page.locator('#reply-input');
  await draft.fill('Please check this');
  await draft.evaluate(el => el.setSelectionRange(7, 12));
  const original = await draft.elementHandle();
  // Two consecutive polling cycles guarantee that the first one has finished.
  for (let i = 0; i < 2; i++) await page.waitForResponse(r => r.url().includes('/api/context?'));
  expect(await original.evaluate(el => el.isConnected)).toBe(true);
  await workspace();
  // Wait past the changed poll without requiring an implementation to replace the input.
  await page.waitForResponse(async response => response.request().method() === 'GET'
    && response.url().includes('/api/context?') && (await response.json()).notes.length > 0);
  await page.waitForResponse(r => r.url().includes('/api/context?'));
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue('Please check this');
  expect(await draft.evaluate(el => [el.selectionStart, el.selectionEnd])).toEqual([7, 12]);
  await tabs.getByText('Context').click();
  await expect(page.locator('.context-card')).toContainText('Decision');
  await tabs.getByText('Activity').click();
  await expect(page.locator('.activity-list')).toBeVisible();
  await expect(page.locator('.monaco-editor .view-line').first()).toContainText('ready');
});

test('keyboard navigation keeps one selected panel and the same editor', async ({ page, workspace }) => {
  const editor = await page.locator('.monaco-editor').first().elementHandle();
  const tabs = page.getByRole('tablist', { name: 'Side panel' });
  const tab = name => tabs.getByRole('tab', { name });
  async function selected(name) {
    await expect(tabs.getByRole('tab', { selected: true })).toHaveText(name);
    await expect(tabs.locator('[tabindex="0"]')).toHaveText(name);
    await expect(tab(name)).toHaveAttribute('aria-controls', 'panel-content');
    await expect(page.getByRole('tabpanel', { name })).toHaveId('panel-content');
  }
  await selected('Activity');
  await tab('Activity').focus();
  await page.keyboard.press('ArrowLeft');
  await expect(tab('Context')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(tab('Activity')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(tab('Threads')).toBeFocused();
  await selected('Activity');
  await page.keyboard.press('Enter');
  await selected('Threads');
  await expect(tab('Threads')).toBeFocused();
  await page.keyboard.press('End');
  await expect(tab('Context')).toBeFocused();
  await page.keyboard.press('Space');
  await selected('Context');
  await page.keyboard.press('Home');
  await expect(tab('Activity')).toBeFocused();
  await page.keyboard.press('Enter');
  await selected('Activity');
  await expect(page.locator('.activity-list')).toBeVisible();
  expect(await editor.evaluate(el => el.isConnected)).toBe(true);
});
