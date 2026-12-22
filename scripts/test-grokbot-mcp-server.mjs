import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { GitHubPublisher, grokbotMcpTokenInternals } from './lib/grokbot-mcp-bridge.mjs';
import { startGrokbotMcpServer } from './grokbot-mcp-server.mjs';
import { DEFAULT_PEOPLE_QUEUE_BRANCH, PEOPLE_QUEUE_FILE } from './lib/people-work-queue.mjs';

const AUTH_TOKEN = 'a'.repeat(48);
const CLAIM_SECRET = 'c'.repeat(48);

test('bootstrap generator creates an owner-only file and refuses to overwrite it', t => {
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'grokbot-mcp-bootstrap-generator-'));
  t.after(() => fs.rmSync(runtime, { recursive: true, force: true }));
  const secrets = path.join(runtime, 'secrets');
  fs.mkdirSync(secrets);
  fs.writeFileSync(path.join(secrets, 'auth-token'), `${AUTH_TOKEN}\n`, { mode: 0o600 });
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'create-grokbot-mcp-bootstrap.mjs');
  const env = { ...process.env, GROKBOT_MCP_RUNTIME_ROOT: runtime };
  const first = spawnSync(process.execPath, [script], { encoding: 'utf8', env });
  assert.equal(first.status, 0, first.stderr);
  const file = path.join(runtime, 'bootstrap.json');
  const bootstrap = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(bootstrap.authToken, AUTH_TOKEN);
  assert.match(bootstrap.secret, /^[a-f0-9]{64}$/u);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const second = spawnSync(process.execPath, [script], { encoding: 'utf8', env });
  assert.notEqual(second.status, 0);
  assert.match(second.stderr, /Refusing to replace an unconsumed bootstrap/u);
});

test('claim tokens reject tampering', () => {
  const payload = {
    version: 1,
    worker: 'grokbot-01',
    book: 'shiji',
    chapter: '001',
    chapterFingerprint: 'sha256:fixture',
    planHash: 'fixture-plan',
  };
  const token = grokbotMcpTokenInternals.makeClaimToken(CLAIM_SECRET, payload);
  assert.deepEqual(grokbotMcpTokenInternals.parseClaimToken(CLAIM_SECRET, token), payload);
  assert.throws(
    () => grokbotMcpTokenInternals.parseClaimToken(CLAIM_SECRET, `${token.slice(0, -1)}x`),
    /Invalid claim token signature/u,
  );
});

test('new Grok Bot publication branches start from the configured staging base', async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const requests = [];
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const route = new URL(url).pathname;
    requests.push({ method, route, body: init.body ? JSON.parse(init.body) : null });
    const json = value => new Response(JSON.stringify(value), { status: 200 });
    if (method === 'GET' && route.endsWith('/git/ref/heads/grokbot/people-testbook-001-grokbot-01')) {
      return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
    }
    if (method === 'GET' && route.endsWith('/git/ref/heads/codex/people-glossary-staging-v2')) {
      return json({ object: { sha: 'staging-parent' } });
    }
    if (method === 'GET' && route.endsWith('/git/commits/staging-parent')) return json({ tree: { sha: 'staging-tree' } });
    if (method === 'POST' && route.endsWith('/git/blobs')) return json({ sha: 'blob' });
    if (method === 'POST' && route.endsWith('/git/trees')) return json({ sha: 'tree' });
    if (method === 'POST' && route.endsWith('/git/commits')) return json({ sha: 'commit' });
    if (method === 'POST' && route.endsWith('/git/refs')) return json({ ref: 'refs/heads/grokbot/people-testbook-001-grokbot-01' });
    throw new Error(`Unexpected GitHub request: ${method} ${route}`);
  };
  const publisher = new GitHubPublisher({
    token: 'token', repository: 'example/repo', baseBranch: 'codex/people-glossary-staging-v2',
  });
  await publisher.ensureBranchFile(
    'grokbot/people-testbook-001-grokbot-01',
    'data/people/extractions/testbook/001.json', Buffer.from('{}'), 'fixture',
  );
  const commit = requests.find(request => request.method === 'POST' && request.route.endsWith('/git/commits'));
  assert.deepEqual(commit.body.parents, ['staging-parent']);
  assert.equal(requests.some(request => request.route.endsWith('/git/ref/heads/master')), false);
});

