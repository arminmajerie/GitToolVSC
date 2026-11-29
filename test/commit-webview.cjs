// Loads the exact HTML the extension generates (real CSP, inlined scripts) and drives the commit view.
const path = require('node:path');
const Module = require('node:module');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const root = path.join(__dirname, '..');
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') {
    return { Uri: { joinPath: (base, ...parts) => ({ fsPath: path.join(base.fsPath, ...parts), toString: () => 'https://webview.test/' + parts.join('/') }) } };
  }
  return load.call(this, request, parent, isMain);
};
const { webviewHtml } = require(path.join(root, 'out', 'html.js'));
const webview = { cspSource: 'https://webview.test', asWebviewUri: uri => uri };
const html = webviewHtml(webview, { fsPath: root }, 'commit');

(async () => {
  const browser = await chromium.launch({ headless: true, channel: 'msedge' });
  try {
    const page = await browser.newPage({ viewport: { width: 640, height: 800 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.addInitScript(() => {
      window.sent = [];
      window.acquireVsCodeApi = () => ({ getState: () => ({}), setState: () => {}, postMessage: m => window.sent.push(m) });
    });
    await page.route('https://webview.test/media/**', route => route.fulfill({ path: path.join(root, new URL(route.request().url()).pathname) }));
    await page.route('https://webview.test/', route => route.fulfill({ contentType: 'text/html', body: html }));
    await page.goto('https://webview.test/');
    await page.evaluate(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'init' } }));
      const repo = name => ({ repo: 'C:\\Git\\' + name, repoName: name, branch: 'SEK-79190-activation', checked: true, staged: [], unstaged: [], untracked: [], conflicts: [], stashes: [{}, {}, {}] });
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'status', repo: 'C:\\Git\\si-sip', repoName: 'si-sip', branch: 'SEK-79190-activation', stashes: [{}, {}, {}],
        repositoryOptions: ['core', 'GitToolVSC', 'si-sip', 'WxServer'].map(n => ({ repo: 'C:\\Git\\' + n, repoName: n })),
        repositories: [repo('si-sip')] } }));
    });
    assert.deepEqual(errors, [], 'webview scripts must load without errors');
    const tabs = await page.locator('.tabs > .tab, .tabs > .repo').allTextContents();
    assert.deepEqual(tabs.map(t => t.trim()), ['Commit', 'Shelf (3)', 'si-sip'], 'repo must sit directly after Shelf');
    assert.equal(await page.locator('.tabs').getByText('SEK-79190-activation').count(), 0, 'branch must not be in the tab bar');
    const above = await page.locator('.current-branch').evaluate(b => b.getBoundingClientRect().bottom <= document.querySelector('textarea.msg').getBoundingClientRect().top);
    assert.ok(above, 'branch must be above the commit message box');
    await page.locator('.tabs > .repo').click();
    assert.deepEqual((await page.locator('.repository-menu-entry').allTextContents()).map(t => t.trim()), ['core', 'GitToolVSC', 'si-sip', 'WxServer']);
    await page.locator('.repository-menu-entry').filter({ hasText: 'WxServer' }).click();
    assert.deepEqual(await page.evaluate(() => window.sent.at(-1)), { type: 'selectRepo', repo: 'C:\\Git\\WxServer' });
    assert.equal(await page.locator('.repository-menu').count(), 0);

    // Seven unstaged files: check four, the other three must stay out of every action.
    await page.evaluate(() => {
      const files = Array.from({ length: 7 }, (_, i) => ({ path: `f${i + 1}.java`, status: 'M' }));
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'status', rootRepo: 'C:\\Git\\si-sip', repo: 'C:\\Git\\si-sip', repoName: 'si-sip', branch: 'SEK-79190-activation', stashes: [],
        repositories: [{ repo: 'C:\\Git\\si-sip', repoName: 'si-sip', branch: 'SEK-79190-activation', staged: [], unstaged: files, untracked: [], conflicts: [], stashes: [] }] } }));
    });
    await page.locator('.group-unstaged + .repository-group').click();
    const fileChecks = page.locator('.tree-row.file .file-check');
    assert.equal(await fileChecks.count(), 7, 'every file has its own checkbox');
    for (let i = 0; i < 7; i++) assert.equal(await fileChecks.nth(i).isChecked(), false, 'unstaged files start unchecked');
    assert.ok(await page.locator('.commit-box').getByRole('button', { name: 'Commit', exact: true }).isDisabled(), 'nothing checked: Commit is disabled');
    for (let i = 0; i < 4; i++) await fileChecks.nth(i).check();
    assert.match(await page.locator('.group-unstaged').textContent(), /4 of 7 checked/);
    assert.ok(await page.locator('.group-unstaged .file-check').evaluate(b => b.indeterminate), 'section checkbox shows a partial selection');
    const four = [{ repo: 'C:\\Git\\si-sip', group: 'unstaged', paths: ['f1.java', 'f2.java', 'f3.java', 'f4.java'] }];
    await page.locator('.toolbar').getByTitle('Stage 4 checked files', { exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.sent.at(-1)), { type: 'groupOperation', operation: 'stage', files: four });
    await page.locator('.group-unstaged').hover();
    await page.locator('.group-unstaged').getByTitle('Rollback 4 checked files', { exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.sent.at(-1)), { type: 'groupOperation', operation: 'rollback', files: four });
    await page.locator('textarea.msg').fill('four files');
    await page.locator('.commit-box').getByRole('button', { name: 'Commit', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.sent.at(-1)), { type: 'commitChecked', message: 'four files', amend: false, push: false, files: four });
    await page.locator('.group-unstaged .file-check').check();
    assert.equal(await page.locator('.tree-row.file .file-check:checked').count(), 7, 'section checkbox checks every file in the section');
    await page.locator('.group-unstaged .file-check').uncheck();
    assert.equal(await page.locator('.tree-row.file .file-check:checked').count(), 0, 'section checkbox clears its files');

    // Commit Message History opens as a dropdown at the History button, not a VS Code Quick Pick.
    const historyButton = page.getByTitle('Commit Message History', { exact: true });
    await historyButton.click();
    assert.equal((await page.evaluate(() => window.sent.at(-1))).type, 'history');
    assert.ok(await page.evaluate(() => window.sent.some(m => m.type === 'promptInteract')), 'clicking marks this panel as the prompt target');
    const messages = ['SEK-78140 small improvement in Monitoring Jobs', 'SEK-79039 fix the last three test cases', 'Initial commit'];
    await page.evaluate(items => window.dispatchEvent(new MessageEvent('message', { data: { type: 'prompt', id: 7, kind: 'pick', title: 'Commit Message History',
      placeholder: 'Type to filter messages', items: items.map(label => ({ label })) } })), messages);
    const dropdown = page.locator('.gt-prompt');
    assert.equal(await dropdown.count(), 1, 'dropdown is rendered inside the panel');
    assert.deepEqual(await dropdown.locator('.gt-prompt-label').allTextContents(), messages);
    const geometry = await page.evaluate(() => {
      const d = document.querySelector('.gt-prompt').getBoundingClientRect();
      const b = [...document.querySelectorAll('button')].find(x => x.title === 'Commit Message History').getBoundingClientRect();
      return { dropBottom: d.bottom, dropTop: d.top, dropLeft: d.left, dropRight: d.right, buttonTop: b.top, buttonLeft: b.left, width: innerWidth };
    });
    assert.ok(geometry.dropBottom <= geometry.buttonTop + 1 && geometry.buttonTop - geometry.dropBottom < 8, 'dropdown opens directly above the History button');
    assert.ok(Math.abs(geometry.dropLeft - Math.max(4, Math.min(geometry.buttonLeft, geometry.width - (geometry.dropRight - geometry.dropLeft) - 4))) < 1, 'dropdown is aligned with the History button');
    assert.ok(await page.locator('.gt-prompt-input').evaluate(i => i === document.activeElement), 'filter box has keyboard focus');
    await page.keyboard.type('fix');
    assert.deepEqual(await dropdown.locator('.gt-prompt-row:not([hidden]) .gt-prompt-label').allTextContents(), [messages[1]]);
    await page.screenshot({ path: path.join(root, 'commit-history-dropdown.png') });
    await page.keyboard.press('Enter');
    assert.deepEqual(await page.evaluate(() => window.sent.at(-1)), { type: 'promptResult', id: 7, index: 1 });
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'promptClose', id: 7 } })));
    assert.equal(await dropdown.count(), 0);

    // Text prompts show validation errors inline and stay open; Escape cancels.
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'prompt', id: 8, kind: 'input', title: 'New Branch', prompt: 'Branch name', value: '' } })));
    await page.keyboard.type('bad name');
    await page.keyboard.press('Enter');
    assert.deepEqual(await page.evaluate(() => window.sent.at(-1)), { type: 'promptResult', id: 8, text: 'bad name' });
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'promptError', id: 8, message: 'Invalid branch name' } })));
    assert.equal(await page.locator('.gt-prompt-error').textContent(), 'Invalid branch name');
    assert.equal(await dropdown.count(), 1);
    await page.keyboard.press('Escape');
    assert.deepEqual(await page.evaluate(() => window.sent.at(-1)), { type: 'promptResult', id: 8, cancelled: true });
    assert.equal(await dropdown.count(), 0);
    await page.screenshot({ path: path.join(root, 'commit-webview-verified.png') });
    assert.deepEqual(errors, []);
    console.log('PASS: generated webview HTML - repo after Shelf, branch above message, per-file checkboxes, in-panel History dropdown and text prompts');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
