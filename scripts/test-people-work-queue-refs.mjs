import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

const exec = promisify(execFile);
const queueModule = new URL('./lib/people-work-queue.mjs', import.meta.url).href;
const peopleConfig = fileURLToPath(new URL('../data/people/config.json', import.meta.url));
const branch = 'test-people-queue';

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function queueCommand(repo, action) {
  const script = `import { readRemotePeopleWorkLedger as read, mutateRemotePeopleWorkLedger as write } from ${JSON.stringify(queueModule)};
    const options = { branch: ${JSON.stringify(branch)} };
    ${action}`;
  return exec(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, PEOPLE_REPO_ROOT: repo },
  });
}

function createClient(root, name, remote) {
  const repo = path.join(root, name);
  git(root, ['init', '--quiet', repo]);
  git(repo, ['remote', 'add', 'origin', remote]);
  const configDir = path.join(repo, 'data', 'people');
  fs.mkdirSync(configDir, { recursive: true });
  fs.copyFileSync(peopleConfig, path.join(configDir, 'config.json'));
  return repo;
}

test('concurrent cold queue readers pin the advertised commit without shared ref writes', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'people-queue-refs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const remote = path.join(root, 'remote.git');
  git(root, ['init', '--bare', '--quiet', remote]);
  const writer = createClient(root, 'writer', remote);
  const reader = createClient(root, 'reader', remote);
  const readEntries = 'console.log(JSON.stringify(read(options).testEntries ?? null));';

  assert.equal(JSON.parse((await queueCommand(reader, readEntries)).stdout), null);
  await queueCommand(writer, 'write(ledger => { ledger.testEntries = { initial: true }; }, options);');
  const observations = await Promise.all(Array.from({ length: 6 }, () => queueCommand(reader, readEntries)));
  for (const { stdout } of observations) assert.deepEqual(JSON.parse(stdout), { initial: true });
  assert.equal(git(reader, ['for-each-ref', 'refs/remotes/origin']).trim(), '');
  assert.equal(fs.existsSync(path.join(reader, '.git', 'FETCH_HEAD')), false);

  await Promise.all([0, 1, 2].map(id => queueCommand(reader,
    `write(ledger => { ledger.testEntries[${id}] = true; }, options);`)));
  assert.deepEqual(JSON.parse((await queueCommand(writer, readEntries)).stdout), {
    initial: true, 0: true, 1: true, 2: true,
  });
});