test('HTTP endpoint requires bearer auth and exposes only the narrow lane tools', async t => {
  const calls = [];
  const bridge = {
    resumeOrClaim: async (args) => ({ operation: 'claim', ...args }),
    getChunk: (args) => ({ operation: 'get', ...args }),
    submitChunk: (args) => ({ operation: 'submit', chunkId: args.chunkId }),
    finalizeChapter: async () => ({ submitted: true }),
    status: (args) => {
      calls.push(args);
      return { worker: args.worker, claims: [] };
    },
  };
  const running = startGrokbotMcpServer({
    bridge,
    env: {
      HOST: '127.0.0.1',
      PORT: '0',
      GROKBOT_MCP_AUTH_TOKEN: AUTH_TOKEN,
      GROKBOT_MCP_CLAIM_SECRET: CLAIM_SECRET,
    },
  });
  t.after(async () => running.close());
  if (!running.httpServer.listening) await once(running.httpServer, 'listening');
  const address = running.httpServer.address();
  const base = `http://127.0.0.1:${address.port}`;

  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  const unauthorized = await fetch(`${base}/mcp`, { method: 'POST', body: '{}' });
  assert.equal(unauthorized.status, 401);

  const client = new Client({ name: 'grokbot-mcp-test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${AUTH_TOKEN}` } },
  });
  await client.connect(transport);
  t.after(async () => client.close());

  const tools = await client.listTools();
  assert.deepEqual(
    tools.tools.map((tool) => tool.name).sort(),
    ['finalize_chapter', 'get_chunk', 'resume_or_claim', 'submit_chunk', 'worker_status'],
  );
  const result = await client.callTool({
    name: 'worker_status',
    arguments: { worker: 'grokbot-01' },
  });
  assert.equal(result.isError, undefined);
  assert.deepEqual(JSON.parse(result.content[0].text), { worker: 'grokbot-01', claims: [] });
  assert.deepEqual(calls, [{ worker: 'grokbot-01' }]);
});

