import { test as base, expect } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, realpath, symlink, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sharingScope } from '../lib/agent-links.mjs';
import { createInterface } from 'node:readline';

const test = base.extend({
  seedActivity: [false, { option: true }],
  seedReview: [false, { option: true }],
  seedTree: [false, { option: true }],
  seedInbox: [false, { option: true }],
  thirdProject: [false, { option: true }],
  workspace: async ({ page, seedActivity, seedInbox, seedTree, seedReview, thirdProject }, use) => {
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
      const projects = [{ id: projectId, directory }, { id: 'second', directory: second }];
      if (thirdProject) {
        const third = join(temp, 'third');
        await mkdir(third);
        await writeFile(join(third, path), 'const third = true;\n');
        projects.push({ id: 'third', directory: third });
      }
      await writeFile(config, JSON.stringify({ projects }));
      const messages = ['Keep this?', 'Please verify.', 'Looks good.'].map((text, i) => ({
        id: 'msg-' + i, text, author: i ? 'Codex' : 'Cedrick', source: i ? 'agent' : 'ui', createdAt,
      }));
      const thread = { id: 'discussion', projectId, path, status: 'open', createdAt, messages,
        anchor: { kind: 'line', line: 1, endLine: 1, uncertain: false } };
      const events = messages.map(({ id, author }, i) => ({
        id, projectId, path, threadId: thread.id, kind: i ? 'reply' : 'thread', createdAt, actor: author,
      }));
      if (seedTree) {
        await mkdir(join(directory, 'src'));
        const long = 'src/very-long-component-name-to-test-overflow.tsx';
        await writeFile(join(directory, long), 'export const label = 1;');
        for (let i = 0; i < 30; i++) await writeFile(join(directory, 'file-' + i + '.ts'), '');
        for (const id of ['a', 'b']) events.push({ id, projectId, path: long, kind: 'edit', actor: 'Codex',
          createdAt, startLine: 1, source: 'agent', afterHash: id });
      }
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
      const threads = [thread];
      if (seedInbox) {
        for (let i = 0; i < 24; i++) {
          messages.push({ ...messages[0], id: 'history-' + i, text: 'Previous message ' + i });
        }
        for (let i = 0; i < 20; i++) {
          threads.push({ ...thread, id: 'extra-' + i, path: 'other.ts',
            messages: [{ ...messages[0], id: 'extra-message-' + i, text: 'Discussion ' + i }] });
        }
        threads.push({ ...thread, id: 'detached', path: 'previous.ts',
          anchor: { ...thread.anchor, uncertain: true, snippet: 'const old = true;' },
          messages: [{ id: 'question', source: 'agent', author: 'Codex', text: 'Use this name?', createdAt }] });
      }
      const reviewBases = {};
      if (seedReview) {
        await writeFile(join(directory, path), 'const ready = true;\nrun();\nfinish();\n');
        reviewBases.fixture = { [path]: { checkout: sharingScope({ id: projectId }, await realpath(directory)), content: 'const ready = false;\nrun();\nobsolete();\nfinish();\n' }, 'other.ts': null };
      }
      await writeFile(state, JSON.stringify({ events, summaries, threads, reviewBases }));
      child = spawn(process.execPath, ['server.mjs'], {
        env: { ...process.env, NODE_ENV: 'production', PORT: '0',
          LOCAL_DEV_DASHBOARD_CONFIG: config, LOCAL_DEV_DASHBOARD_PORT: '0', COMMONROOM_STATE_PATH: state },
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
      // The initial empty model is visible before demo.ts loads and takes focus.
      await expect(page.locator('#editor .view-line').first()).toContainText('ready');
      if (seedActivity) await expect(page.locator('.activity-summary')).toBeVisible();
      else if (!seedTree) await expect(page.locator('.activity-list')).toContainText('You’re caught up.');
      // Add context from a second client so the normal poll sees a changed snapshot.
      await use(Object.assign(async () => {
        const response = await page.request.post(origin + '/api/context', {
          data: { project: projectId, title: 'Decision', text: 'Keep this.' },
        });
        expect(response.status()).toBe(201);
      }, { directory }));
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

test.describe('Project switching', () => {
  test.use({ thirdProject: true });
  async function startSwitch(page) {
    const loads = [];
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.pathname === '/api/tree') loads.push(url.searchParams.get('project'));
    });
    let captureSave;
    const save = new Promise(resolve => { captureSave = resolve; });
    await page.route('**/api/file', route => {
      if (route.request().method() === 'PUT') captureSave(route);
      else return route.continue();
    });
    const line = page.locator('#editor .view-line').first();
    await line.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' // saved');
    const pending = await save;
    const picker = page.locator('#project-select');
    await picker.selectOption('second');
    await expect(picker).toHaveValue('second', { timeout: 1500 });
    return { picker, pending, line, loads };
  }

  test('selecting the active project cancels a switch during autosave', async ({ page, workspace }) => {
    const { picker, pending, line, loads } = await startSwitch(page);
    await picker.selectOption('fixture');
    await pending.continue();
    await expect(page.locator('#save-state')).toHaveText('Saved');
    await page.waitForResponse('**/api/tree?project=fixture');
    await expect(picker).toHaveValue('fixture');
    await expect(line).toContainText('saved');
    expect(loads).not.toContain('second');
  });

  test('a failed save restores the active project selection', async ({ page, workspace }) => {
    const { picker, pending, line, loads } = await startSwitch(page);
    await pending.fulfill({ status: 409, json: { error: 'Conflict' } });
    await expect(picker).toHaveValue('fixture');
    await expect(line).toContainText('saved');
    expect(loads).not.toContain('second');
  });

  test('only the latest selection loads after an in-flight autosave', async ({ page, workspace }) => {
    const { picker, pending, line, loads } = await startSwitch(page);
    await picker.selectOption('third');
    await pending.continue();
    await expect(line).toContainText('third');
    await expect(picker).toHaveValue('third');
    expect(loads).not.toContain('second');
  });
});

test('Activity keeps history opt-in when nothing is pending', async ({ page, workspace }) => {
  const pending = page.locator('#activity-pending');
  const history = page.locator('.activity-list .event-row');
  await expect(pending).toHaveAttribute('aria-pressed', 'true');
  await expect(history).toHaveCount(0);
  await page.locator('#activity-all').click();
  await expect(history).toHaveCount(3);
  await page.reload();
  await expect(pending).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.activity-list')).toContainText('You’re caught up.');
  await expect(history).toHaveCount(0);
});

test('Activity keeps the correct menu trigger and timestamp on repeated paths', async ({ page, workspace }) => {
  await page.locator('#activity-all').click();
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
  expect(await original.evaluate(el => el === document.activeElement)).toBe(true);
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
    const tabs = page.getByRole('tablist', { name: 'Side panel' });
    for (const name of ['Threads', 'Context', 'Activity', 'Threads', 'Activity']) {
      await tabs.getByRole('tab', { name }).click();
      const active = page.getByRole('tabpanel', { name });
      await expect(active.locator(':scope > div')).toHaveCount(1);
      await expect(active.locator(':scope > div')).toHaveClass(name.toLowerCase() + '-root');
    }
    const panel = page.getByRole('tabpanel', { name: 'Activity' });
    await page.locator('#activity-all').click();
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
    await page.locator('#activity-all').click();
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
  await page.locator('#activity-all').click();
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

test('reply submission preserves edits made during the write and keeps drafts scoped', async ({ page, workspace }) => {
  await page.locator('#activity-all').click();
  await page.locator('[data-event-id="msg-1"] .event-card').click();
  await expect(page).toHaveURL(/thread=discussion/);
  const input = page.getByRole('textbox', { name: 'Reply' });
  await input.fill('First reply');
  const route = '**/api/threads/discussion/reply';
  const writes = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route(route, async request => {
    writes.push(request.request().postDataJSON().text);
    await gate;
    await request.continue();
  });
  try {
    await input.press('Control+Enter');
    await expect(page.getByRole('button', { name: 'Reply', exact: true })).toBeDisabled();
    await input.fill('Keep draft');
    await input.press('Control+Enter');
  } finally {
    release();
  }
  await expect(page.locator('.message')).toHaveCount(4);
  await expect(input).toHaveValue('Keep draft');
  expect(writes).toEqual(['First reply']);
  await page.getByRole('button', { name: '‹ Threads' }).click();
  await expect(page.locator('.thread-card')).toContainText('Draft · Keep draft');
  await page.locator('.thread-card').click();
  await expect(input).toHaveValue('Keep draft');
  await page.getByRole('button', { name: 'Resolve', exact: true }).click();
  await expect(input).toHaveCount(0);
  await page.getByRole('button', { name: 'Reopen' }).click();
  await expect(input).toHaveValue('Keep draft');
  await input.press('Control+Enter');
  await expect(input).toHaveValue('');
  await expect(page.locator('.message')).toHaveCount(5);
  expect(writes).toEqual(['First reply', 'Keep draft']);
});

test('gutter and card previews work both ways and a new comment can target a symbol', async ({ page, workspace }) => {
  await page.getByRole('tab', { name: 'Threads' }).click();
  const card = page.locator('.thread-card');
  await card.hover();
  await expect(page.locator('.monaco-editor .thread-preview')).toBeVisible();
  await page.locator('.panel-head').hover();
  await expect(card).not.toHaveClass(/thread-preview/);
  await page.locator('.monaco-editor .comment-glyph').hover();
  await expect(card).toHaveClass(/thread-preview/);
  await page.locator('.monaco-editor .view-line').first().click();
  await page.keyboard.press('ControlOrMeta+Alt+m');
  const input = page.locator('#comment-input');
  await expect(input).toBeFocused();
  await input.fill('Why ready?');
  await page.getByRole('radio', { name: 'ready' }).check();
  await page.locator('#post-comment').click();
  await expect(page.locator('.message')).toContainText('Why ready?');
  await expect(page.locator('.detail-head')).toContainText('demo.ts · ready');
});

test('repeating the comment shortcut refocuses the existing draft', async ({ page, workspace }) => {
  const line = page.locator('.monaco-editor .view-line').first();
  await line.click();
  await page.keyboard.press('ControlOrMeta+Alt+m');
  const input = page.locator('#comment-input');
  await input.fill('Why');
  const original = await input.elementHandle();
  await line.click();
  await page.keyboard.press('ControlOrMeta+Alt+m');
  await expect(input).toBeFocused();
  expect(await original.evaluate(el => el === document.activeElement)).toBe(true);
  await page.keyboard.type(' ready?');
  await expect(input).toHaveValue('Why ready?');
});

test.describe('project inbox', () => {
  test.use({ seedInbox: true });

  test('Open retains its scroll position across shorter filters and scopes', async ({ page, workspace }) => {
    await page.getByRole('tab', { name: 'Threads' }).click();
    const list = page.locator('.inbox-list');
    await list.evaluate(el => { el.scrollTop = 320; });
    await expect(list).toHaveJSProperty('scrollTop', 320);
    for (const [short, back] of [['#filter-needs', '#filter-open'], ['#scope-file', '#scope-all']]) {
      await page.locator(short).click();
      await expect(list.locator('.thread-card')).toHaveCount(1);
      await expect(list).toHaveJSProperty('scrollTop', 0);
      await page.locator(back).click();
      await expect(list).toHaveJSProperty('scrollTop', 320);
    }
  });

  test('conversation scroll and in-progress replies are isolated across deep links and panel switches', async ({ page, workspace }) => {
    const url = new URL(page.url());
    url.searchParams.set('thread', 'discussion');
    await page.goto(url.href);
    const input = page.getByRole('textbox', { name: 'Reply' });
    const messages = page.locator('.messages');
    await expect(input).toBeVisible();
    await input.fill('Keep this draft');
    await messages.evaluate(el => { el.scrollTop = 120; });
    const top = await messages.evaluate(el => el.scrollTop);
    expect(top).toBeGreaterThan(0);
    await page.getByRole('button', { name: '‹ Threads' }).click();
    await page.locator('.thread-card[data-thread="detached"]').click();
    await expect(input).toHaveValue('');
    await input.fill('Separate draft');
    await page.getByRole('tab', { name: 'Activity' }).click();
    await page.getByRole('tab', { name: 'Threads' }).click();
    await page.locator('.thread-card[data-thread="discussion"]').click();
    await expect(input).toHaveValue('Keep this draft');
    expect(await messages.evaluate(el => el.scrollTop)).toBe(top);
  });

  test('filter requests by file, repair an uncertain anchor, and mark visible replies read', async ({ page, workspace }) => {
    await page.locator('#questions-shortcut').click();
    await expect(page.locator('#filter-needs')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.thread-card')).toContainText('Use this name?');
    await page.locator('#scope-file').click();
    await expect(page.locator('.thread-card')).toHaveCount(0);
    await page.locator('#scope-all').click();
    await page.locator('.thread-card').click();
    await expect(page.locator('.anchor-preview')).toContainText('const old');
    await page.getByText('Reattach to editor selection').click();
    await page.locator('#post-comment').click();
    await expect(page.locator('.detail-head')).toContainText('demo.ts · L1');
    await page.getByRole('button', { name: '‹ Threads' }).click();
    await page.locator('#filter-unread').click();
    await expect(page.locator('.thread-card')).toHaveCount(1);
    await page.locator('.thread-card').click();
    await expect(page.locator('.message')).toHaveCount(27);
    await page.locator('.messages').evaluate(el => { el.scrollTop = 0; });
    await expect(page.locator('.new-reply')).toHaveCount(0);
    await page.getByRole('button', { name: '‹ Threads' }).click();
    await expect(page.locator('.thread-card')).toHaveCount(0);
  });
});

test('delete a comment without deleting replies, then delete a resolved discussion', async ({ page, workspace }) => {
  await page.getByRole('tab', { name: 'Threads' }).click();
  await page.locator('.thread-card').click();
  const link = page.url();
  const dialog = page.locator('dialog.confirmation');
  const remove = page.getByRole('button', { name: 'Delete comment by Cedrick' });
  await remove.focus();
  await remove.press('Enter');
  await expect(dialog).toContainText('2 other comments');
  await expect(dialog.getByText('Cancel')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(remove).toBeFocused();
  await expect(page.locator('.message')).toHaveCount(3);
  await remove.click();
  await dialog.getByRole('button', { name: 'Delete comment' }).click();
  await expect(page.locator('.message')).toHaveCount(2);
  await expect(page.locator('.removed-opening')).toBeVisible();
  await page.reload();
  await expect(page.locator('.message')).toHaveCount(2);
  await expect(page.locator('.thread-detail')).not.toContainText('Keep this?');
  await expect(page.locator('#question-count')).not.toContainText('Needs you');
  await page.getByRole('button', { name: 'Resolve', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Reopen' })).toBeVisible();
  await page.locator('.delete-thread').click();
  await expect(dialog).toContainText('all 2 comments');
  await dialog.getByText('Cancel').click();
  await expect(page.locator('.message')).toHaveCount(2);
  await page.locator('.delete-thread').click();
  await dialog.getByRole('button', { name: 'Delete thread' }).click();
  await expect(page.locator('.inbox-list')).toBeVisible();
  await expect(page).not.toHaveURL(/thread=/);
  await page.goto(link);
  await expect(page.locator('#notice')).toContainText('no longer available');
  await expect(page.locator('.comment-glyph')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Activity' }).click();
  await page.locator('#activity-all').click();
  await expect(page.locator('[data-event-id="msg-1"]')).toContainText('Thread unavailable');
  await expect(page.locator('[data-event-id="msg-1"] button.event-card')).toHaveCount(0);
});

test('a changed poll preserves confirmation focus and the draft beneath it at 240px', async ({ page, workspace }) => {
  await page.locator('#side-panel').evaluate(el => el.style.setProperty('width', '240px', 'important'));
  await page.getByRole('tab', { name: 'Threads' }).click();
  await page.locator('.thread-card').click();
  const draft = page.locator('#reply-input');
  await draft.fill('Please check this');
  await draft.evaluate(el => el.setSelectionRange(7, 12));
  const trigger = page.locator('.delete-thread');
  await trigger.focus();
  await trigger.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Delete thread?' });
  const cancel = dialog.getByRole('button', { name: 'Cancel' });
  await expect(cancel).toBeFocused();
  const original = await cancel.elementHandle();
  await workspace();
  await page.waitForResponse(async r => r.url().includes('/api/context?') && (await r.json()).notes.length > 0);
  await page.waitForResponse(r => r.url().includes('/api/context?'));
  expect(await original.evaluate(el => el === document.activeElement)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(draft).toHaveValue('Please check this');
  expect(await draft.evaluate(el => [el.selectionStart, el.selectionEnd])).toEqual([7, 12]);
});

test('a concurrent reply invalidates the thread confirmation', async ({ page, workspace }) => {
  await page.locator('#activity-all').click();
  await page.locator('[data-event-id="msg-1"] .event-card').click();
  await page.locator('.delete-thread').click();
  const response = await page.request.post(new URL('/api/threads/discussion/reply', page.url()).href,
    { data: { text: 'Just arrived' } });
  expect(response.ok()).toBe(true);
  await page.locator('dialog.confirmation .danger-button').click();
  await expect(page.locator('#notice')).toContainText('discussion changed');
  await expect(page.locator('.message')).toHaveCount(4);
  await expect(page.locator('.messages')).toContainText('Just arrived');
});

test('Trash warns before moving a folder with unreadable contents', async ({ page, workspace }) => {
  const folder = page.locator('[data-folder="restricted"] > summary');
  await page.locator('#explorer-add').click();
  await page.locator('[data-fs-action="create-directory"]').click();
  await page.locator('#explorer-name').fill('restricted');
  await page.locator('#explorer-name').press('Enter');
  await folder.click({ button: 'right' });
  await page.route('**/api/fs', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), restricted: 1 } });
  }, { times: 1 });
  await page.locator('[data-fs-action="delete"]').click();
  await expect(page.locator('dialog.confirmation')).toContainText('restore read access');
  await page.keyboard.press('Escape');
  await expect(folder).toBeFocused();
});

test('Trash cancel, changed target and undo use the shared dialog', async ({ page, workspace }) => {
  const file = page.locator('#file-tree [data-file="demo.ts"]');
  const dialog = page.locator('dialog.confirmation');
  const open = async () => {
    await file.click({ button: 'right' });
    await page.locator('[data-fs-action="delete"]').click();
    await expect(dialog).toContainText('demo.ts');
  };
  await open();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(file).toBeFocused();
  await open();
  const url = new URL('/api/file?project=fixture&path=demo.ts', page.url());
  const { hash } = await (await page.request.get(url.href)).json();
  const changed = await page.request.put(url.href, { data: { project: 'fixture', path: 'demo.ts', content: 'changed', baseHash: hash } });
  expect(changed.ok()).toBe(true);
  await dialog.locator('.danger-button').click();
  await expect(page.locator('#notice')).toContainText('path changed');
  await expect(file).toBeVisible();
  await open();
  await dialog.locator('.danger-button').click();
  await expect(file).toHaveCount(0);
  await page.locator('#notice').getByText('Undo').click();
  await expect(file).toBeVisible();
});

test('discarding a dirty tab requires explicit confirmation', async ({ page, workspace }) => {
  await page.route('**/api/file', route => route.fulfill({ status: 409, json: { error: 'Changed' } }));
  await page.locator('.monaco-editor .view-line').first().click();
  await page.keyboard.type('unsaved');
  const close = page.locator('[data-close-tab="demo.ts"]');
  await close.click();
  const dialog = page.locator('dialog.confirmation');
  await expect(dialog).toContainText('Discard unsaved changes?');
  await page.keyboard.press('Escape');
  await expect(close).toBeVisible();
  await close.click();
  await dialog.locator('.danger-button').click();
  await expect(close).toHaveCount(0);
});

test('recovery stacks confirmations for edited merges and draft discard', async ({ page, workspace }) => {
  const key = 'commonroom-draft:other:demo';
  await page.evaluate(key => {
    localStorage.setItem(key, JSON.stringify({ project: 'fixture', path: 'demo.ts', time: Date.now(),
      base: 'const ready = true;\n', content: 'const ready = false;\n' }));
  }, key);
  await page.reload();
  await page.locator('#recover').click();
  const recovery = page.locator('dialog.recovery');
  const confirm = page.locator('dialog.confirmation');
  await recovery.getByText('Restore & compare').click();
  await recovery.locator('.modified-in-monaco-diff-editor .view-line').first().click();
  await page.keyboard.type('manual');
  await recovery.getByText('Cancel').click();
  await expect(confirm).toContainText('Discard merge edits?');
  await page.keyboard.press('Escape');
  await expect(recovery).toBeVisible();
  await expect(recovery.getByText('Cancel')).toBeFocused();
  await recovery.getByText('Cancel').click();
  await confirm.locator('.danger-button').click();
  await expect(recovery).not.toBeVisible();
  await page.locator('#recover').click();
  await recovery.getByRole('button', { name: 'Discard' }).click();
  await confirm.getByText('Cancel').click();
  await expect(recovery.locator('.draft-row')).toHaveCount(1);
  await recovery.getByRole('button', { name: 'Discard' }).click();
  await confirm.locator('.danger-button').click();
  await expect(recovery).not.toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBeNull();
});

test('comment discard and last-comment deletion explain their scope', async ({ page, workspace }) => {
  await page.locator('.monaco-editor .view-line').first().click();
  await page.keyboard.press('ControlOrMeta+Alt+m');
  const composer = page.locator('#comment-input');
  const dialog = page.locator('dialog.confirmation');
  const discard = page.getByRole('button', { name: 'Discard comment' });
  await composer.fill('Draft');
  await discard.click();
  await page.keyboard.press('Escape');
  await expect(composer).toHaveValue('Draft');
  await discard.click();
  await dialog.locator('.danger-button').click();
  await expect(composer).toHaveCount(0);
  await page.locator('.monaco-editor .view-line').first().click();
  await page.keyboard.press('ControlOrMeta+Alt+m');
  await expect(composer).toHaveValue('');
  await composer.fill('One comment');
  await page.locator('#post-comment').click();
  const writes = [];
  page.on('request', request => { if (request.url().endsWith('/delete')) writes.push(request.url()); });
  await page.locator('.message').hover();
  await page.locator('.delete-comment').click();
  await expect(dialog).toContainText('only comment');
  await dialog.locator('.danger-button').evaluate(button => { button.click(); button.click(); });
  await expect(page.locator('.inbox-list')).toBeVisible();
  await expect(page.locator('.thread-card')).toHaveCount(1);
  expect(writes).toHaveLength(1);
});

test('a long draft path fits both themes and a changed draft survives confirmation', async ({ page, workspace }) => {
  const key = 'commonroom-draft:other:long';
  await page.evaluate(key => localStorage.setItem(key, JSON.stringify({
    project: 'fixture', path: 'very-long-name-'.repeat(14) + '.ts', time: Date.now(), base: '', content: 'draft',
  })), key);
  await page.reload();
  await page.locator('#recover').click();
  const dialog = page.locator('dialog.confirmation');
  const discard = page.locator('.draft-row').getByText('Discard');
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    await discard.click();
    await expect(dialog.getByText('Cancel')).toBeFocused();
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(discard).toBeFocused();
  }
  await discard.click();
  await page.evaluate(key => localStorage.setItem(key, 'newer'), key);
  await dialog.locator('.danger-button').click();
  await expect(page.locator('.recovery [role=status]')).toContainText('changed in another window');
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe('newer');
});

test.describe('Explorer tree', () => {
  test.use({ seedTree: true });
  test('breadcrumbs keep focus through overflow and reveal the parent after refresh', async ({ page, workspace }) => {
    await page.locator('[data-file^="src/"]').click();
    const nav = page.getByRole('navigation', { name: 'Active file path' });
    await expect(nav.locator('[aria-current]')).toHaveText('very-long-component-name-to-test-overflow.tsx');
    const parent = nav.locator(':scope > button');
    const toggle = nav.locator('summary');
    await parent.focus();
    await nav.evaluate(el => el.style.width = '110px');
    await expect(toggle).toBeFocused();
    await toggle.press('Enter');
    const entry = nav.locator('.crumb-menu button');
    await entry.press('Escape');
    await expect(toggle).toBeFocused();
    await toggle.press('Enter');
    await entry.focus();
    await writeFile(join(workspace.directory, 'added.ts'), '');
    await expect(page.locator('[data-file="added.ts"]')).toBeAttached();
    await expect(entry).toBeFocused();
    await nav.evaluate(el => el.style.removeProperty('width'));
    await expect(parent).toBeFocused();
    await parent.press('Enter');
    await expect(page.locator('[data-folder="src"] > summary')).toBeFocused();
  });

  test('folder counts, arrows, focus and scroll survive project links and refresh', async ({ page, workspace }) => {
    await page.locator('#activity-all').click();
    const tree = page.locator('#file-tree');
    const src = tree.locator('[data-folder="src"] > summary');
    const file = tree.locator('[data-file^="src/"]');
    await expect(src.locator('.folder-count')).toHaveText('1');
    await expect(file.locator('.change-dot')).toBeVisible();
    expect(await tree.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await src.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(file).toBeHidden();
    await page.keyboard.press('ArrowDown');
    await expect(tree.locator('[data-file="demo.ts"]')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(src).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(file).toBeFocused();
    await file.click({ button: 'right' });
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('[data-fs-action=delete]')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(file).toBeFocused();
    const last = tree.locator('[data-file]').last();
    await last.focus();
    const offset = await tree.evaluate(el => el.scrollTop);
    expect(offset).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'View all', exact: true }).click();
    await expect(tree).toBeHidden();
    await workspace();
    await expect(page.locator('#panel-content')).toContainText('Project context added', { timeout: 7000 });
    await page.keyboard.press('Escape');
    await expect(last).toBeFocused();
    expect(await tree.evaluate(el => el.scrollTop)).toBe(offset);
    await page.locator('#collapse-folders').click();
    await page.reload();
    await expect(src).toBeVisible();
    await expect(file).toBeHidden();
  });
});

test('project shortcuts validate, pin, replace, edit and remove safely', async ({ page, workspace }) => {
  const links = page.locator('#project-links');
  const dialog = links.locator('dialog');
  const click = name => links.getByRole('button', { name, exact: true }).click();
  const add = async (name, url) => {
    await click('Add link');
    await dialog.getByLabel('Name').fill(name);
    await dialog.getByLabel('URL').fill(url);
    await dialog.locator('.save-link').click();
  };
  await add('Web', 'javascript:alert(1)');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('URL').fill('http://localhost:5173');
  await dialog.locator('.save-link').click();
  await expect(links.getByRole('button', { name: 'View all' })).toBeFocused();
  await expect(links.locator('a')).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(links.locator('a')).toHaveAttribute('target', '_blank');
  await click('View all');
  await add('Docs', 'https://docs.example.test');
  await add('Staging', 'https://staging.example.test');
  await click('Pin Staging');
  await page.keyboard.press('Escape');
  await expect(links.locator('[aria-pressed=true]')).toHaveCount(2);
  await click('Pin Staging');
  await click('Docs');
  await click('Edit Staging');
  await dialog.getByLabel('Name').fill('Preview');
  await click('Save');
  await click('Back to files');
  await expect(links.locator('a')).toHaveCount(2);
  await expect(links).toContainText('Preview');
  await click('Project links');
  await page.reload();
  await expect(links.locator('[aria-expanded=false]')).toBeVisible();
  await click('Project links');
  await page.selectOption('#project-select', 'second');
  await expect(links.locator('a')).toHaveCount(0);
  await expect(page.locator('#tree-project')).toHaveText('second');
  await page.selectOption('#project-select', 'fixture');
  await expect(links.locator('a')).toHaveCount(2);
  await click('View all');
  await click('Edit Preview');
  await click('Remove');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await click('Remove');
  await page.locator('dialog.confirmation .danger-button').click();
  await expect(links.getByRole('button', { name: 'Back to files' })).toBeFocused();
  await expect(links).not.toContainText('Preview');
  await click('Back to files');
  await expect(links.locator('a')).toHaveCount(1);
});

test('dashboard deduplicates destinations and waits for a fresh sample before opening a service', async ({ page, workspace }) => {
  const links = page.locator('#project-links');
  const service = { id: 'svc', name: 'App', port: 5173, url: 'http://localhost:5173/', revision: 'one',
    canStart: true, status: 'Stopped' };
  const requests = [];
  await page.route('**/api/dashboard?project=fixture', route => route.fulfill({ json: {
    connected: true, services: [service], links: [{ name: 'Dashboard docs', url: 'https://docs.example.test/' }],
  } }));
  await page.route('**/api/dashboard/start', async route => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) return route.fulfill({ status: 502, json: { error: 'Start failed.' } });
    await route.fulfill({ status: 202, json: { accepted: true } });
  });
  await page.evaluate(() => localStorage.setItem('commonroom-links:fixture', JSON.stringify({
    links: [{ id: 'docs', name: 'My docs', url: 'https://docs.example.test/' }], pins: ['docs'],
  })));
  await page.reload();
  await links.getByText('View all').click();
  await expect(links.getByText('App')).toBeVisible();
  await expect(links.getByText('Dashboard docs')).toHaveCount(0);
  await expect(links.getByText('My docs')).toBeVisible();
  await links.getByLabel('Pin App').click();
  await links.getByLabel('Back to files').click();
  const start = links.getByRole('button', { name: 'Start App' });
  await start.click();
  await expect(links.getByText('Start failed.')).toBeVisible();
  await start.click();
  await expect(links).toContainText('Starting');
  await expect(start).toHaveCount(0);
  await expect(links.locator('a[href*=localhost]')).toHaveCount(0);
  service.status = 'Running';
  service.canStart = false;
  await expect(links).toContainText('Running');
  await expect(links.locator('a[href*=localhost]')).toHaveCount(1);
  expect(requests).toEqual(Array(2).fill({ project: 'fixture', serviceId: 'svc', revision: 'one' }));
});

test('late dashboard responses cannot cross projects and offline mode preserves custom pins', async ({ page, workspace }) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const fixture = '**/api/dashboard?project=fixture';
  await page.route(fixture, async route => {
    await gate;
    await route.fulfill({ json: { connected: true, services: [], links: [{ name: 'Old docs', url: 'https://old.test/' }] } });
  });
  let offline = true;
  await page.route('**/api/dashboard?project=second', route => offline ? route.fulfill({ status: 503 }) :
    route.fulfill({ json: { connected: true, services: [
      { id: 'external', name: 'External site', url: 'http://localhost:5173/', status: 'External', port: 5173, canStart: false },
    ], links: [] } }));
  await page.evaluate(() => localStorage.setItem('commonroom-links:second', JSON.stringify({
    links: [{ id: 'docs', name: 'Second docs', url: 'https://docs.example.test/' }], pins: ['docs'],
  })));
  const waiting = page.waitForRequest(fixture);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waiting;
  try {
    await page.selectOption('#project-select', 'second');
    await expect(page.locator('#project-links')).toContainText('Dashboard unavailable');
  } finally { release(); }
  const links = page.locator('#project-links');
  await expect(links.getByText('Second docs')).toBeVisible();
  await links.getByText('View all').click();
  offline = false;
  await expect(links.getByText('External site')).toBeVisible({ timeout: 10000 });
  await expect(links).not.toContainText('Old docs');
  await expect(links.locator('.start-service')).toHaveCount(0);
  await expect(links.getByText('Second docs')).toBeVisible();
});

