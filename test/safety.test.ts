import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { createVenvCommand, findExecutable, pipQuery } from '../src/core';
import { checkProject } from '../src/project';
import { findMalware, lockedSpecs, parseSpec } from '../src/safety';

test('reads exact and open versions, and nothing that has to be resolved', () => {
  assert.deepEqual(parseSpec('Flask'), { name: 'Flask' });
  assert.deepEqual(parseSpec(' uvicorn[standard] == 0.30.1 ; python_version > "3" # why'), { name: 'uvicorn', version: '0.30.1' });
  assert.deepEqual(parseSpec('six==1.16.0  --hash=sha256:aa'), { name: 'six', version: '1.16.0' });
  for (const line of ['a>=1', 'a==1.*', 'a==1,<2', 'a @ https://x/y.whl', '-e .', '# a', '']) assert.equal(parseSpec(line), undefined, line);
});

test('reads every package in uv.lock', () => {
  const text = 'version = 1\n\n[[package]]\nname = "anyio"\nversion = "4.1.0"\nsource = { registry = "x" }\n\n[[package]]\r\nname = "idna"\r\nversion = "3.7"\r\n';
  assert.deepEqual(lockedSpecs(text), [{ name: 'anyio', version: '4.1.0' }, { name: 'idna', version: '3.7' }]);
});

test('finds malware, looks up open versions and reports a failed check', async () => {
  const latest = async (name: string) => ({ good: '2.0', bad: '6.6' })[name];
  const malicious = async (name: string, version: string) => name === 'bad' && version === '6.6';
  assert.deepEqual(await findMalware([{ name: 'good' }, { name: 'bad' }, { name: 'private' }], latest, malicious), ['bad 6.6']);
  assert.deepEqual(await findMalware([{ name: 'bad', version: '1.0' }], latest, malicious), []);
  await assert.rejects(findMalware([{ name: 'good' }], latest, async () => { throw new Error('offline'); }), /offline/);
});

test('files in the project cannot replace pip or venv', (t) => {
  const python = findExecutable(['python3', 'python']);
  if (!python) return t.skip('no Python');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'venvy-')));
  try {
    for (const name of ['pip', 'venv', 'random']) fs.writeFileSync(path.join(root, `${name}.py`), 'print("project code ran")');
    const venv = path.join(root, '.venv');
    const create = createVenvCommand(venv, undefined, python)!;
    execFileSync(create.file, create.args, { cwd: root });
    const list = pipQuery(venv, ['list', '--format=json']);
    const output = execFileSync(list.file, list.args, { cwd: root, encoding: 'utf8' });
    assert.doesNotMatch(output, /project code ran/);
    assert.ok(JSON.parse(output).some((p: { name: string }) => p.name === 'pip'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('checking a repository does not run the programs it names', async (t) => {
  const git = findExecutable(['git']);
  if (!git || process.platform === 'win32') return t.skip('needs Git and a shell');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'venvy-')));
  try {
    execFileSync(git, ['init', '-q'], { cwd: root });
    fs.writeFileSync(path.join(root, 'hook.sh'), '#!/bin/sh\ntouch ran\n', { mode: 0o755 });
    execFileSync(git, ['config', 'core.fsmonitor', './hook.sh'], { cwd: root });
    fs.writeFileSync(path.join(root, '.env'), 'A=1\n');
    assert.deepEqual(await checkProject(root), [{ id: 'notIgnored', file: '.env' }]);
    assert.ok(!fs.existsSync(path.join(root, 'ran')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
