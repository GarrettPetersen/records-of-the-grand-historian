#!/usr/bin/env node

import { createServer as createHttpServer } from 'node:http';
import { fork } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import * as z from 'zod/v4';
import {chapterMcpHandler,chapterBootstrap} from './lib/people-chapter-mcp.mjs';
import { positiveEnvironmentInteger } from './lib/grokbot-mcp-runtime-config.mjs';

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const SERVER_VERSION = '1.1.0';
const CLIENT_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'grokbot-mcp-client.mjs');
const OPERATION_WORKER_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'grokbot-mcp-operation-worker.mjs');
const DEFAULT_OPERATION_TIMEOUT_MS = 300_000;

function textResult(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] };
}

function toolHandler(callback) {
  return async (args) => {
    try {
      return textResult(await callback(args));
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: error instanceof Error ? error.message : String(error),
        }],
        isError: true,
      };
    }
  };
}

export function createGrokbotMcpServer(bridge) {
  const server = new McpServer(
    { name: '24histories-people-grokbot', version: SERVER_VERSION },
    {
      instructions:
        'Process exactly one sticky people-glossary claim at a time. Start with resume_or_claim. ' +
        'For each returned chunk, call get_chunk, complete only that sealed packet, and call submit_chunk. ' +
        'For host-assigned sealed reviews, resume_or_claim requires reviewJob; submit_chunk returns report artifacts only. ' +
        'After every chunk is accepted, call finalize_chapter. Never invent a claim token or alter source files.',
    },
  );

  server.registerTool('resume_or_claim', {
    description:
      'Resume this worker\'s sticky Grok Bot chapter, or atomically claim one new chapter if none is active. ' +
      'Omit book and chapter for deadline-balanced extraction allocation. For a host-prepared review, supply its exact reviewJob; this never creates extraction work.',
    inputSchema: z.object({
      worker: z.string().describe('Stable worker ID such as grokbot-01.'),
      book: z.string().optional(),
      chapter: z.string().regex(/^\d{3}$/u).optional(),
      reviewJob: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u).optional(),
    }).refine((value) => Boolean(value.book) === Boolean(value.chapter), {
      message: 'book and chapter must be supplied together',
    }),
    annotations: { title: 'Resume or claim chapter', idempotentHint: true },
  }, toolHandler((args) => bridge.resumeOrClaim(args)));

  server.registerTool('get_chunk', {
    description:
      'Return the prompt, schema, packet, and saved draft for exactly one sealed chunk. ' +
      'Paged identity reviews can also read the source page IDs listed in their sealed review packet.',
    inputSchema: z.object({
      claimToken: z.string().min(20),
      chunkId: z.string().min(1).max(32),
    }),
    annotations: { title: 'Get sealed work chunk or review source page', readOnlyHint: true, idempotentHint: true },
  }, toolHandler((args) => bridge.getChunk(args)));

  server.registerTool('submit_chunk', {
    description:
      'Validate and atomically save a complete extraction for one sealed chunk. ' +
      'Invalid output is rejected without replacing the last valid saved output. Sealed review jobs accept report instead of extraction and never grant quality approval.',
    inputSchema: z.object({
      claimToken: z.string().min(20),
      chunkId: z.string().min(1).max(32),
      extraction: z.record(z.string(), z.unknown()).optional(),
      report: z.record(z.string(), z.unknown()).optional(),
    }).refine(value => (value.extraction === undefined) !== (value.report === undefined), {message:'Supply exactly one extraction or sealed review report'}),
    annotations: { title: 'Submit validated extraction chunk', idempotentHint: true },
  }, toolHandler((args) => bridge.submitChunk(args)));

  server.registerTool('finalize_chapter', {
    description:
      'Assemble all accepted chunks, run complete chapter validation, publish the exact JSON to a GitHub branch, ' +
      'open or reuse its staging pull request, and mark the shared claim submitted. For sealed reviews, only return the stored report receipt; no publication or approval occurs.',
    inputSchema: z.object({ claimToken: z.string().min(20) }),
    annotations: { title: 'Finalize and publish chapter', idempotentHint: true },
  }, toolHandler((args) => bridge.finalizeChapter(args)));

  server.registerTool('worker_status', {
    description: 'List this stable Grok Bot worker\'s extraction claims and host-prepared sealed review jobs. Returned reviews await host acceptance.',
    inputSchema: z.object({ worker: z.string() }),
    annotations: { title: 'Read worker status', readOnlyHint: true, idempotentHint: true },
  }, toolHandler((args) => bridge.status(args)));

  return server;
}

function constantTimeTokenMatch(supplied, expected) {
  const left = Buffer.from(supplied ?? '');
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function bearerToken(req) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  return header.slice('Bearer '.length);
}

