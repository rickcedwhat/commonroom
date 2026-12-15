import { test as base, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const test = base.extend({
  seedActivity: [false, { option: true }],
  workspace: async ({ page, seedActivity }, use) => {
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
      const second = join(temp, 'second');
      await mkdir(second);
      await writeFile(join(second, path), 'const second = true;\n');
      await writeFile(config, JSON.stringify({ projects: [{ id: projectId, directory }, { id: 'second', directory: second }] }));
      const messages = ['Keep this?', 'Please verify.', 'Looks good.'].map((text, i) => ({
        id: 'msg-' + i, text, author: i ? 'Codex' : 'Cedrick', source: i ? 'agent' : 'ui', createdAt,
      }));
      const thread = { id: 'discussion', projectId, path, status: 'open', createdAt, messages,
        anchor: { kind: 'line', line: 1, endLine: 1, uncertain: false } };
      const events = messages.map(({ id, author }, i) => ({
        id, projectId, path, threadId: thread.id, kind: i ? 'reply' : 'thread', createdAt, actor: author,
      }));
      const summaries = [];
      if (seedActivity) {
        await writeFile(join(directory, 'other.ts'), 'export const count = 1;\n');
        const edits = [path, 'other.ts'].map((file, i) => ({
          id: 'edit-' + i, kind: 'edit', source: 'agent', actor: 'Codex', path: file,
          projectId, createdAt, afterHash: 'revision-' + i, startLine: 1,
        }));
        events.push(...edits);
        summaries.push({ id: 'group', projectId, title: 'Prepare files', description: 'Two edits',
          actor: 'Codex', createdAt, paths: edits.map(e => e.path), eventIds: edits.map(e => e.id) });
        events.push({ id: 'missing', projectId, path: 'gone.ts', kind: 'reply', threadId: 'gone', createdAt, actor: 'Codex' });
        for (let i = 0; i < 22; i++) events.push({ id: 'context-' + i, kind: 'context', projectId, actor: 'Codex', createdAt });
      }
      await writeFile(state, JSON.stringify({ events, summaries, threads: [thread] }));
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
      if (seedActivity) await expect(page.locator('.activity-summary')).toBeVisible();
      else await expect(page.locator('.event-row')).toHaveCount(3);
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

test.describe('pending Activity', () => {
  test.use({ seedActivity: true });

  test('summaries, file and bulk review send one write each and support undo', async ({ page, workspace }) => {
    const writes = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (request.method() === 'POST' && path.startsWith('/api/review')) writes.push([path, request.postDataJSON()]);
    });
    const panel = page.getByRole('tabpanel', { name: 'Activity' });
    const missing = panel.locator('[data-event-id="missing"]');
    await expect(missing.locator('.event-card')).toContainText('Thread unavailable');
    await expect(missing.locator('button.event-card')).toHaveCount(0);
    await panel.getByRole('button', { name: 'Pending 2' }).click();
    await expect(missing).toHaveCount(0);
    const toggle = panel.locator('.activity-summary .event-card');
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(panel.locator('.activity-summary-files')).toHaveCount(0);
    await toggle.press('Space');
    await expect(panel.locator('.activity-summary-files .event-row')).toHaveCount(2);

    const undo = panel.getByRole('button', { name: 'Undo', exact: true });
    for (const label of ['Mark all current changes in demo.ts reviewed', 'Mark Prepare files reviewed', 'Mark all reviewed']) {
      await panel.getByRole('button', { name: label, exact: true }).click();
      await undo.click();
      await expect(panel.getByRole('button', { name: 'Pending 2' })).toBeVisible();
    }
    expect(writes.map(([path]) => path)).toEqual(['/api/review/items', '/api/review/undo',
      '/api/review/items', '/api/review/undo', '/api/review', '/api/review/undo']);
    expect(writes[0][1].eventIds).toEqual(['edit-0']);
    expect(writes[2][1].versions).toEqual({ 'edit-0': 'revision-0', 'edit-1': 'revision-1' });
  });

  test('polling keeps the same scrolled list and focused timestamp at 240px', async ({ page, workspace }) => {
    await page.locator('#side-panel').evaluate(el => el.style.setProperty('width', '240px', 'important'));
    const list = page.locator('.activity-list');
    const time = list.locator('[data-event-id="context-6"] .time-stamp');
    await time.scrollIntoViewIfNeeded();
    await time.focus();
    const scroll = await list.evaluate(el => el.scrollTop);
    expect(scroll).toBeGreaterThan(0);
    const original = await time.elementHandle();
    const before = await list.locator('.event-row').count();
    await workspace();
    await expect(list.locator('.event-row')).toHaveCount(before + 1);
    expect(await original.evaluate(el => el === document.activeElement)).toBe(true);
    expect(await list.evaluate(el => el.scrollTop)).toBe(scroll);
    expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  });
});

test('a delayed Activity response cannot repopulate another project', async ({ page, workspace }) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const routePattern = '**/api/events?project=fixture';
  await page.route(routePattern, async route => {
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response });
  }, { times: 1 });
  const delayed = page.waitForResponse(routePattern);
  await page.waitForRequest(routePattern);
  let stopWatching;
  try {
    await page.locator('#project-select').selectOption('second');
    await expect(page.locator('.monaco-editor .view-line').first()).toContainText('second');
    await expect(page.locator('.event-row')).toHaveCount(0);
    // The second project has no events. Catch even rows removed by the next poll.
    stopWatching = await page.evaluateHandle(() => {
      const inserted = [];
      const observer = new MutationObserver(records => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (!(node instanceof Element)) continue;
            if (node.matches('.event-row')) inserted.push(node.dataset.eventId);
            for (const row of node.querySelectorAll('.event-row')) inserted.push(row.dataset.eventId);
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      return () => {
        observer.disconnect();
        return inserted;
      };
    });
  } finally {
    release();
  }
  await (await delayed).finished();
  await (await page.waitForResponse('**/api/events?project=second')).finished();
  expect(await stopWatching.evaluate(stop => stop())).toEqual([]);
  await expect(page.locator('.event-row')).toHaveCount(0);
  await page.locator('#project-select').selectOption('fixture');
  await expect(page.locator('.event-row')).toHaveCount(3);
});