test('a pinned saved loopback alias wins over later duplicates and dashboard imports', async ({ page, workspace }) => {
  const url = 'http://localhost:5173/';
  const alias = 'http://127.0.0.1:5173/';
  await page.route('**/api/dashboard?project=fixture', route => route.fulfill({ json: {
    connected: true, services: [], links: [{ name: 'Imported', url: alias }, { name: 'Online', url: 'https://example.test/' }],
  } }));
  await page.evaluate(({ url, alias }) => localStorage.setItem('commonroom-links:fixture', JSON.stringify({
    links: [{ id: 'first', name: 'My app', url }, { id: 'last', name: 'Other label', url: alias }],
    pins: ['first'],
  })), { url, alias });
  await page.reload();
  const dock = page.locator('#project-links');
  await dock.getByText('View all').click();
  await expect(dock.getByText('Online')).toBeVisible();
  await expect(dock.locator('a')).toHaveCount(2);
  await expect(dock.getByLabel('Unpin My app')).toBeVisible();
  await dock.getByLabel('Back to files').click();
  await dock.getByRole('button', { name: 'Project links', exact: true }).click();
  await page.reload();
  await dock.getByRole('button', { name: 'Project links', exact: true }).click();
  await expect(dock.locator('a')).toHaveAttribute('href', url);
  await expect(dock.locator('a')).toContainText('My app');
});