function normalizeHost(value) {
  if (!value) return '';
  if (value.startsWith('[')) return value.slice(0, value.indexOf(']') + 1).toLowerCase();
  return value.split(':')[0].toLowerCase();
}

function commaSet(value) {
  return new Set(String(value ?? '').split(',').map((item) => item.trim().toLowerCase()).filter(Boolean));
}

function bootstrapScript(authToken) {
  if (!/^[a-f0-9]{64}$/u.test(authToken)) throw new Error('Bootstrap auth token has an invalid format');
  return `#!/bin/sh
set -eu
umask 077
mkdir -p "$HOME/.config/24histories" "$HOME/.local/bin" "$HOME/.local/lib/24histories"
printf '%s\\n' '${authToken}' > "$HOME/.config/24histories/grokbot-mcp-token"
curl -fsS https://grokbot-mcp.24histories.com/grokbot-mcp-client.mjs \\
  -o "$HOME/.local/lib/24histories/grokbot-mcp-client.mjs"
chmod 700 "$HOME/.local/lib/24histories/grokbot-mcp-client.mjs"
cat > "$HOME/.local/bin/24histories-people" <<'WRAPPER'
#!/bin/sh
set -eu
export GROKBOT_MCP_AUTH_TOKEN="$(cat "$HOME/.config/24histories/grokbot-mcp-token")"
exec node "$HOME/.local/lib/24histories/grokbot-mcp-client.mjs" "$@"
WRAPPER
chmod 700 "$HOME/.local/bin/24histories-people"
"$HOME/.local/bin/24histories-people" status --worker grokbot-01
`;
}

