const test = require('node:test');
const assert = require('node:assert/strict');
const { subtreeDeepestFirst, forEachWave } = require('../out/treeOrder');

const same = (a, b) => a === b;

test('subtree order puts children before their parent and leaves siblings out', () => {
  const tree = [
    { repo: '/root' },
    { repo: '/root/a', parent: '/root' },
    { repo: '/root/a/b', parent: '/root/a' },
    { repo: '/root/c', parent: '/root' }
  ];
  assert.deepEqual(subtreeDeepestFirst(tree, '/root/a', same).map(n => n.repo), ['/root/a/b', '/root/a']);
  assert.deepEqual(subtreeDeepestFirst(tree, '/root', same).map(n => n.repo), ['/root/a/b', '/root/a', '/root/c', '/root']);
});

test('a wave finishes every child before it starts the parent', async () => {
  const tree = [
    { repo: 'child', parent: 'root' },
    { repo: 'root' }
  ];
  const order = [];
  await forEachWave(subtreeDeepestFirst(tree, 'root', same), 4, same, async node => { order.push(node.repo); });
  assert.deepEqual(order, ['child', 'root']);
});