test('authenticated status refreshes through a tracking-ref lock and fails closed when the remote is unavailable', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'grokbot-mcp-queue-test-'));
  const origin = path.join(directory, 'origin.git');
  const publisher = path.join(directory, 'publisher');
  const runtime = path.join(directory, 'runtime');
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  function git(cwd, ...args) {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }

  git(directory, 'init', '--bare', '--initial-branch=master', origin);
  git(directory, 'init', '--initial-branch=master', publisher);
  git(publisher, 'config', 'user.name', 'MCP test');
  git(publisher, 'config', 'user.email', 'mcp-test@example.invalid');
  git(publisher, 'remote', 'add', 'origin', origin);
  git(publisher, 'commit', '--no-gpg-sign', '--allow-empty', '-m', 'Base');
  git(publisher, 'push', 'origin', 'master');
  git(publisher, 'checkout', '--orphan', DEFAULT_PEOPLE_QUEUE_BRANCH);

  function publishLedger(status) {
    fs.writeFileSync(path.join(publisher, PEOPLE_QUEUE_FILE), JSON.stringify({
      schemaVersion: 1,
      updatedAt: '2026-01-01T00:00:00.000Z',
      claims: {
        'shiji/001': {
          lane: 'grokbot', worker: 'grokbot-24', status,
          sticky: true, updatedAt: '2026-01-01T00:00:00.000Z',
        },
        'shiji/002': {
          lane: 'grokbot', worker: 'grokbot-25', status: 'claimed',
          sticky: true, updatedAt: '2026-01-01T00:00:00.000Z',
        },
      },
    }));
    git(publisher, 'add', PEOPLE_QUEUE_FILE);
    git(publisher, 'commit', '--no-gpg-sign', '-m', `Queue: ${status}`);
    git(publisher, 'push', 'origin', DEFAULT_PEOPLE_QUEUE_BRANCH);
    return git(publisher, 'rev-parse', 'HEAD');
  }

  const firstRevision = publishLedger('claimed');
  git(directory, 'clone', '--single-branch', '--depth=1', '--no-tags', pathToFileURL(origin).href, runtime);
  fs.mkdirSync(path.join(runtime, 'data/people'), { recursive: true });
  fs.copyFileSync(new URL('../data/people/config.json', import.meta.url), path.join(runtime, 'data/people/config.json'));

  const running = startGrokbotMcpServer({ env: {
    HOST: '127.0.0.1',
    PORT: '0',
    PEOPLE_REPO_ROOT: runtime,
    GITHUB_TOKEN: '',
    GROKBOT_MCP_AUTH_TOKEN: AUTH_TOKEN,
    GROKBOT_MCP_CLAIM_SECRET: CLAIM_SECRET,
  } });
  t.after(async () => running.close());
  if (!running.httpServer.listening) await once(running.httpServer, 'listening');
  const base = `http://127.0.0.1:${running.httpServer.address().port}`;
  const client = new Client({ name: 'grokbot-queue-test', version: '1.0.0' });
  t.after(async () => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${AUTH_TOKEN}` } },
  }));
  const getStatus = () => client.callTool({ name: 'worker_status', arguments: { worker: 'grokbot-24' } });
  function expectStatus(result, status) {
    assert.ok(!result.isError, result.content[0].text);
    assert.deepEqual(JSON.parse(result.content[0].text), {
      worker: 'grokbot-24', claims: [{ chapter: 'shiji/001', status, prUrl: null }], reviews: [],
    });
  }

  expectStatus(await getStatus(), 'claimed');
  assert.equal(git(runtime, 'cat-file', '-t', firstRevision), 'commit');
  const ref = `refs/remotes/origin/${DEFAULT_PEOPLE_QUEUE_BRANCH}`;
  const lock = path.join(runtime, '.git', `${ref}.lock`);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, '', { flag: 'wx' });

  const secondRevision = publishLedger('ready');
  expectStatus(await getStatus(), 'ready');
  assert.equal(git(runtime, 'cat-file', '-t', secondRevision), 'commit');
  assert.equal(git(runtime, 'for-each-ref', ref), '');
  assert.equal(fs.existsSync(lock), true);

  // A live bridge and cached commit cannot substitute for a reachable queue.
  git(runtime, 'remote', 'set-url', 'origin', path.join(directory, 'unavailable.git'));
  assert.equal((await (await fetch(`${base}/health`)).json()).ok, true);
  const blocked = await getStatus();
  assert.equal(blocked.isError, true);
  assert.match(blocked.content[0].text, /Could not read from remote repository/u);

  git(runtime, 'remote', 'set-url', 'origin', pathToFileURL(origin).href);
  git(publisher, 'rm', PEOPLE_QUEUE_FILE);
  git(publisher, 'commit', '--no-gpg-sign', '-m', 'Queue without a ledger');
  git(publisher, 'push', 'origin', DEFAULT_PEOPLE_QUEUE_BRANCH);
  const missingLedger = await getStatus();
  assert.equal(missingLedger.isError, true);
  assert.match(missingLedger.content[0].text, /exists without people-work-queue\.json/u);

  publishLedger('ready');
  expectStatus(await getStatus(), 'ready');
  assert.equal(git(runtime, 'for-each-ref', ref), '');
});

test('bootstrap URL is high-entropy, single-use, and never cacheable', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'grokbot-mcp-bootstrap-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'bootstrap.json');
  const secret = 'b'.repeat(64);
  fs.writeFileSync(file, JSON.stringify({ secret, authToken: 'd'.repeat(64) }), { mode: 0o600 });
  const running = startGrokbotMcpServer({
    bridge: {},
    env: {
      HOST: '127.0.0.1',
      PORT: '0',
      GROKBOT_MCP_AUTH_TOKEN: AUTH_TOKEN,
      GROKBOT_MCP_CLAIM_SECRET: CLAIM_SECRET,
      GROKBOT_MCP_BOOTSTRAP_FILE: file,
    },
  });
  t.after(async () => running.close());
  if (!running.httpServer.listening) await once(running.httpServer, 'listening');
  const address = running.httpServer.address();
  const url = `http://127.0.0.1:${address.port}/bootstrap`;
  assert.equal((await fetch(url)).status, 404);
  const first = await fetch(url, { method: 'POST', headers: { 'x-bootstrap-key': secret } });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  assert.match(await first.text(), /grokbot-mcp-token/u);
  assert.equal(fs.existsSync(file), false);
  assert.equal((await fetch(url, { method: 'POST', headers: { 'x-bootstrap-key': secret } })).status, 404);
});