test('unmatched dashboard projects retain imported pins through a preference write and reconnect', async ({ page, workspace }) => {
  const url = 'https://docs.example.test/';
  const pin = 'dashboard:' + url;
  await page.evaluate(pin => localStorage.setItem('commonroom-links:fixture', JSON.stringify({
    links: [{ id: 'local', name: 'Local app', url: 'http://localhost:5173/' }], pins: [pin],
  })), pin);
  let connected = false;
  const endpoint = '**/api/dashboard?project=fixture';
  await page.route(endpoint, route => route.fulfill({ json: {
    connected, services: [], links: connected ? [{ name: 'Docs', url }] : [],
  } }));
  const response = page.waitForResponse(endpoint);
  await page.reload();
  await (await response).finished();
  const dock = page.locator('#project-links');
  const toggle = dock.getByRole('button', { name: 'Project links', exact: true });
  await toggle.click();
  const catalog = await (await page.request.get(new URL('/api/projects', page.url()).href)).json();
  const scope = catalog.projects.find(p => p.id === 'fixture').linkScope;
  const pins = () => page.evaluate(scope => JSON.parse(localStorage.getItem('commonroom-checkout-links:' + scope)).pins, scope);
  expect(await pins()).toEqual([pin]);
  await dock.getByText('View all').click();
  await dock.getByLabel('Pin Local app').click();
  expect(await pins()).toEqual([pin, 'local']);
  connected = true;
  await page.reload();
  await expect(dock.locator('a')).toHaveCount(2);
  await expect(dock.locator('a').first()).toHaveAttribute('href', url);
});

test('Agent access previews only sanitized links and revokes on edit and removal', async ({ page, workspace }) => {
  const links = page.locator('#project-links');
  const lookup = async () => (await (await page.request.get(new URL('/api/agent/links?project=fixture', page.url()).href)).json()).links;
  const click = name => links.getByRole('button', { name, exact: true }).click();
  await click('Add link');
  await links.getByLabel('Name', { exact: true }).fill('Docs');
  await links.getByLabel('URL').fill('https://example.test/docs?token=secret#secret');
  await links.locator('.save-link').click();
  await expect(links.locator('a')).toBeVisible();
  expect(await lookup()).toEqual([]);
  await click('View all');
  await click('Agent access');
  await expect(links.locator('.access-row small')).toHaveText('https://example.test/docs');
  await click('Share Docs');
  await expect(links.getByLabel('Stop sharing Docs')).toBeVisible();
  await click('Done');
  expect(await lookup()).toEqual([{ name: 'Docs', url: 'https://example.test/docs' }]);
  await page.reload();
  await click('View all');
  await click('Edit Docs');
  await links.getByLabel('URL').fill('https://example.test/private');
  await click('Save');
  await expect(links.locator('.link-dialog')).toHaveCount(0);
  expect(await lookup()).toEqual([]);
  await click('Agent access');
  await click('Share Docs');
  await click('Stop sharing Docs');
  await expect(links.getByLabel('Share Docs', { exact: true })).toBeVisible();
  expect(await lookup()).toEqual([]);
  await click('Share Docs');
  await expect(links.getByLabel('Stop sharing Docs')).toBeVisible();
  await click('Done');
  await click('Edit Docs');
  await click('Remove');
  await page.locator('dialog.confirmation .danger-button').click();
  await expect(links.locator('a')).toHaveCount(0);
  expect(await lookup()).toEqual([]);
});

test('a stale editor cannot revoke the shortcut just approved in another window', async ({ page, workspace }) => {
  const links = page.locator('#project-links');
  const click = name => links.getByRole('button', { name, exact: true }).click();
  await click('Add link');
  await links.getByLabel('Name', { exact: true }).fill('Guide');
  await links.getByLabel('URL').fill('https://example.test/old');
  await links.locator('.save-link').click();
  await click('View all');
  await click('Edit Guide');
  const other = await page.context().newPage();
  await other.goto(page.url());
  const second = other.locator('#project-links');
  await second.getByText('View all').click();
  await second.getByLabel('Edit Guide').click();
  await second.getByLabel('URL').fill('https://example.test/new');
  await second.locator('.save-link').click();
  await second.getByText('Agent access').click();
  await second.getByLabel('Share Guide', { exact: true }).click();
  await expect(second.getByLabel('Stop sharing Guide')).toBeVisible();
  await click('Save');
  await expect(links.getByRole('alert')).toBeVisible();
  const result = await page.request.get(new URL('/api/agent/links?project=fixture', page.url()).href);
  expect((await result.json()).links).toEqual([{ name: 'Guide', url: 'https://example.test/new' }]);
  await other.close();
});

