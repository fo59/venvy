import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { BrewPackage, brewCommand, cleanFreeze, parseInstalled, pipQuery, pipUninstallCommand, venvVersion, createVenvCommand, findVenv, isSafeName, normalize, pipCommand, search, venvPython } from '../src/core';

const pypi = '\npandas\npandas-stubs\ngeopandas\npandasql\nmy-pandas\nffmpeg-python\n';
const ranks = new Map([['pandas', 1], ['pandas-stubs', 50]]);
const brew: BrewPackage[] = [
  { source: 'formula', name: 'ffmpeg', desc: 'Play and convert', version: '8' },
  { source: 'formula', name: 'python@3.13', desc: '', version: '3.13' },
];

test('ranks exact, prefix, word start, then substring', () => {
  assert.deepEqual(search('Pandas', pypi, ranks, []).map((m) => m.name),
    ['pandas', 'pandas-stubs', 'pandasql', 'my-pandas', 'geopandas']);
});

test('mixes PyPI and Homebrew', () => {
  assert.deepEqual(search('ffmpeg', pypi, ranks, brew).map((m) => [m.source, m.name]),
    [['formula', 'ffmpeg'], ['pypi', 'ffmpeg-python']]);
});

test('finds versioned formulae', () => {
  assert.equal(search('python@3.13', pypi, ranks, brew)[0].name, 'python@3.13');
});

test('ignores short and unsafe queries', () => {
  for (const q of ['', 'p', '--index-url', 'a\nb', '../x']) assert.deepEqual(search(q, pypi, ranks, brew), []);
});

test('respects the limit', () => assert.equal(search('pandas', pypi, ranks, [], 2).length, 2));

test('normalizes and validates names', () => {
  assert.equal(normalize('Foo._Bar'), 'foo-bar');
  assert.ok(isSafeName('python@3.13') && isSafeName('c++filt'));
  for (const bad of ['-r', 'a b', 'a;b', 'https://x', '']) assert.ok(!isSafeName(bad));
});

test('builds commands', () => {
  assert.deepEqual(createVenvCommand('/p/.venv', '/bin/uv', '/bin/python3')?.args, ['venv', '--seed', '/p/.venv']);
  assert.deepEqual(createVenvCommand('/p/.venv', undefined, '/bin/python3')?.args, ['-I', '-m', 'venv', '/p/.venv']);
  assert.equal(createVenvCommand('/p/.venv'), undefined);
  assert.equal(pipCommand('/p/.venv', ['pandas']).file, venvPython('/p/.venv'));
  assert.deepEqual(brewCommand('brew', brew[0]).args, ['install', '--formula', 'ffmpeg']);
});

test('finds only usable venvs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'venvy-'));
  try {
    const venv = path.join(dir, '.venv');
    assert.equal(findVenv(dir), undefined);
    fs.mkdirSync(path.dirname(venvPython(venv)), { recursive: true });
    fs.writeFileSync(path.join(venv, 'pyvenv.cfg'), '');
    assert.equal(findVenv(dir), undefined);
    fs.writeFileSync(venvPython(venv), '');
    assert.equal(findVenv(dir), venv);
    fs.writeFileSync(path.join(venv, 'pyvenv.cfg'), 'home = /x\nversion_info = 3.13.1\n');
    assert.equal(venvVersion(venv), '3.13.1');
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('queries, uninstalls and parses pip output', () => {
  assert.deepEqual(pipQuery('/v', ['list', '--format=json'], 'uv').args, ['pip', 'list', '--python', venvPython('/v'), '--format=json']);
  assert.ok(pipUninstallCommand('/v', 'six').args.includes('-y'));
  assert.deepEqual(parseInstalled('[{"name":"six","version":"1","latest_version":"2"}]'), [{ name: 'six', version: '1', latest: '2' }]);
  assert.equal(cleanFreeze('pip==25\npip-tools==7\r\nsix==1\n'), 'pip-tools==7\nsix==1\n');
  assert.equal(cleanFreeze('pip==25\n'), '');
});
