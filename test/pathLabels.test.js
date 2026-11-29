const test = require('node:test');
const assert = require('node:assert/strict');
const { baseName } = require('../webview/src/shared/util.ts');

test('repository labels show the final folder for Windows and slash paths', () => {
  assert.equal(baseName('E:\\workspace\\security-patches\\wry'), 'wry');
  assert.equal(baseName('/workspace/security-patches/wry'), 'wry');
});