test('stalled verification releases the editor without changing the link', async ({ page, workspace }) => {
  const links = page.locator('#project-links');
  await links.getByText('Add link').click();
  await links.getByLabel('Name', { exact: true }).fill('Guide');
  await links.getByLabel('URL').fill('https://example.test/original');
  await links.locator('.save-link').click();
  await links.getByText('View all').click();
  await links.getByLabel('Edit Guide').click();
  await links.getByLabel('URL').fill('https://example.test/replacement');
  await page.route('**/api/link-sharing?project=fixture', () => {}, { times: 1 });
  await links.locator('.save-link').click();
  await expect(links.getByRole('alert')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(links.locator('dialog')).toHaveCount(0);
  await expect(links.locator('a')).toHaveAttribute('href', 'https://example.test/original');
});

test('reusing a project ID cannot load or approve shortcuts from another checkout', async ({ page, workspace }) => {
  const links = page.locator('#project-links');
  await links.getByText('Add link').click();
  await links.getByLabel('Name', { exact: true }).fill('First checkout');
  await links.getByLabel('URL').fill('https://first.test');
  await links.locator('.save-link').click();
  await expect(links.getByText('First checkout')).toBeVisible();
  await page.route('**/api/projects', async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.projects.find(p => p.id === 'fixture').linkScope = 'different-checkout';
    await route.fulfill({ json: data });
  });
  await page.reload();
  await links.getByText('View all').click();
  await expect(links.getByText('First checkout')).toHaveCount(0);
  await links.getByText('Agent access').click();
  await expect(links.getByRole('alert')).toBeVisible();
});

test('header actions fit long projects, inbox counts and draft recovery at split widths', async ({ page, workspace }) => {
  const name = 'Workspace with a very long project name for split window layout testing';
  await page.route('**/api/projects', async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.projects.find(p => p.id === 'fixture').name = name;
    await route.fulfill({ json });
  });
  await page.evaluate(() => localStorage.setItem('commonroom-draft:other:split', JSON.stringify({
    project: 'fixture', path: 'draft-file.ts', time: Date.now(), base: '', content: 'draft',
  })));
  await page.reload();
  await expect(page.locator('#recover')).toBeVisible();
  const select = page.locator('#project-select');
  for (const width of [1280, 901, 900, 860, 670, 601, 480, 335]) {
    await page.setViewportSize({ width, height: 540 });
    for (const label of ['Threads', 'Needs you 123']) {
      await page.locator('#question-count').evaluate((el, label) => { el.textContent = label; }, label);
      const result = await page.locator('.topbar').evaluate(bar => {
        const bounds = bar.getBoundingClientRect();
        const controls = [...bar.querySelectorAll('.brand,select,label,button,.local-status,.branch')]
          .map(el => el.getBoundingClientRect()).filter(r => r.width > 0);
        return controls.every((r, i) => r.left >= bounds.left && r.right <= bounds.right &&
          controls.slice(i + 1).every(s => r.right <= s.left || s.right <= r.left || r.bottom <= s.top || s.bottom <= r.top));
      });
      expect(result, width + ' ' + label).toBe(true);
    }
    await expect(page.locator('#files-toggle')).toBeVisible();
    await select.hover();
    await expect(page.locator('.project-name')).toHaveText(name);
    await expect(page.locator('.project-name')).toBeVisible();
  }
  await page.mouse.move(0, 0);
  await page.keyboard.press('Tab');
  await select.focus();
  await expect(page.locator('.project-name')).toBeVisible();
  await select.selectOption('second');
  await expect(page.locator('.project-name')).toHaveText('second');
});

test.describe('File tab keyboard navigation', () => {
  test.use({ seedTree: true });
  test('arrows cross pinned regions and preserve focus through an autosave', async ({ page, workspace }) => {
    await page.addInitScript(() => localStorage.setItem('commonroom-tabs:fixture', JSON.stringify({
      paths: ['demo.ts', ...Array.from({ length: 15 }, (_, i) => 'file-' + i + '.ts')], pinned: ['demo.ts'],
    })));
    await page.reload();
    await expect(page.locator('#editor .view-line').first()).toContainText('ready');
    const first = page.locator('[data-tab="demo.ts"]');
    const next = page.locator('[data-tab="file-0.ts"]');
    const last = page.locator('[data-tab="file-14.ts"]');
    await page.locator('.monaco-editor .view-line').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' // test');
    await expect(first).toHaveAccessibleName(/Unsaved/);
    await first.focus();
    await page.keyboard.press('ArrowRight');
    await expect(next).toBeFocused();
    await page.keyboard.press('End');
    await expect(last).toBeFocused();
    await expect(first).not.toHaveAccessibleName(/Unsaved/);
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport({ ratio: 0.9 });
    await expect(first).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowRight');
    await expect(first).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(last).toBeFocused();
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    await expect(next).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(next).toHaveAttribute('aria-selected', 'true');
    await expect(page).toHaveURL(/file=file-0.ts/);
  });

  test('activation reveals the requested tab even if focus moved during loading', async ({ page, workspace }) => {
    await page.addInitScript(() => localStorage.setItem('commonroom-tabs:fixture', JSON.stringify({
      paths: ['demo.ts', ...Array.from({ length: 15 }, (_, i) => 'file-' + i + '.ts')],
    })));
    await page.reload();
    await expect(page.locator('.monaco-editor .view-line').first()).toBeVisible();
    await expect(page.locator('#editor .view-line').first()).toContainText('ready');
    const target = page.locator('[data-tab="file-0.ts"]');
    const last = page.locator('[data-tab="file-14.ts"]');
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const pattern = /\/api\/file\?.*path=file-0\.ts/;
    await page.route(pattern, async route => { await gate; await route.continue(); }, { times: 1 });
    const requested = page.waitForRequest(pattern);
    try {
      await target.press('Enter');
      await requested;
      await page.keyboard.press('End');
      await expect(last).toBeFocused();
      await expect(target).not.toBeInViewport();
    } finally { release(); }
    await expect(target).toHaveAttribute('aria-selected', 'true');
    await expect(target).toBeInViewport({ ratio: 0.9, timeout: 2000 });
    await expect(page.locator('#editor .monaco-editor')).toHaveClass(/focused/);
  });

  test('keyboard opens the Explorer menu and leaves rename arrows alone', async ({ page, workspace }) => {
    const file = page.locator('#file-tree [data-file="demo.ts"]');
    await file.focus();
    await page.keyboard.press('Shift+F10');
    await expect(page.locator('[data-fs-action=rename]')).toBeFocused();
    await page.keyboard.press('End');
    await expect(page.locator('[data-fs-action=delete]')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(file).toBeFocused();
    await page.keyboard.press('Shift+F10');
    await page.keyboard.press('Enter');
    const input = page.locator('#explorer-name');
    await expect(input).toBeFocused();
    await input.press('Home');
    await input.press('ArrowRight');
    expect(await input.evaluate(el => el.selectionStart)).toBe(1);
  });
});

test('compare an Activity edit and its session without reviewing or changing the editor', async ({ page, workspace }) => {
  const origin = new URL(page.url()).origin;
  const { session } = await (await page.request.post(origin + '/api/agent/session', {
    data: { project: 'fixture', agent: 'Codex', summary: 'Enable flag' },
  })).json();
  const row = page.locator('.event-row[data-section="review"]').first();
  await writeFile(join(workspace.directory, 'demo.ts'), 'const ready = false;\n');
  const change = await page.request.post(origin + '/api/agent/change', { data: { sessionId: session.id, path: 'demo.ts' } });
  expect(change.ok()).toBe(true);
  await page.reload();
  await row.hover();
  await row.locator('.activity-more').click();
  await page.getByText('View diff', { exact: true }).click();
  const modal = page.getByRole('dialog', { name: 'Compare changes' });
  await expect(modal.getByLabel('Next hunk')).toBeVisible();
  await expect(modal.locator('.original .view-lines')).toContainText('true');
  await expect(modal.locator('.modified .view-lines')).toContainText('false');
  await page.keyboard.press('Escape');
  await page.locator('.compare-trigger').click();
  await modal.getByLabel('Compare by').selectOption('session');
  await expect(modal.getByLabel('Next hunk')).toBeVisible();
  await modal.getByLabel('Compare by').selectOption('checkpoint');
  await expect(modal).toHaveCount(0);
  await expect(row).toBeVisible();
});

test('Activity separates concurrent file reports, intent and unrelated disk edits', async ({ page, workspace }) => {
  const origin = new URL(page.url()).origin;
  async function post(action, data) {
    const result = await page.request.post(origin + '/api/agent/' + action, { data });
    expect(result.ok()).toBe(true);
    return result.json();
  }
  const start = async (agent, summary) => (await post('session', { project: 'fixture', agent, summary })).session.id;
  const first = await start('Codex', 'Add tests');
  const second = await start('Helper', 'Update docs');
  await writeFile(join(workspace.directory, 'shared.ts'), 'export const a = 1;');
  await post('change', { sessionId: first, path: 'shared.ts' });
  await post('change', { sessionId: second, path: 'shared.ts' });
  await post('change', { sessionId: first, path: 'demo.ts' });
  await post('working-file', { sessionId: second, path: 'demo.ts' });
  await writeFile(join(workspace.directory, 'unrelated.ts'), 'unrelated');
  await page.reload();
  const panel = page.locator('.agent-sessions');
  await expect(panel).toContainText('2 active sessions');
  const codex = panel.locator('.agent-session').filter({ hasText: 'Add tests' });
  const helper = panel.locator('.agent-session').filter({ hasText: 'Update docs' });
  await expect(helper).toContainText('Plans to edit · demo.ts');
  await expect(helper).toContainText('1 reported file');
  await expect(codex).toContainText('2 reported files');
  await expect(panel).not.toContainText('unrelated.ts');
  await expect(page.locator('#mark-reviewed')).toBeVisible();
  await codex.locator('summary').click();
  await codex.getByRole('button', { name: 'shared.ts' }).click();
  await expect(page).toHaveURL(/file=shared.ts/);
  const events = async () => (await (await page.request.get(origin + '/api/events?project=fixture')).json()).events;
  expect((await events()).find(e => e.path === 'unrelated.ts').actor).toBe('Unknown');
  await post('session/' + first + '/end', {});
  await expect(codex).toHaveCount(0);
  expect((await events()).find(e => e.path === 'shared.ts').actor).toBe('Codex');
  await page.selectOption('#project-select', 'second');
  await expect(panel).toHaveCount(0);
  await page.selectOption('#project-select', 'fixture');
  await expect(helper).toBeVisible();
  await expect(codex).toHaveCount(0);
});

test('inactive sessions stay out of Pending and remain discoverable under All', async ({ page, workspace }) => {
  const startedAt = new Date(Date.now() - 60 * 60_000).toISOString();
  await page.route('**/api/events?project=fixture', async route => {
    const response = await route.fetch();
    const sessions = [{ key: 'sleeping', agent: 'Helper', summary: 'Stale task', startedAt, lastReport: startedAt,
      stale: true, intent: null, files: [{ path: 'demo.ts', at: startedAt }] }];
    await route.fulfill({ response, json: { ...await response.json(), sessions } });
  });
  await page.reload();
  await expect(page.locator('.activity-list')).toContainText('You’re caught up.');
  await expect(page.locator('.agent-sessions')).toHaveCount(0);
  await page.locator('#activity-all').click();
  await page.getByText('1 inactive · No report in 30 min').click();
  await expect(page.getByText(/Stale task/)).toBeVisible();
  await page.locator('#activity-pending').click();
  await expect(page.locator('.agent-sessions')).toHaveCount(0);
});

test('Context keeps a stale draft, links replacements and archives current guidance', async ({ page, workspace }) => {
  const view = () => page.getByRole('tab', { name: 'Context' }).click();
  const title = page.getByLabel('Context note title');
  const text = page.getByLabel('Context note text');
  const card = page.locator('.context-card');
  const button = name => page.getByRole('button', { name, exact: true });
  await view();
  await title.fill('Build');
  await text.pressSequentially('Old guidance');
  await expect(text).toHaveValue('Old guidance');
  await button('Add context').click();
  await expect(card).toContainText('Old guidance');
  await title.fill('Separate draft');
  await button('Edit').click();
  await text.fill('My revision');
  const origin = new URL(page.url()).origin;
  const { notes: [note] } = await (await page.request.get(origin + '/api/context?project=fixture')).json();
  const update = await page.request.post(origin + '/api/context/' + note.id + '/edit', {
    data: { project: 'fixture', title: 'Build', text: 'Remote wording', revision: note.revision },
  });
  expect(update.ok()).toBe(true);
  await expect(page.locator('.context-root [role=alert]')).toContainText('Remote wording');
  await expect(text).toHaveValue('My revision');
  await expect(button('Save changes')).toBeDisabled();
  await button('Apply my draft to this version').click();
  await button('Save changes').click();
  await expect(card).toContainText('My revision');
  await expect(title).toHaveValue('Separate draft');
  await button('Replace').click();
  await title.fill('Deploy');
  await text.fill('Successor');
  await button('Replace note').click();
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('Successor');
  await page.reload();
  await view();
  await expect(card).toContainText('Successor');
  await button('Archive').click();
  await button('Archive note').click();
  await expect(card).toHaveCount(0);
  await page.reload();
  await view();
  await button('History').click();
  const original = card.filter({ hasText: 'Superseded by' });
  const replacement = card.filter({ hasText: 'Archived by' });
  await expect(original).toContainText('Replaced by · Deploy (Archived)');
  await expect(replacement).toContainText('Replaces · Build (Superseded)');
  await replacement.getByRole('button').click();
  await expect(original).toBeFocused();
  await original.locator('summary').click();
  await expect(original.getByText('Old guidance')).toBeVisible();
  await expect(original.getByText('Remote wording')).toBeVisible();
  await button('Current · 0').click();
  await expect(card).toHaveCount(0);
});

