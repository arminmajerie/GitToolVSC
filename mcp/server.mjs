import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const agent = require('../out/agent.js');

const tools = [
  {
    name: 'gittool_status',
    description: 'Show the selected Git Tool repository and whether every nested submodule is checked out at the commit the parent records.',
    inputSchema: { type: 'object', properties: { repo: { type: 'string' } }, required: ['repo'] }
  },
  {
    name: 'gittool_checkout',
    description: 'Check out a branch, remote branch, or commit with Git Tool, then check out every nested submodule at the commit that revision records.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string' },
        ref: { type: 'string' },
        kind: { type: 'string', enum: ['local', 'remote', 'detach'] }
      },
      required: ['repo', 'ref']
    }
  },
  {
    name: 'gittool_align_submodules',
    description: 'Move every nested submodule onto the commit recorded by the repository that is already checked out.',
    inputSchema: { type: 'object', properties: { repo: { type: 'string' } }, required: ['repo'] }
  }
];

function send(message) {
  const json = JSON.stringify(message);
  process.stdout.write(`Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`);
}

function result(id, value) {
  send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] } });
}

async function call(name, args) {
  if (name === 'gittool_status') return agent.status(args.repo);
  if (name === 'gittool_checkout') return agent.checkout(args.repo, args.ref, args.kind ?? 'local');
  if (name === 'gittool_align_submodules') return agent.align(args.repo);
  throw new Error(`Unknown tool ${name}`);
}

async function handle(message) {
  const { id, method, params } = message;
  if (method === 'initialize') {
    send({ jsonrpc: '2.0', id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'gittool', version: '0.1.3' } } });
    return;
  }
  if (method === 'notifications/initialized' || method === 'initialized') return;
  if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools } });
    return;
  }
  if (method === 'tools/call') {
    try { result(id, await call(params.name, params.arguments ?? {})); }
    catch (error) { send({ jsonrpc: '2.0', id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } }); }
    return;
  }
  if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method ${method}` } });
}

let buffer = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const end = buffer.indexOf('\r\n\r\n');
    if (end < 0) return;
    const length = Number(/Content-Length:\s*(\d+)/i.exec(buffer.slice(0, end).toString('utf8'))?.[1]);
    if (!Number.isFinite(length)) { buffer = buffer.slice(end + 4); continue; }
    if (buffer.length < end + 4 + length) return;
    const body = buffer.slice(end + 4, end + 4 + length).toString('utf8');
    buffer = buffer.slice(end + 4 + length);
    void handle(JSON.parse(body));
  }
});

process.stdin.on('end', () => process.exit(0));