function runIsolatedOperation(env, operation, args) {
  const timeoutMs = positiveEnvironmentInteger(
    env.GROKBOT_MCP_OPERATION_TIMEOUT_MS,
    'GROKBOT_MCP_OPERATION_TIMEOUT_MS',
    DEFAULT_OPERATION_TIMEOUT_MS,
  );
  return new Promise((resolve, reject) => {
    const child = fork(OPERATION_WORKER_FILE, [], {
      env: { ...process.env, ...env },
      execArgv: process.execArgv.filter((arg) => !arg.startsWith('--input-type')),
      serialization: 'json',
      silent: true,
    });
    let stderr = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-4096);
    });
    let settled = false;
    let timer;
    const settle = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.connected) child.disconnect();
      callback(value);
    };
    timer = setTimeout(() => {
      child.kill();
      settle(reject, new Error(`Grok Bot ${operation} operation timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.once('error', (error) => settle(reject, error));
    child.once('exit', (code, signal) => {
      if (!settled) {
        const detail = stderr.trim();
        settle(reject, new Error(
          `Grok Bot ${operation} worker exited before replying (${signal ?? code})${detail ? `: ${detail}` : ''}`,
        ));
      }
    });
    child.once('message', (message) => {
      if (message?.ok === true) settle(resolve, message.result);
      else settle(reject, new Error(message?.error ?? `Grok Bot ${operation} worker failed`));
    });
    child.send({ operation, args }, (error) => {
      if (error) settle(reject, error);
    });
  });
}

function serializeAsyncOperation(callback) {
  let tail = Promise.resolve();
  return (...args) => {
    const run = tail.then(() => callback(...args), () => callback(...args));
    tail = run.catch(() => undefined);
    return run;
  };
}

function isolatedBridge(env) {
  return {
    resumeOrClaim: serializeAsyncOperation((args) => runIsolatedOperation(env, 'resumeOrClaim', args)),
    getChunk: (args) => runIsolatedOperation(env, 'getChunk', args),
    submitChunk: (args) => runIsolatedOperation(env, 'submitChunk', args),
    finalizeChapter: (args) => runIsolatedOperation(env, 'finalizeChapter', args),
    status: (args) => runIsolatedOperation(env, 'status', args),
  };
}

export function startGrokbotMcpServer({ env = process.env, bridge } = {}) {
  const authToken = env.GROKBOT_MCP_AUTH_TOKEN;
  const claimSecret = env.GROKBOT_MCP_CLAIM_SECRET;
  if (!authToken || authToken.length < 32) {
    throw new Error('GROKBOT_MCP_AUTH_TOKEN must contain at least 32 characters');
  }
  if (!claimSecret || claimSecret.length < 32) {
    throw new Error('GROKBOT_MCP_CLAIM_SECRET must contain at least 32 characters');
  }
  const host = env.HOST ?? '127.0.0.1';
  const port = Number(env.PORT ?? 3001);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be 0-65535');
  const allowedHosts = commaSet(env.GROKBOT_MCP_ALLOWED_HOSTS);
  const allowedOrigins = commaSet(env.GROKBOT_MCP_ALLOWED_ORIGINS);
  const publicBind = !['127.0.0.1', '::1', 'localhost'].includes(host.toLowerCase());
  if (publicBind && allowedHosts.size === 0) {
    throw new Error('GROKBOT_MCP_ALLOWED_HOSTS is required when binding a public interface');
  }

  const lane = bridge ?? isolatedBridge(env);
  const handler = createMcpHandler(() => createGrokbotMcpServer(lane), {
    responseMode: 'json',
    legacy: 'stateless',
  });
  const nodeHandler = toNodeHandler(handler);
  const httpServer = createHttpServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    if(req.method==='GET'&&pathname==='/chapter-client.mjs'){
      res.writeHead(200,{'content-type':'text/javascript; charset=utf-8','cache-control':'no-cache'});
      fs.createReadStream(path.join(path.dirname(CLIENT_FILE),'people-chapter-client.mjs')).pipe(res);return;
    }
    const chapterRoute=pathname.match(/^\/(chapter-mcp|chapter-bootstrap)\/([a-z0-9_-]+-\d{3}-[a-f0-9]{12})\/(owner|reviewer)$/);
    if(chapterRoute){
      if(!env.PEOPLE_CHAPTER_ROOT){res.writeHead(503);res.end('Chapter host root is not configured');return;}
      if(allowedHosts.size&&!allowedHosts.has(normalizeHost(req.headers.host))){res.writeHead(403);res.end('Host not allowed');return;}
      if(req.headers.origin&&!allowedOrigins.has(String(req.headers.origin).toLowerCase())){res.writeHead(403);res.end('Origin not allowed');return;}
      try{
        if(chapterRoute[1]==='chapter-bootstrap'){
          if(req.method!=='POST'){res.writeHead(405);res.end();return;}
          const value=chapterBootstrap(env.PEOPLE_CHAPTER_ROOT,chapterRoute[2],chapterRoute[3],String(req.headers['x-bootstrap-key']??''));
          res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));return;
        }
        const scoped=chapterMcpHandler(env.PEOPLE_CHAPTER_ROOT,chapterRoute[2],chapterRoute[3],bearerToken(req));
        void scoped(req,res);
      }catch{res.writeHead(401,{'content-type':'text/plain'});res.end('Unauthorized or unavailable chapter assignment');}
      return;
    }
    if (req.method === 'GET' && pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: '24histories-people-grokbot', version: SERVER_VERSION }));
      return;
    }
    if (req.method === 'GET' && pathname === '/grokbot-mcp-client.mjs') {
      res.writeHead(200, {
        'content-type': 'text/javascript; charset=utf-8',
        'cache-control': 'no-store',
      });
      fs.createReadStream(CLIENT_FILE).pipe(res);
      return;
    }
    if (req.method === 'POST' && pathname === '/bootstrap') {
      const bootstrapFile = env.GROKBOT_MCP_BOOTSTRAP_FILE;
      if (!bootstrapFile || !fs.existsSync(bootstrapFile)) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      const bootstrap = JSON.parse(fs.readFileSync(bootstrapFile, 'utf8'));
      const supplied = String(req.headers['x-bootstrap-key'] ?? '');
      if (!constantTimeTokenMatch(supplied, bootstrap.secret)) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      const script = bootstrapScript(bootstrap.authToken);
      fs.unlinkSync(bootstrapFile);
      res.writeHead(200, {
        'content-type': 'text/x-shellscript; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(script);
      return;
    }
    if (pathname !== '/mcp') {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    if (allowedHosts.size && !allowedHosts.has(normalizeHost(req.headers.host))) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Host not allowed');
      return;
    }
    const origin = String(req.headers.origin ?? '').toLowerCase();
    if (origin && !allowedOrigins.has(origin)) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Origin not allowed');
      return;
    }
    if (!constantTimeTokenMatch(bearerToken(req), authToken)) {
      res.writeHead(401, {
        'content-type': 'text/plain; charset=utf-8',
        'www-authenticate': 'Bearer realm="24histories-grokbot"',
      });
      res.end('Unauthorized');
      return;
    }
    void nodeHandler(req, res);
  });
  httpServer.listen(port, host, () => {
    console.error(`24histories Grok Bot MCP listening on http://${host}:${port}/mcp`);
  });

  const close = async () => {
    await new Promise((resolve, reject) => httpServer.close((error) => error ? reject(error) : resolve()));
    await handler.close();
  };
  return { httpServer, handler, close };
}

if (isMain) {
  const running = startGrokbotMcpServer();
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      running.close()
        .then(() => process.exit(0))
        .catch((error) => {
          console.error(error instanceof Error ? error.message : error);
          process.exit(1);
        });
    });
  }
}