test('open Context History refreshes when only archived notes change between polls', async ({ page, workspace }) => {
  await page.getByRole('tab', { name: 'Context' }).click();
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page.getByText('No history yet.')).toBeVisible();
  const base = new URL('/api/context', page.url()).href;
  const project = 'fixture';
  const { note } = await (await page.request.post(base, { data: { project, title: 'Brief decision', text: 'Retired' } })).json();
  const archived = await page.request.post(base + '/' + note.id + '/archive', { data: { project, revision: note.revision } });
  expect(archived.ok()).toBe(true);
  await expect(page.locator('.context-card')).toContainText('Archived by');
  await expect(page.getByRole('button', { name: 'Current · 0' })).toBeVisible();
});

test.describe('Keyboard review', () => {
  test.use({ seedActivity: true, seedReview: true });
  for (const scheme of ['light', 'dark']) test('reviews an editable queue and comments on deletions in ' + scheme, async ({ page, workspace }) => {
    await page.emulateMedia({ colorScheme: scheme });
    const writes = [];
    page.on('request', req => {
      if (req.method() === 'POST' && req.url().endsWith('/api/review/file')) writes.push(req.postDataJSON());
    });
    const panel = page.locator('.review-walk');
    await page.locator('.start-review').click();
    await expect(panel).toBeFocused();
    await expect(panel).toContainText('Hunk 1 of 2');
    await expect(panel.locator('[aria-current=true]')).toContainText('Prepare files');
    await page.keyboard.press('ArrowDown');
    await expect(panel).toContainText('Hunk 2 of 2');
    await expect(page.locator('.walk-removed pre')).toHaveText('obsolete();');
    await expect(page.locator('.walk-removed pre')).toBeInViewport();
    await page.keyboard.press('c');
    await expect(page.locator('.review-excerpt')).toContainText('- obsolete();');
    await page.locator('#comment-input').fill('Why remove this?');
    const posted = page.waitForResponse(r => r.url().endsWith('/api/review/threads') && r.request().method() === 'POST');
    await page.locator('#post-comment').click();
    const thread = (await (await posted).json()).thread;
    expect(thread.messages[0].text).toContain('obsolete();');
    expect(thread.anchor.line).toBe(3);
    await page.getByRole('tab', { name: 'Activity' }).click();
    await expect(panel).toBeFocused();
    await expect(panel).toContainText('Hunk 2 of 2');
    await page.keyboard.press('ArrowRight');
    await expect(panel).toContainText('Earlier diff unavailable');
    await page.keyboard.press('ArrowLeft');
    await expect(panel).toContainText('Hunk 1 of 2');
    await page.keyboard.press('e');
    await page.keyboard.press('End');
    await page.keyboard.type(' // r c');
    await expect(page.locator('#editor .view-line').first()).toContainText('r c');
    // The previous render can still have an enabled button before autosave starts.
    await expect(panel).toContainText('Includes your saved edits');
    await expect(panel.getByLabel('Mark file reviewed')).toBeEnabled();
    expect(writes).toHaveLength(0);
    await page.keyboard.press('ControlOrMeta+Alt+y');
    await expect(panel).toBeFocused();
    await page.keyboard.press('r');
    await expect(panel).toContainText('1 reviewed · 1 pending');
    await expect(panel).toContainText('Earlier diff unavailable');
    await page.keyboard.press('r');
    await expect(panel).toContainText('No pending changes');
    expect(writes).toHaveLength(2);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(page).toHaveURL(/file=demo.ts/);
    await expect(page.locator('[data-tab="other.ts"]')).toHaveCount(0);
    await expect(page.locator('#editor .view-line').first()).toContainText('r c');
  });

  test('retargeting a deletion question keeps the excerpt and uses the new selection', async ({ page, workspace }) => {
    await page.locator('.start-review').click();
    await expect(page.locator('.review-walk')).toContainText('Hunk 1 of 2');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('c');
    await page.locator('#comment-input').fill('Still needed?');
    await page.locator('#editor .view-line').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' // amended');
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+ArrowDown');
    await page.getByText('Use current selection').click();
    await expect(page.locator('.review-excerpt')).toContainText('obsolete();');
    await expect(page.locator('#comment-input')).toHaveValue('Still needed?');
    const posted = page.waitForResponse('**/api/review/threads');
    await page.locator('#post-comment').click();
    const { thread } = await (await posted).json();
    expect(thread.anchor.line).toBe(1);
    expect(thread.anchor.endLine).toBe(2);
    expect(thread.messages[0].text).toContain('- obsolete();');
  });

  test('a server rollback cannot turn a verified review into an unchecked approval', async ({ page, workspace }) => {
    await page.locator('.start-review').click();
    const panel = page.locator('.review-walk');
    await expect(panel).toContainText('Hunk 1 of 2');
    const writes = [];
    await page.route('**/api/review/*', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      writes.push(new URL(route.request().url()).pathname);
      return route.fulfill({ status: 404, json: { error: 'Unknown route' } });
    });
    await page.keyboard.press('r');
    await expect(page.getByText('Unknown route')).toBeVisible();
    expect(writes).toEqual(['/api/review/file']);
    await expect(panel).toContainText('0 reviewed · 2 pending');
  });

  test('approval followed by a failed refresh cannot claim the queue is empty', async ({ page, workspace }) => {
    await page.locator('.start-review').click();
    const panel = page.locator('.review-walk');
    await expect(panel).toContainText('Hunk 1 of 2');
    await page.keyboard.press('r');
    await expect(panel).toContainText('Earlier diff unavailable');
    await page.route('**/api/review?project=fixture', route => route.abort());
    await page.keyboard.press('r');
    await expect(panel).toContainText('Waiting for the latest queue');
    await page.keyboard.press('Escape');
    await expect(page.locator('#panel-content')).toContainText('Waiting for the latest queue');
    await page.unroute('**/api/review?project=fixture');
    await expect(page.locator('.activity-list')).toContainText('You’re caught up.');
  });

  test('missing files are explicit and navigation never approves them', async ({ page, workspace }) => {
    await rm(join(workspace.directory, 'other.ts'));
    await page.locator('.start-review').click();
    const panel = page.locator('.review-walk');
    await expect(panel).toContainText('Hunk 1 of 2');
    await page.keyboard.press('ArrowRight');
    await expect(panel).toContainText('File missing or unavailable');
    await expect(panel.getByLabel('Mark file reviewed')).toBeDisabled();
    await page.keyboard.press('ArrowLeft');
    await expect(panel).toContainText('Hunk 1 of 2');
    await page.keyboard.press('Escape');
    await expect(page.locator('#activity-pending')).toContainText('2');
  });

  test('a file changed before acknowledgement stays pending and the review does not advance', async ({ page, workspace }) => {
    await page.locator('.start-review').click();
    const panel = page.locator('.review-walk');
    await expect(panel).toContainText('Hunk 1 of 2');
    await page.route('**/api/review/file', async route => {
      await writeFile(join(workspace.directory, 'demo.ts'), 'changed on disk');
      await route.continue();
    });
    const denied = page.waitForResponse('**/api/review/file');
    await page.keyboard.press('r');
    expect((await denied).status()).toBe(409);
    await expect(panel).toContainText('0 reviewed · 2 pending');
    await expect(panel.locator('[aria-current=true]')).toContainText('demo.ts');
  });

  test('polling preserves the hunk and new changes require another look', async ({ page, workspace }) => {
    await page.locator('.start-review').click();
    const panel = page.locator('.review-walk');
    await expect(panel).toContainText('Hunk 1 of 2');
    await page.keyboard.press('ArrowDown');
    await workspace();
    await page.waitForResponse('**/api/review?project=fixture');
    await expect(panel).toContainText('Hunk 2 of 2');
    await writeFile(join(workspace.directory, 'demo.ts'), 'another change');
    await expect(panel).toContainText('New changes arrived');
    await expect(panel.getByLabel('Mark file reviewed')).toBeDisabled();
    await panel.getByText('Reload review').click();
    await expect(panel).toContainText('Hunk 1 of 1');
    await page.keyboard.press('Escape');
    await expect(page.locator('#activity-pending')).toContainText('2');
  });
});

test('project TypeScript diagnostics replace standalone import errors and follow edits', async ({ page, workspace }) => {
  const pkg = join(workspace.directory, 'node_modules', 'demo-pkg');
  await mkdir(pkg, { recursive: true });
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ exports: { '.': { types: './api.d.ts' } } }));
  await writeFile(join(pkg, 'api.d.ts'), 'export declare function fixture(x: number): void;');
  await writeFile(join(workspace.directory, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', strict: true },
  }));
  const content = "import { fixture } from 'demo-pkg';\nfixture('bad');";
  await writeFile(join(workspace.directory, 'case.ts'), content);
  const check = () => page.waitForResponse(r => r.url().endsWith('/api/diagnostics') &&
    r.request().postDataJSON().path === 'case.ts');
  const first = check();
  await page.goto(new URL('/?project=fixture&file=case.ts', page.url()).href);
  const { markers } = await (await first).json();
  expect(markers.map(m => m.code)).toEqual([2345]);
  const errors = page.locator('#editor .squiggly-error');
  await expect(errors).toHaveCount(1);
  await page.locator('#editor .view-line').nth(1).click();
  const next = check();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.type('fixture(42);');
  expect((await (await next).json()).markers).toEqual([]);
  await expect(errors).toHaveCount(0);
});

test('standalone semantic checks remain available without a tsconfig', async ({ page, workspace }) => {
  await writeFile(join(workspace.directory, 'standalone.ts'), "const local: number = 'wrong';");
  const response = page.waitForResponse(r => r.url().endsWith('/api/diagnostics') &&
    r.request().postDataJSON().path === 'standalone.ts');
  await page.goto(new URL('/?project=fixture&file=standalone.ts', page.url()).href);
  expect((await (await response).json()).markers).toBeNull();
  await expect(page.locator('#editor .squiggly-error')).toHaveCount(1);
});

for (const extension of ['mts', 'cts']) test('linked config and file checkout drive .' + extension + ' diagnostics', async ({ page, workspace }) => {
  const path = 'linked.' + extension;
  await writeFile(join(workspace.directory, 'config.json'), '{"compilerOptions":{"strict":true}}');
  await symlink('config.json', join(workspace.directory, 'tsconfig.json'));
  await writeFile(join(workspace.directory, path), 'const value: string = null;');
  // Simulate a stale startup catalog. The file response identifies the actual checkout.
  await page.route('**/api/projects', async route => {
    const data = await (await route.fetch()).json();
    data.projects.find(p => p.id === 'fixture').linkScope = 'stale';
    await route.fulfill({ json: data });
  });
  const checked = page.waitForResponse(r => r.url().endsWith('/api/diagnostics') &&
    r.request().postDataJSON().path === path);
  await page.goto(new URL('/?project=fixture&file=' + path, page.url()).href);
  expect((await (await checked).json()).markers.map(m => m.code)).toEqual([2322]);
  await expect(page.locator('#editor .squiggly-error')).toHaveCount(1);
});

test('polling another checkout cannot replace an open buffer', async ({ page, workspace }) => {
  const route = '**/api/file?*path=demo.ts';
  await page.route(route, r => r.fulfill({ json: { path: 'demo.ts', checkout: 'replacement', content: 'const other = true;', hash: 'other' } }));
  await page.waitForResponse(r => r.url().includes('/api/file?') && r.url().includes('path=demo.ts'));
  await page.waitForResponse(r => r.url().includes('/api/file?') && r.url().includes('path=demo.ts'));
  await expect(page.locator('#editor .view-line').first()).toContainText('ready');
});

