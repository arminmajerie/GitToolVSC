const test = require('node:test');
const assert = require('node:assert/strict');
const { presentBranches, reorderNames } = require('../out/branchList');

test('detached HEAD on origin/armin-dev is listed as the local branch', () => {
  const presented = presentBranches('abc', undefined,
    [{ name: 'main', hash: 'def' }],
    [{ name: 'origin/main', hash: 'def' }, { name: 'origin/armin-dev', hash: 'abc' }]);
  assert.equal(presented.current, 'armin-dev');
  assert.equal(presented.detached, true);
  assert.deepEqual(presented.local.map(r => r.name), ['main', 'armin-dev']);
  assert.equal(presented.local.find(r => r.name === 'armin-dev')?.upstream, 'origin/armin-dev');
});

test('detached HEAD on the only matching local branch uses that branch', () => {
  const presented = presentBranches('abc', undefined,
    [{ name: 'armin-dev', hash: 'abc' }, { name: 'main', hash: 'def' }],
    [{ name: 'origin/armin-dev', hash: 'abc' }]);
  assert.equal(presented.current, 'armin-dev');
  assert.deepEqual(presented.local.map(r => r.name), ['armin-dev', 'main']);
});

test('a real checkout is not reported as detached', () => {
  const presented = presentBranches('abc', 'armin-dev', [{ name: 'armin-dev', hash: 'abc' }], []);
  assert.equal(presented.detached, false);
  assert.equal(presented.current, 'armin-dev');
});

test('saved drag order replaces alphabetical and favorite order', () => {
  const presented = presentBranches('abc', 'main', [
    { name: 'a', hash: '1' },
    { name: 'main', hash: 'abc', favorite: true },
    { name: 'z', hash: '2' }
  ], [{ name: 'origin/b', hash: '3' }, { name: 'origin/a', hash: '4', favorite: true }],
  { local: ['z', 'a', 'main'], remote: ['origin/b', 'origin/a'] });
  assert.deepEqual(presented.local.map(r => r.name), ['z', 'a', 'main']);
  assert.deepEqual(presented.remote.map(r => r.name), ['origin/b', 'origin/a']);
});

test('reorder moves a block before the target', () => {
  assert.deepEqual(reorderNames(['a', 'b', 'c', 'd'], ['c'], 'a', 'before'), ['c', 'a', 'b', 'd']);
  assert.deepEqual(reorderNames(['a', 'b', 'c'], ['a'], 'a', 'before'), ['a', 'b', 'c']);
});
