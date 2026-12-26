import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { installedBrew, isSafeVersion, isUvProject, releaseVersions } from '../src/core';
import { format, knownKeys, resolveLanguage, strings } from '../src/i18n';
import { addMissingEnv, checkProject, envKeys, ignoreEnv } from '../src/project';

const root = path.join(__dirname, '..', '..');

function inTemp(run: (dir: string) => void | Promise<void>) {
  return async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'venvy-'));
    try {
      await run(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  };
}

test('reads .env key names, not multi-line values', () => {
  assert.deepEqual(envKeys('# A=1\nexport B = 2\r\nC=\nKEY="line\nNOT_A_KEY=x\nend"\nD=\'x\'\nbad line\n'), ['B', 'C', 'KEY', 'D']);
});

test('checks and repairs .env without exposing or changing values', inTemp(async (dir) => {
  execFileSync('git', ['init', '-q'], { cwd: dir });
  fs.writeFileSync(path.join(dir, '.env.example'), 'TOKEN=\nURL=http://x\nPORT=1\n');
  fs.writeFileSync(path.join(dir, '.env'), 'TOKEN=super-secret');
  const issues = await checkProject(dir);
  assert.deepEqual(issues, [{ id: 'envMissing', file: '.env', keys: ['URL', 'PORT'] }, { id: 'notIgnored', file: '.env' }]);
  assert.ok(!JSON.stringify(issues).includes('super-secret'));

  addMissingEnv(dir);
  assert.equal(fs.readFileSync(path.join(dir, '.env'), 'utf8'), 'TOKEN=super-secret\nURL=\nPORT=\n');
  await ignoreEnv(dir);
  assert.equal(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), '.env\n');
  assert.deepEqual(await checkProject(dir), []);

  execFileSync('git', ['add', '-f', '.env'], { cwd: dir });
  assert.deepEqual(await checkProject(dir), [{ id: 'tracked', file: '.env' }]);
}));

test('outside Git there is no Git warning', inTemp(async (dir) => {
  fs.writeFileSync(path.join(dir, '.env'), 'A=1\n');
  assert.deepEqual(await checkProject(dir), []);
}));

test('validates versions and orders releases', () => {
  for (const ok of ['1.0', '2.0rc1', '1!2.0+cu118']) assert.ok(isSafeVersion(ok));
  for (const bad of ['', '-1', '1 --pre', '1;x', '../1']) assert.ok(!isSafeVersion(bad));
  const file = (day: string, yanked = false) => [{ upload_time_iso_8601: `2025-01-${day}`, yanked }];
  assert.deepEqual(releaseVersions({ '1.0': file('01'), '1.10': file('03'), '1.9': file('02'), '2.0': file('04', true), '0.1': [] }), ['1.10', '1.9', '1.0']);
});

test('detects uv projects and Homebrew installs', inTemp((dir) => {
  const venv = path.join(dir, '.venv');
  assert.ok(!isUvProject(dir, venv, 'uv'));
  fs.writeFileSync(path.join(dir, 'uv.lock'), '');
  fs.writeFileSync(path.join(dir, 'pyproject.toml'), '');
  assert.ok(isUvProject(dir, venv, 'uv'));
  assert.ok(!isUvProject(dir, venv) && !isUvProject(dir, path.join(dir, 'venv'), 'uv'));
  fs.mkdirSync(path.join(dir, 'Cellar', 'ffmpeg'), { recursive: true });
  assert.deepEqual([...installedBrew(path.join(dir, 'bin', 'brew'))], ['formula:ffmpeg']);
}));

test('resolves the language', () => {
  assert.equal(resolveLanguage('auto', 'tr'), 'tr');
  assert.equal(resolveLanguage(undefined, 'ru-RU'), 'ru');
  assert.equal(resolveLanguage('en', 'tr'), 'en');
  assert.equal(resolveLanguage('auto', 'de'), 'en');
  assert.equal(format('{0} / {1}', 'a', 'b'), 'a / b');
});

test('every string in use is translated, with matching placeholders', () => {
  const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
  const code = ['extension', 'runner', 'explain'].map((name) => read(`src/${name}.ts`)).join('') + read('media/panel.js');
  const used = new Set([...read('media/panel.html').matchAll(/data-t>([^<]+)</g)].map((m) => m[1]));
  for (const call of code.matchAll(/\bt\(([^\n]*)/g)) {
    for (const s of call[1].matchAll(/'([^'\n]{3,})'/g)) if (/^[A-Z.{#"]/.test(s[1])) used.add(s[1]);
  }
  const known = new Set(knownKeys());
  assert.ok(used.size > 50);
  assert.deepEqual([...used].filter((key) => !known.has(key) && !['PyPI', 'Homebrew'].includes(key)), []);
  const holes = (s: string) => [...new Set(s.match(/\{\d\}/g) ?? [])].sort().join();
  for (const language of ['tr', 'ru'] as const) {
    for (const [key, value] of Object.entries(strings(language))) {
      assert.ok(value, key);
      assert.equal(holes(value), holes(key), key);
    }
  }
  const nls = (suffix: string) => Object.keys(JSON.parse(read(`package.nls${suffix}.json`)));
  assert.deepEqual(nls('.tr'), nls(''));
  assert.deepEqual(nls('.ru'), nls(''));
});