test('Quick Open and Explorer share saved matches, shortcuts and tab selection', async ({ page, workspace }) => {
  const dir = workspace.directory;
  await mkdir(join(dir, 'src'));
  await writeFile(join(dir, 'src/demo.ts'), 'first\nconst ready = ready;\n');
  await writeFile(join(dir, 'binary.bin'), 'ready\0');
  await writeFile(join(dir, 'big.txt'), 'ready' + 'x'.repeat(1000000));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  await writeFile(join(dir, '.gitignore'), 'hidden.ts\n');
  await writeFile(join(dir, 'hidden.ts'), 'ready');
  await page.locator('#editor .view-line').first().click();
  await page.keyboard.press('ControlOrMeta+p');
  const dialog = page.locator('#quick-open');
  const input = dialog.locator('input');
  await expect(input).toBeFocused();
  await input.fill('dmt');
  await expect(dialog.locator('.search-file')).toHaveCount(2);
  await page.keyboard.press('ArrowDown');
  await expect(dialog.locator('[aria-current=true]')).toContainText('src/');
  await page.keyboard.press('Escape');
  await expect(page.locator('#editor .monaco-editor')).toHaveClass(/focused/);
  await page.locator('#find-file').click();
  await dialog.getByRole('button', { name: 'Text', exact: true }).click();
  await input.fill('ready');
  await expect(dialog.locator('.search-hit')).toHaveCount(3);
  await page.keyboard.press('ArrowDown');
  await dialog.getByText('Move to Explorer').click();
  const side = page.locator('#search-panel');
  await expect(side.locator('input')).toHaveValue('ready');
  await expect(side.locator('.search-hit')).toHaveCount(3);
  await expect(side.locator('.search-hit').nth(1)).toHaveAttribute('aria-current', 'true');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-tab="src/demo.ts"]')).toHaveAttribute('aria-selected','true');
  await expect(page.locator('#cursor-position')).toContainText('Line 2, Column 20');
  await page.keyboard.press('ControlOrMeta+Shift+f');
  await expect(side.locator('input')).toBeFocused();
  await side.locator('input').fill('nothing_here');
  await expect(side.getByRole('status')).toHaveText('No matches');
  await writeFile(join(dir, 'extra.txt'), 'nothing_here');
  await side.getByRole('button', { name: 'Refresh results' }).click();
  await expect(side.locator('.search-hit')).toContainText('nothing_here');
  await page.keyboard.press('Escape');
  await expect(page.locator('#file-tree')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+f');
  await expect(page.locator('#editor .find-widget')).toBeVisible();
});

test('search drops delayed results after typing and switching projects', async ({ page, workspace }) => {
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  await page.route('**/api/search', async route => {
    if (route.request().postDataJSON().query.startsWith('old')) {
      await delayed;
      await route.fulfill({ json: { results: [{ path: 'obsolete.ts', line: 1, match: 'old', column: 1 }] } });
    } else await route.continue();
  });
  await page.locator('#find-project').click();
  const input = page.locator('#search-panel input');
  const stale = async q => {
    const started = page.waitForRequest(r => r.url().endsWith('/api/search') && r.postDataJSON().query === q);
    await input.fill(q);
    await started;
  };
  try {
    await stale('old');
    await input.fill('ready');
    await expect(page.locator('.search-hit')).toHaveCount(1);
    await stale('older');
    await page.locator('#project-select').selectOption('second');
    await expect(page.locator('#editor .view-line').first()).toContainText('second');
  } finally { release(); }
  await page.locator('#find-project').click();
  await expect(input).toHaveValue('');
  await input.fill('second');
  await expect(page.locator('.search-hit')).toContainText('second');
  await expect(page.locator('.search-group')).not.toContainText('obsolete');
});

test('search navigation preserves an unsaved buffer after a save conflict', async ({ page, workspace }) => {
  await writeFile(join(workspace.directory, 'next.ts'), 'const target = true;');
  await page.route('**/api/file', route => route.fulfill({ status: 409, json: { error: 'Changed' } }));
  await page.locator('#editor .view-line').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' // keep me');
  await page.keyboard.press('ControlOrMeta+Shift+f');
  await page.locator('#search-panel input').fill('target');
  await page.locator('.search-hit').click();
  await expect(page.locator('#editor .view-line').first()).toContainText('target');
  await page.locator('[data-tab="demo.ts"]').click();
  await expect(page.locator('#editor .view-line').first()).toContainText('keep me');
});

test('search respects BOM columns, clicked matches and unsupported media', async ({ page, workspace }) => {
  await writeFile(join(workspace.directory, 'sample.ts'), '\uFEFFconst needle = 1;\nconst another = needle;');
  await writeFile(join(workspace.directory, 'sample.PDF'), '%PDF-1.4 needle');
  await page.locator('#find-file').click();
  const quick = page.locator('#quick-open');
  await quick.locator('input').fill('sample');
  await expect(quick.locator('.search-file')).toHaveCount(1);
  await expect(quick.locator('.search-file')).toContainText('sample.ts');
  await page.keyboard.press('Escape');
  await page.locator('#find-project').click();
  const side = page.locator('#search-panel');
  const input = side.locator('input');
  await input.fill('needle');
  const hits = side.locator('.search-hit');
  await expect(hits).toHaveCount(2);
  await hits.first().click();
  const position = page.locator('#cursor-position');
  await expect(position).toContainText('Line 1, Column 13');
  await hits.last().click();
  await expect(hits.last()).toHaveAttribute('aria-current', 'true');
  await expect(position).toContainText('Line 2, Column 23');
  await input.press('Enter');
  await expect(position).toContainText('Line 2, Column 23');
  await input.press('ArrowUp');
  await expect(hits.first()).toHaveAttribute('aria-current', 'true');
});

test('late comparison responses cannot reopen cancelled recovery or replace an edited merge', async ({ page, workspace }) => {
  await writeFile(join(workspace.directory, 'other.ts'), 'const n = 1;');
  const draftKey = 'commonroom-draft:other:another';
  await page.evaluate(key => localStorage.setItem(key, JSON.stringify({
    project: 'fixture', path: 'other.ts', base: 'const n = 1;', content: 'const n = 2;', time: Date.now(),
  })), draftKey);
  await page.reload();
  await expect(page.locator('#editor .view-line').first()).toContainText('ready');
  await page.route('**/api/file', route => route.request().postDataJSON().path === 'demo.ts'
    ? route.fulfill({ status: 409, json: { error: 'Changed' } }) : route.continue());
  await page.locator('#editor .view-line').first().click();
  await page.keyboard.type('unsaved');
  const compare = page.locator('#compare');
  await expect(compare).toBeVisible();
  const dialog = page.locator('dialog.recovery');
  for (const cancel of [true, false]) {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const pattern = '**/api/file?*path=demo.ts';
    await page.route(pattern, async route => {
      await gate;
      if (cancel) await route.fulfill({ status: 404, json: { error: 'Gone' } });
      else await route.continue();
    }, { times: 1 });
    const started = page.waitForRequest(pattern);
    await compare.click();
    await started;
    await page.locator('#recover').click();
    if (cancel) {
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      release();
      await expect(compare).toBeEnabled();
      await expect(dialog).toHaveCount(0);
      continue;
    }
    await dialog.getByText('Restore & compare').click();
    const line = dialog.locator('.modified-in-monaco-diff-editor .view-line').first();
    await line.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' // manual');
    const editor = await dialog.locator('.merge-editor').elementHandle();
    release();
    await expect(compare).toBeEnabled();
    expect(await editor.evaluate(el => el.isConnected)).toBe(true);
    await expect(line).toContainText('manual');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('dialog.confirmation')).toBeVisible();
    await page.keyboard.press('Escape');
    await line.click();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(line).not.toContainText('manual');
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(line).toContainText('manual');
    await dialog.getByText('Save result').click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('#editor .view-line').first()).toContainText('manual');
    expect(await page.evaluate(key => localStorage.getItem(key), draftKey)).toBeNull();
    expect(await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('commonroom-draft:') && k.includes('other.ts')))).toEqual([]);
  }
});

test('merge choices carry manual edits across another disk write and save once', async ({ page, workspace }) => {
  await page.evaluate(() => localStorage.setItem('commonroom-draft:other:demo', JSON.stringify({
    project: 'fixture', path: 'demo.ts', time: Date.now(), base: 'const ready = null;\n', content: 'const ready = false;\n',
  })));
  await page.reload();
  await page.locator('#recover').click();
  const dialog = page.locator('dialog.recovery');
  await dialog.getByText('Restore & compare').click();
  await expect(dialog.getByText('Edit result')).toBeDisabled();
  await dialog.getByText('Use mine').click();
  await dialog.getByText('Edit result').press('Enter');
  const lines = dialog.locator('.modified-in-monaco-diff-editor .view-line');
  await expect(dialog.locator('.modified-in-monaco-diff-editor:focus-within')).toHaveCount(1);
  await page.keyboard.press('End');
  await page.keyboard.type(' // manual');
  await writeFile(join(workspace.directory, 'demo.ts'), 'const ready = true;\n// disk\n');
  const save = dialog.getByText('Save result');
  await save.click();
  await expect(dialog.getByRole('status')).toContainText('Disk changed again');
  await expect(lines.first()).toContainText('manual');
  await expect(lines.nth(1)).toContainText('disk');
  const writes = [];
  page.on('request', req => { if (req.method() === 'PUT') writes.push(req.postDataJSON()); });
  await save.evaluate(button => { button.click(); button.click(); });
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#editor .view-line').first()).toContainText('manual');
  expect(writes.map(w => w.content)).toEqual(['const ready = false; // manual\n// disk\n']);
});

test('missing draft downloads preserve the original text and keep the draft', async ({ page, workspace }) => {
  const key = 'commonroom-draft:other:missing';
  const content = 'const title = "résumé";\n';
  await page.evaluate(({ key, content }) => localStorage.setItem(key, JSON.stringify({
    project: 'fixture', path: 'missing.ts', time: Date.now(), base: '', content,
  })), { key, content });
  await page.reload();
  await page.locator('#recover').click();
  const dialog = page.locator('dialog.recovery');
  await dialog.getByText('Restore & compare').click();
  await expect(dialog.getByRole('status')).toContainText('File missing on disk');
  const downloading = page.waitForEvent('download');
  await dialog.getByText('Download copy').click();
  const copy = await downloading;
  expect(copy.suggestedFilename()).toBe('missing.ts');
  const { readFile } = await import('node:fs/promises');
  expect(await readFile(await copy.path(), 'utf8')).toBe(content);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).content, key)).toBe(content);
});

