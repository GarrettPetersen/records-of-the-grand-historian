#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { REPO_ROOT } from './lib/people-content.mjs';

const { values: { revision } } = parseArgs({ options: { revision: { type: 'string' } } });
assert(/^[a-f0-9]{40}$/u.test(revision ?? ''), 'Supply --revision with the exact diagnostic commit SHA');
const git = (...args) => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' });
assert.equal(git('rev-parse', `${revision}^{commit}`).trim(), revision, 'Diagnostic revision is not a commit');
const parent = git('show', '-s', '--format=%P', revision).trim();
assert(/^[a-f0-9]{40}$/u.test(parent), 'Diagnostic commit must have exactly one parent');

const workflow = git('show', `${revision}:.github/workflows/people-registry-build.yml`);
const sourceParents = [...workflow.matchAll(/^ +SOURCE_PARENT: *(['"]?)([a-f0-9]{40})\1 *$/gmu)];
assert.equal(sourceParents.length, 1, 'Diagnostic workflow must have one literal SOURCE_PARENT binding');
const configuredParent = sourceParents[0][2];
assert(configuredParent === parent,
  `Hosted workflow SOURCE_PARENT ${configuredParent} differs from commit parent ${parent}`);
console.log(JSON.stringify({ revision, sourceParent: parent }));