test.describe('Workspace action menus', () => {
  test.use({ seedTree: true });

  test('resizing dismisses the Explorer menu when its sidebar disappears', async ({ page, workspace }) => {
    const file = page.locator('[data-file="file-0.ts"]');
    const menu = page.getByRole('menu', { name: 'Explorer actions' });
    await file.click({ button: 'right' });
    await expect(menu).toBeVisible();
    await page.setViewportSize({ width: 1100, height: 800 });
    await expect(menu).toBeVisible();
    await page.setViewportSize({ width: 850, height: 800 });
    await expect(file).toBeHidden();
    await expect(menu).toHaveCount(0);
  });

  test('tab actions preserve keyboard focus across refresh and protect pinned tabs', async ({ page, workspace }) => {
    const demo = page.locator('[data-tab="demo.ts"]');
    const menu = page.getByRole('menu', { name: 'File tab actions' });
    const item = name => menu.getByRole('menuitem', { name, exact: true });
    await demo.press('Shift+F10');
    await expect(item('Pin')).toBeFocused();
    await expect(item('Close Others')).toBeDisabled();
    await page.keyboard.press('ArrowUp');
    await expect(item('Close All')).toBeFocused();
    await page.keyboard.press('Home');
    await page.keyboard.press('Enter');
    await expect(demo).toBeFocused();
    for (const path of ['file-0.ts', 'file-1.ts']) {
      await page.locator('[data-file="' + path + '"]').click();
      await expect(page.locator('[data-tab="' + path + '"]')).toHaveAttribute('aria-selected', 'true');
    }
    await demo.click({ button: 'right' });
    await expect(item('Unpin')).toBeFocused();
    await page.keyboard.press('End');
    const original = await item('Close All').elementHandle();
    await writeFile(join(workspace.directory, 'added.ts'), '');
    await expect(page.locator('[data-file="added.ts"]')).toBeAttached();
    expect(await original.evaluate(node => node === document.activeElement)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(demo).toBeFocused();
    await demo.press('Shift+F10');
    await item('Close All').click();
    await expect(page.locator('[data-tab]')).toHaveCount(1);
    await expect(demo).toHaveAttribute('aria-selected', 'true');
    await demo.press('Shift+F10');
    await expect(item('Close All')).toBeDisabled();
    await page.keyboard.press('End');
    await expect(item('Close')).toBeFocused();
    await page.locator('#editor .view-line').first().click();
    await expect(menu).toHaveCount(0);
  });

  test('bulk tab actions skip a conflicted editor and keep its text', async ({ page, workspace }) => {
    const tab = path => page.locator('[data-tab="' + path + '"]');
    const demo = tab('demo.ts');
    for (const path of ['file-0.ts', 'file-1.ts']) {
      await page.locator('[data-file="' + path + '"]').click();
      await expect(tab(path)).toHaveAttribute('aria-selected', 'true');
    }
    await page.route('**/api/file', route => route.fulfill({ status: 409, json: { error: 'Changed' } }));
    await page.locator('#editor .view-line').first().click();
    await page.keyboard.type('keep these edits');
    await expect(page.locator('#compare')).toBeVisible();
    await demo.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Close to the Right' }).click();
    await expect(tab('file-0.ts')).toHaveCount(0);
    await expect(tab('file-1.ts')).toHaveAttribute('aria-selected', 'true');
    await demo.press('Shift+F10');
    await expect(page.getByRole('menuitem', { name: 'Close Others' })).toBeDisabled();
    await page.getByRole('menuitem', { name: 'Close All' }).click();
    await expect(demo).toHaveCount(0);
    await expect(page.locator('#editor .view-line').first()).toContainText('keep these edits');
    await expect(page.locator('dialog.confirmation')).toHaveCount(0);
  });

  test('Explorer dismisses a removed target and switches menus without stale actions', async ({ page, workspace }) => {
    const file = page.locator('[data-file="file-0.ts"]');
    const add = page.locator('#explorer-add');
    await add.click();
    await expect(page.locator('[data-fs-action="create-file"]')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(add).toBeFocused();
    await page.locator('[data-tab="demo.ts"]').press('Shift+F10');
    await file.click({ button: 'right' });
    await expect(page.getByRole('menu')).toHaveCount(1);
    await expect(page.locator('[data-fs-action="rename"]')).toBeFocused();
    await rm(join(workspace.directory, 'file-0.ts'));
    await expect(file).toHaveCount(0);
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(add).toBeFocused();
  });
});

test.describe('Workspace panes', () => {
  test.use({ seedTree: true });
  test('a linked conversation keeps its draft across drawers and desktop resize', async ({ page, workspace }) => {
    const url = new URL(page.url());
    url.searchParams.set('thread', 'discussion');
    await page.setViewportSize({ width: 480, height: 650 });
    await page.goto(url.href);
    const reply = page.locator('#reply-input');
    await reply.fill('keep this draft');
    await page.keyboard.press('ControlOrMeta+b');
    await expect(reply).toBeFocused();
    await page.locator('#files-toggle').click();
    await expect(reply).toBeHidden();
    await page.locator('#panel-open').click();
    await expect(reply).toHaveValue('keep this draft');
    await page.setViewportSize({ width: 901, height: 650 });
    await expect(page.locator('#file-tree')).toBeVisible();
    await expect(reply).toBeVisible();
    await expect(reply).toHaveValue('keep this draft');
    await page.setViewportSize({ width: 850, height: 650 });
    await expect(page.locator('#file-tree')).toBeHidden();
    await expect(reply).toBeHidden();
    await page.locator('#panel-open').click();
    await expect(reply).toHaveValue('keep this draft');
  });
  for (const [width, colorScheme] of [[480, 'dark'], [850, 'light'], [900, 'dark']]) {
    test('exclusive drawers and focus at ' + width, async ({ page, workspace }) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: 650 });
      await page.reload();
      await expect(page.locator('#editor .view-line').first()).toContainText('ready');
      const files = page.locator('#files-toggle');
      const tree = page.locator('#file-tree');
      const panel = page.locator('#side-panel');
      await files.click();
      await expect(files).toHaveAttribute('aria-expanded', 'true');
      await expect(tree.locator('[data-file="demo.ts"]')).toBeFocused();
      await page.locator('#questions-shortcut').click();
      await expect(tree).toBeHidden();
      await expect(panel).toBeVisible();
      await expect(page.locator('#panel-tab-threads')).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(panel).toBeHidden();
      await expect(page.locator('#questions-shortcut')).toBeFocused();
      await page.locator('#panel-open').click();
      await files.click();
      await expect(panel).toBeHidden();
      await expect(tree).toBeVisible();
      await page.keyboard.press('Shift+F10');
      await expect(page.locator('#explorer-menu')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(tree).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(files).toBeFocused();
      await page.locator('#questions-shortcut').click();
      await page.keyboard.press('ControlOrMeta+Shift+f');
      await expect(page.locator('#search-panel input')).toBeFocused();
      await expect(panel).toBeHidden();
      await page.keyboard.press('Escape');
      await expect(files).toHaveAttribute('aria-expanded', 'false');
    });
  }

  test('desktop toggles preserve width, editor and independent panel state', async ({ page, workspace }) => {
    const tree = page.locator('#file-tree');
    const handle = page.locator('#explorer-resizer');
    const panel = page.locator('#side-panel');
    const editor = await page.locator('#editor .monaco-editor').first().elementHandle();
    await handle.press('ArrowRight');
    const width = await handle.getAttribute('aria-valuenow');
    const line = page.locator('#editor .view-line').first();
    await line.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' // temporary');
    await page.keyboard.press('ControlOrMeta+Shift+e');
    await expect(tree.locator('[data-file="demo.ts"]')).toBeFocused();
    await page.keyboard.press('ControlOrMeta+b');
    await expect(handle).toBeHidden();
    await expect(tree).toBeHidden();
    await expect(panel).toBeVisible();
    await expect(page.locator('#editor :focus')).toHaveCount(1);
    expect(await editor.evaluate(el => el.isConnected)).toBe(true);
    await expect(line).toContainText('temporary');
    await page.keyboard.press('ControlOrMeta+z');
    await expect(line).toContainText('ready');
    await expect(line).not.toContainText('temporary');
    await page.keyboard.press('ControlOrMeta+p');
    await expect(page.locator('#quick-open')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tree).toBeHidden();
    await page.keyboard.press('ControlOrMeta+Shift+f');
    await expect(page.locator('#search-panel input')).toBeFocused();
    await page.keyboard.press('ControlOrMeta+b');
    await expect(handle).toBeVisible();
    await page.keyboard.press('Escape');
    await tree.locator('[data-file^="src/"]').click();
    await page.locator('#panel-close').click();
    await page.locator('#files-toggle').click();
    await expect(tree).toBeHidden();
    await page.locator('#breadcrumbs > button').click();
    await expect(tree.locator('summary').first()).toBeFocused();
    await page.setViewportSize({ width: 850, height: 650 });
    await page.locator('#questions-shortcut').click();
    await page.setViewportSize({ width: 901, height: 650 });
    await expect(handle).toHaveAttribute('aria-valuenow', width);
    await expect(tree).toBeVisible();
    await expect(panel).toBeHidden();
    await expect(page.locator('#breadcrumbs [aria-current]')).toHaveText('very-long-component-name-to-test-overflow.tsx');
  });
});

test.describe('Workspace navigation', () => {
  test.use({ seedTree: true });
  test('focus Explorer reveals the active row under a closed folder', async ({ page, workspace }) => {
    const file = page.locator('[data-file^="src/"]');
    await file.click();
    await expect(page.locator('#breadcrumbs')).toContainText('very-long-component');
    await page.locator('#collapse-folders').click();
    await expect(file).toBeHidden();
    await page.keyboard.press('ControlOrMeta+Shift+e');
    await expect(file).toBeFocused();
  });

  test('breakpoint changes transfer focus only when its pane disappears', async ({ page, workspace }) => {
    const resize = width => page.setViewportSize({ width, height: 650 });
    const files = page.locator('#files-toggle');
    const panel = page.locator('#panel-open');
    await page.keyboard.press('ControlOrMeta+Shift+e');
    await expect(page.locator('[data-file="demo.ts"]')).toBeFocused();
    await resize(900);
    await expect(files).toBeFocused();
    await files.click();
    await resize(901);
    await expect(page.locator('[data-file="demo.ts"]')).toBeFocused();
    await files.click();
    await page.locator('#panel-close').click();
    await resize(850);
    await files.click();
    await resize(1000);
    await expect(files).toBeFocused();
    await resize(850);
    await panel.click();
    await expect(page.locator('#panel-tab-activity')).toBeFocused();
    await resize(1000);
    await expect(panel).toBeFocused();
    await panel.click();
    await page.locator('#panel-tab-threads').focus();
    await resize(480);
    await expect(panel).toBeFocused();
  });

  test('status position opens Monaco Go to Line for the current file', async ({ page, workspace }) => {
    const writes = [];
    page.on('request', r => { if (r.method() === 'PUT') writes.push(r.url()); });
    const position = page.locator('#cursor-position');
    const input = page.locator('#editor .quick-input-widget input').first();
    await position.click();
    await expect(input).toBeFocused();
    await page.keyboard.type('2');
    await page.keyboard.press('Enter');
    await expect(position).toHaveText('Line 2, Column 1');
    await expect(page.locator('#editor :focus')).toHaveCount(1);
    await position.press('Space');
    await expect(input).toBeFocused();
    await page.keyboard.type('invalid');
    await page.keyboard.press('Escape');
    await expect(position).toHaveText('Line 2, Column 1');
    await expect(page.locator('#editor :focus')).toHaveCount(1);
    await page.locator('[data-file^="src/"]').click();
    await expect(page.locator('#breadcrumbs')).toContainText('very-long-component');
    await page.setViewportSize({ width: 390, height: 650 });
    await position.press('Enter');
    await expect(input).toBeFocused();
    await page.keyboard.type('1:8');
    await page.keyboard.press('Enter');
    await expect(position).toHaveText('Line 1, Column 8');
    expect(writes).toEqual([]);
    const line = page.locator('#editor .view-line').first();
    await page.keyboard.press('End');
    await page.keyboard.type(' // temporary');
    await expect(line).toContainText('temporary');
    await position.click();
    await expect(input).toBeFocused();
    await page.keyboard.type('1:1');
    await page.keyboard.press('Enter');
    await expect(position).toHaveText('Line 1, Column 1');
    await page.keyboard.press('ControlOrMeta+z');
    await expect(line).toContainText('export const label');
    await expect(line).not.toContainText('temporary');
  });

  test('image dimensions and empty workspaces have no Go to Line control', async ({ page, workspace }) => {
    await writeFile(join(workspace.directory, 'pixel.png'), Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
    await page.locator('[data-file="pixel.png"]').click();
    const position = page.locator('#cursor-position');
    await expect(page.locator('#media-position')).toHaveText('1 × 1 pixels');
    await expect(position).toBeHidden();
    await page.locator('[data-close-tab="pixel.png"]').click();
    await expect(position).toBeVisible();
    await expect(page.locator('#media-position')).toBeHidden();
    await page.locator('[data-close-tab="demo.ts"]').click();
    await expect(position).toBeHidden();
  });
});

test.describe('Explorer preview tabs', () => {
  test.use({ seedTree: true });
  function controls(page) {
    const toggle = page.getByRole('button', { name: 'Preview tabs', exact: true });
    const file = path => page.locator('[data-file="' + path + '"]');
    const tab = path => page.locator('[data-tab="' + path + '"]');
    const preview = page.locator('[data-tab][data-preview]');
    async function browse(path) {
      await file(path).click();
      await expect(tab(path)).toHaveAttribute('aria-selected', 'true');
    }
    return { toggle, file, tab, preview, browse };
  }

  test('opt in to one reusable slot, retain permanent files and turn it off', async ({ page, workspace }) => {
    const { toggle, tab, preview, browse } = controls(page);
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await browse('file-0.ts');
    await expect(preview).toHaveCount(0);
    await toggle.click();
    for (const path of ['file-1.ts', 'file-2.ts', 'file-3.ts']) {
      await browse(path);
      await expect(preview).toHaveAccessibleName(path + ', preview');
      await expect(page.locator('[data-tab]')).toHaveCount(3);
    }
    await browse('file-0.ts');
    await expect(tab('file-0.ts')).toHaveAccessibleName('file-0.ts');
    await expect(preview).toHaveAccessibleName('file-3.ts, preview');
    await page.reload();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(preview).toHaveAccessibleName('file-3.ts, preview');
    await toggle.click();
    await expect(preview).toHaveCount(0);
    await browse('file-4.ts');
    await expect(page.locator('[data-tab]')).toHaveCount(4);
  });

  test('double click, keyboard Keep Open and pin promote previews', async ({ page, workspace }) => {
    const { toggle, file, tab, preview, browse } = controls(page);
    await toggle.click();
    await file('file-0.ts').dblclick();
    await expect(tab('file-0.ts')).toHaveAccessibleName('file-0.ts');
    await file('file-1.ts').press('Enter');
    await expect(preview).toHaveAccessibleName('file-1.ts, preview');
    await preview.press('Shift+F10');
    await expect(page.getByRole('menuitem', { name: 'Keep Open' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(tab('file-1.ts')).toBeFocused();
    await browse('file-2.ts');
    await preview.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
    await expect(tab('file-2.ts')).toHaveAccessibleName(/pinned/);
    await browse('file-3.ts');
    await preview.dblclick();
    await expect(preview).toHaveCount(0);
    await browse('file-4.ts');
    await expect(page.locator('[data-tab]')).toHaveCount(6);
  });

  test('failed reads preserve the previous tab and a slow double click uses one read', async ({ page, workspace }) => {
    const { toggle, file, tab, preview, browse } = controls(page);
    await toggle.click();
    await browse('file-0.ts');
    await page.route('**/api/file?**path=file-1.ts*', route =>
      route.fulfill({ status: 404, json: { error: 'Missing preview file' } }));
    await file('file-1.ts').click();
    await expect(page.getByText('Missing preview file')).toBeVisible();
    await expect(preview).toHaveAccessibleName('file-0.ts, preview');
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let reads = 0;
    await page.route('**/api/file?**path=file-2.ts*', async route => {
      reads++;
      await gate;
      await route.continue();
    });
    await file('file-2.ts').dblclick();
    release();
    await expect(tab('file-2.ts')).toHaveAttribute('aria-selected', 'true');
    expect(reads).toBe(1);
    await expect(tab('file-2.ts')).toHaveAccessibleName('file-2.ts');
    await expect(tab('file-0.ts')).toHaveCount(0);
    await expect(preview).toHaveCount(0);
    await browse('file-3.ts');
    await expect(tab('file-2.ts')).toBeVisible();
    await expect(tab('file-0.ts')).toHaveCount(0);
  });

  test('Quick Open keeps active and inactive previews while ordinary tab selection does not', async ({ page, workspace }) => {
    const { toggle, tab, preview, browse } = controls(page);
    await toggle.click();
    for (const path of ['file-0.ts', 'file-1.ts']) {
      await browse(path);
      await tab('demo.ts').click();
      if (path === 'file-0.ts') await tab(path).click();
      await expect(preview).toHaveAccessibleName(path + ', preview');
      await page.keyboard.press('ControlOrMeta+p');
      await page.locator('#quick-open input').fill(path);
      await page.locator('#quick-open .search-file').filter({ hasText: path }).first().click();
      await expect(tab(path)).toHaveAttribute('aria-selected', 'true');
      await expect(preview).toHaveCount(0);
    }
    await browse('file-2.ts');
    await expect(tab('file-0.ts')).toBeVisible();
    await expect(tab('file-1.ts')).toBeVisible();
  });

  test('drawer double-click keeps the file and a single click still previews', async ({ page, workspace }) => {
    const { toggle, file, tab, preview } = controls(page);
    await page.setViewportSize({ width: 480, height: 650 });
    const files = page.locator('#files-toggle');
    await files.click();
    await toggle.click();
    await file('file-0.ts').dblclick();
    await expect(tab('file-0.ts')).toHaveAccessibleName('file-0.ts');
    await expect(files).toHaveAttribute('aria-expanded', 'false');
    await files.click();
    await file('file-1.ts').click();
    await expect(preview).toHaveAccessibleName('file-1.ts, preview');
    await expect(tab('file-0.ts')).toBeVisible();
    await files.click();
    await file('file-2.ts').click();
    await page.keyboard.press('Escape');
    await expect(files).toBeFocused();
    await page.waitForResponse('**/api/tree?project=fixture');
    await expect(preview).toHaveAccessibleName('file-1.ts, preview');
  });

  test('failed and stale image bytes preserve the current preview', async ({ page, workspace }) => {
    const { toggle, file, preview, browse } = controls(page);
    const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    await writeFile(join(workspace.directory, 'pixel.png'), pixel);
    await writeFile(join(workspace.directory, 'other.png'), pixel);
    await toggle.click();
    await browse('file-0.ts');
    let capture;
    const delayed = new Promise(resolve => { capture = resolve; });
    let reads = 0;
    await page.route('**/api/media?**path=pixel.png*', route => {
      reads++;
      if (reads === 1) return route.fulfill({ contentType: 'image/png', body: pixel.subarray(0, 16) });
      if (reads === 2) return capture(route);
      return route.continue();
    });
    await file('pixel.png').click();
    await expect(page.getByText('This image could not be displayed.')).toBeVisible();
    await expect(preview).toHaveAccessibleName('file-0.ts, preview');
    await file('pixel.png').click();
    const pending = await delayed;
    await browse('file-1.ts');
    const response = page.waitForResponse(pending.request().url());
    await pending.fulfill({ contentType: 'image/png', body: pixel });
    await (await response).finished();
    await expect(preview).toHaveAccessibleName('file-1.ts, preview');
    let successfulReads = 0;
    await page.route('**/api/media?**path=other.png*', route => {
      successfulReads++;
      return route.continue();
    });
    await browse('other.png');
    await expect(page.locator('#media-position')).toHaveText('1 × 1 pixels');
    await expect(preview).toHaveAccessibleName('other.png, preview');
    expect(successfulReads).toBe(1);
  });

  test('preview navigation never repeats a failed write of the same edit', async ({ page, workspace }) => {
    const { toggle, tab, browse } = controls(page);
    await toggle.click();
    await browse('file-0.ts');
    const writes = [];
    await page.route('**/api/file', route => {
      writes.push(route.request().postDataJSON().content);
      return route.fulfill({ status: 500, json: { error: 'Write failed' } });
    });
    await page.keyboard.insertText('unsaved');
    await browse('file-1.ts');
    await expect(tab('file-0.ts')).toHaveAccessibleName(/Unsaved/);
    await tab('file-0.ts').click();
    await expect(page.locator('#editor .view-line').first()).toContainText('unsaved');
    await page.keyboard.press('End');
    await page.keyboard.insertText(' update');
    await browse('file-2.ts');
    expect(writes).toEqual(['unsaved', 'unsaved update']);
  });

  test('a superseded restored preview stays replaceable during a slow read', async ({ page, workspace }) => {
    const { toggle, file, tab, preview, browse } = controls(page);
    await toggle.click();
    await browse('file-0.ts');
    await browse('demo.ts');
    await page.reload();
    await expect(page.locator('#editor .view-line').first()).toContainText('ready');
    let capture;
    const pending = new Promise(resolve => { capture = resolve; });
    await page.route('**/api/file?**path=file-0.ts*', route => capture(route), { times: 1 });
    await file('file-0.ts').click();
    const read = await pending;
    await browse('file-1.ts');
    const finished = page.waitForResponse(read.request().url());
    await read.continue();
    await (await finished).finished();
    await expect(tab('file-0.ts')).toHaveCount(0);
    await expect(preview).toHaveAccessibleName('file-1.ts, preview');
    await browse('file-0.ts');
    await expect(page.locator('[data-tab]')).toHaveCount(2);
  });

  test('edits during a delayed preview reach disk before the editor switches', async ({ page, workspace }) => {
    const { toggle, file, preview, browse } = controls(page);
    await toggle.click();
    await browse('file-0.ts');
    let capture;
    const pending = new Promise(resolve => { capture = resolve; });
    await page.route('**/api/file?**path=file-1.ts*', route => capture(route));
    await file('file-1.ts').click();
    const read = await pending;
    await page.locator('#editor .view-line').first().click();
    await page.keyboard.insertText('during load');
    await read.continue();
    await expect(preview).toHaveAccessibleName('file-1.ts, preview');
    expect(await readFile(join(workspace.directory, 'file-0.ts'), 'utf8')).toBe('during load');
  });

  test('a newer selection supersedes a preview waiting for outgoing edits', async ({ page, workspace }) => {
    const { toggle, file, preview, browse } = controls(page);
    await toggle.click();
    await browse('file-0.ts');
    let captureRead, captureWrite;
    const pendingRead = new Promise(resolve => { captureRead = resolve; });
    const pendingWrite = new Promise(resolve => { captureWrite = resolve; });
    await page.route('**/api/file?**path=file-1.ts*', route => captureRead(route), { times: 1 });
    await page.route('**/api/file', route => captureWrite(route), { times: 1 });
    await file('file-1.ts').click();
    const read = await pendingRead;
    await page.locator('#editor .view-line').first().click();
    await page.keyboard.insertText('first');
    await read.continue();
    const write = await pendingWrite;
    await page.keyboard.insertText(' second');
    await file('file-2.ts').click();
    await write.continue();
    await expect(preview).toHaveAccessibleName('file-2.ts, preview');
    expect(await readFile(join(workspace.directory, 'file-0.ts'), 'utf8')).toBe('first second');
    await browse('file-1.ts');
    await expect(preview).toHaveAccessibleName('file-1.ts, preview');
  });

  test('an edit protects a preview through an in-flight save and conflict', async ({ page, workspace }) => {
    const { toggle, tab, preview, browse } = controls(page);
    await toggle.click();
    await browse('file-0.ts');
    let capture;
    const saving = new Promise(resolve => { capture = resolve; });
    await page.route('**/api/file', route => {
      if (route.request().method() === 'PUT') capture(route);
      else return route.continue();
    });
    await page.keyboard.type('retain me');
    await expect(preview).toHaveCount(0);
    const route = await saving;
    await page.locator('[data-file="file-1.ts"]').click();
    await expect(tab('file-0.ts')).toHaveAccessibleName(/Unsaved/);
    await route.fulfill({ status: 409, json: { error: 'conflict' } });
    await expect(preview).toHaveAccessibleName('file-1.ts, preview');
    await browse('file-2.ts');
    await expect(tab('file-0.ts')).toHaveAccessibleName(/Conflict/);
    await tab('file-0.ts').click();
    await expect(page.locator('#editor .view-line').first()).toContainText('retain me');
  });

  test('late text and media results cannot replace a newer preview with the same basename', async ({ page, workspace }) => {
    const { toggle, file, tab, preview, browse } = controls(page);
    await writeFile(join(workspace.directory, 'src/demo.ts'), 'const nested = 1;');
    await writeFile(join(workspace.directory, 'slow.png'), '');
    await expect(file('slow.png')).toBeAttached();
    await toggle.click();
    await browse('file-0.ts');
    let textReady, mediaReady;
    const text = new Promise(resolve => { textReady = resolve; });
    const media = new Promise(resolve => { mediaReady = resolve; });
    await page.route('**/api/file?**path=file-1.ts*', route => textReady(route));
    await page.route('**/api/media/info?**path=slow.png*', route => mediaReady(route));
    await file('file-1.ts').click();
    const first = await text;
    await file('slow.png').click();
    const second = await media;
    await expect(preview).toHaveAccessibleName('file-0.ts, preview');
    await browse('src/demo.ts');
    await expect(tab('demo.ts').locator('.tab-parent')).toBeVisible();
    await expect(preview.locator('.tab-parent')).toContainText('src');
    const finished = [first, second].map(route => page.waitForResponse(route.request().url()));
    await first.continue();
    await second.fulfill({ json: { mime: 'image/png', size: 42 } });
    await Promise.all(finished);
    await expect(page.locator('#editor .view-line').first()).toContainText('nested');
    await expect(preview).toHaveAccessibleName('src/demo.ts, preview');
    await expect(page.locator('[data-tab]')).toHaveCount(2);
  });
});

test('behavior decisions persist for one comparison only', async ({ page, workspace }) => {
  const git = (...args) => execFileSync('git', args, { cwd: workspace.directory });
  git('init');
  async function commit(value) {
    await writeFile(join(workspace.directory, 'demo.ts'), 'const pendingPreview = ' + value + ';\n');
    await writeFile(join(workspace.directory, 'demo.test.ts'), 'expect(pendingPreview).toBe(' + value + ');\n');
    git('add', 'demo.ts', 'demo.test.ts');
    git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', 'commit', '-m', String(value));
  }
  await commit(1);
  await commit(2);
  async function open() {
    await page.locator('.compare-trigger').click();
    await page.getByRole('button', { name: 'Behavior review' }).click();
    await page.getByRole('button', { name: /Review commit/ }).click();
    await expect(page.getByLabel('Patch inventory')).toContainText('2 entries');
    await page.getByRole('button', { name: /Test · demo.test/ }).click();
  }
  await open();
  await expect(page.getByLabel('Decision', { exact: true })).toHaveValue('');
  await page.getByLabel('Decision', { exact: true }).selectOption('Verified');
  await page.getByLabel('Rationale').fill('Compared both values');
  await page.getByText('Save decision').click();
  await expect(page.getByLabel('Patch inventory')).toContainText('Verified');
  await page.keyboard.press('Escape');
  await open();
  await expect(page.getByLabel('Rationale')).toHaveValue('Compared both values');
  await page.keyboard.press('Escape');
  await commit(3);
  await open();
  await expect(page.getByLabel('Rationale')).toHaveValue('');
  await expect(page.getByLabel('Patch inventory')).toContainText('Unreviewed');
});
