import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { brewCommand, isNewPackage, isSafeName, venvPython } from '../src/core';
import { installedModules, knownPackages, missingImports, parsePython, scanProject, usedEnv } from '../src/imports';
import { documentEnv, undocumentedEnv } from '../src/project';
import { addRequirement, parsePyLauncher, parseUvPythons, recordedPackages, sitePackages, venvProblem, venvWithCommand } from '../src/venv';

function inTemp(run: (dir: string) => void | Promise<void>) {
  return async () => {
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'venvy-'));
    try {
      await run(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  };
}

function write(root: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
}

test('reads real imports only', () => {
  const { imports } = parsePython([
    '"""import fake_doc', 'import fake_doc2"""', '# import fake_comment', 'x = "import fake_string"',
    'import os, numpy as np', 'import google.cloud.storage', 'from yaml import (', '  load)', 'from . import sibling', 'from .pkg import x',
    'try:', '    import tomllib', 'except ModuleNotFoundError:', '    import tomli', 'if TYPE_CHECKING:', '    import typeshed',
    'def f():', '    import cv2', 's = """it\'s"""', 'import after_quotes; x = 1',
  ].join('\r\n'));
  assert.deepEqual(imports.map((i) => i.name), ['os', 'numpy', 'google', 'yaml', 'cv2', 'after_quotes']);
  assert.equal(imports.find((i) => i.name === 'cv2')?.line, 18);
});

test('reads environment variables, not assignments or system ones', () => {
  const { env } = parsePython('os.getenv("A")\nos.environ[\'B\'] # it\'s\nenviron.get( "C", 1)\nos.environ["D"] = "x"\nos.environ["E"] == 1\nos.getenv("HOME")\n# os.getenv("F")\n');
  assert.deepEqual(env.sort(), ['A', 'B', 'C', 'E']);
});

test('a pathological file is parsed quickly', () => {
  const start = Date.now();
  parsePython('"\\'.repeat(200_000));
  parsePython("'''".repeat(100_001));
  parsePython(`${' '.repeat(200_000)}x`);
  parsePython(`import ${'a.'.repeat(100_000)}`);
  parsePython(`from ${'a'.repeat(200_000)}`);
  parsePython('os.getenv('.repeat(50_000));
  parsePython(`os.getenv(${' '.repeat(200_000)}`);
  assert.ok(Date.now() - start < 2000, `${Date.now() - start} ms`);
});

test('finds missing imports and never guesses unknown names', inTemp(async (dir) => {
  write(dir, {
    'app.py': 'import json\nimport cv2\nimport helpers\nimport strange_thing\nimport constructor\nimport requests\n',
    'lib/helpers.py': 'import cv2\nimport os\nos.getenv("TOKEN")\n',
    'node_modules/x.py': 'import nope',
    'myenv/pyvenv.cfg': '', 'myenv/x.py': 'import nope2',
    'sp/requests/__init__.py': '',
  });
  const scan = await scanProject(dir);
  const missing = missingImports(scan, installedModules([path.join(dir, 'sp')]));
  assert.deepEqual(missing.map((m) => [m.name, m.package]).sort(), [['constructor', undefined], ['cv2', 'opencv-python'], ['strange_thing', undefined]]);
  assert.deepEqual(usedEnv(scan), ['TOKEN']);
}));

test('recognizes installed packages by module or distribution name', inTemp((dir) => {
  write(dir, { 'PIL/__init__.py': '', 'six.py': '', '_yaml.cpython-313-darwin.so': '', 'my_editable-1.0.dist-info/METADATA': '' });
  const names = installedModules([dir]);
  for (const name of ['pil', 'six', 'my-editable']) assert.ok(names.has(name), name);
}));

test('known package names are valid', () => {
  for (const name of Object.values(knownPackages())) assert.ok(isSafeName(name), name);
});

test('documents environment variables', inTemp((dir) => {
  assert.equal(undocumentedEnv(dir, ['A']), undefined);
  write(dir, { '.env.example': 'A=1' });
  assert.deepEqual(undocumentedEnv(dir, ['A', 'B']), { file: '.env.example', keys: ['B'] });
  documentEnv(dir, ['A', 'B']);
  assert.equal(fs.readFileSync(path.join(dir, '.env.example'), 'utf8'), 'A=1\nB=\n');
}));

test('edits requirements.txt without disturbing the rest', () => {
  assert.equal(addRequirement('', 'six', '1.0'), 'six==1.0\n');
  assert.equal(addRequirement('# top\nflask>=2', 'six', '1.0'), '# top\nflask>=2\nsix==1.0\n');
  assert.equal(addRequirement('a==1\r\nSix==0.9  # keep\r\n', 'six', '1.0'), 'a==1\r\nSix==1.0  # keep\r\n');
  assert.equal(addRequirement('uvicorn[standard]==0.1 ; python_version > "3.8"\n', 'uvicorn', '2.0'), 'uvicorn[standard]==2.0 ; python_version > "3.8"\n');
  for (const same of ['six>=1\n', 'six==1.*\n', 'six>=1,==1.2\n', 'six @ https://x/six.whl\n', 'six\n']) assert.equal(addRequirement(same, 'six', '9'), same);
  assert.equal(addRequirement('six-extra==1\n', 'six', '2'), 'six-extra==1\nsix==2\n');
  assert.equal(addRequirement('six==1 --hash=sha256:00\n', 'six', '2'), undefined);
});

test('lists Python versions', () => {
  const base = { implementation: 'cpython', variant: 'default', path: null };
  const list = parseUvPythons(JSON.stringify([
    { ...base, version: '3.16.0a3' }, { ...base, version: '3.13.9' }, { ...base, version: '3.13.1', path: '/p313' },
    { ...base, version: '3.9.1' }, { ...base, version: '3.14.0', variant: 'freethreaded' }, { ...base, version: '3.11.1', implementation: 'pypy' },
  ]));
  assert.deepEqual(list, [{ version: '3.13.1', path: '/p313' }, { version: '3.9.1', path: undefined }]);
  assert.deepEqual(parsePyLauncher(' -V:3.13 *        C:\\Py 313\\python.exe\r\n -V:3.9-32         C:\\Py39\\python.exe\r\n'),
    [{ version: '3.13', path: 'C:\\Py 313\\python.exe' }, { version: '3.9', path: 'C:\\Py39\\python.exe' }]);
  assert.equal(venvWithCommand('/v', { version: '3.9' }), undefined);
  assert.deepEqual(venvWithCommand('/v', { version: '3.9' }, 'uv')?.args, ['venv', '--seed', '--python', '3.9', '/v']);
});

test('detects broken and moved venvs', inTemp((dir) => {
  const venv = path.join(dir, '.venv');
  assert.equal(venvProblem(dir), undefined);
  write(venv, { 'pyvenv.cfg': '' });
  assert.deepEqual(venvProblem(dir), { venv, reason: 'broken' });
  const bin = path.dirname(venvPython('.'));
  write(venv, { [venvPython('.')]: '', [path.join(bin, 'activate')]: `export VIRTUAL_ENV="${venv}"\n` });
  assert.equal(venvProblem(dir), undefined);
  write(venv, { [path.join(bin, 'activate')]: `VIRTUAL_ENV='${path.join(dir, 'old', '.venv')}'\n` });
  assert.deepEqual(venvProblem(dir), { venv, reason: 'moved' });
  write(venv, { [path.join(bin, 'activate')]: 'VIRTUAL_ENV="$(dirname "$SCRIPT")"\n' });
  assert.equal(venvProblem(dir), undefined);
}));

test('recovers package versions from a dead venv', inTemp((dir) => {
  const sp = 'lib/python3.13/site-packages';
  write(dir, {
    [`${sp}/six-1.0.dist-info/METADATA`]: 'Name: six\nVersion: 1.0\n\nVersion: 9 in the description',
    [`${sp}/pip-1.dist-info/METADATA`]: 'Name: pip\nVersion: 1\n',
    [`${sp}/evil-1.dist-info/METADATA`]: 'Name: --index-url=http://x\nVersion: 1\n',
    [`${sp}/local-1.dist-info/METADATA`]: 'Name: local\nVersion: 1\n', [`${sp}/local-1.dist-info/direct_url.json`]: '{}',
  });
  assert.equal(sitePackages(dir).length, 1);
  assert.deepEqual(recordedPackages(dir), ['six==1.0']);
}));

test('builds Homebrew commands', () => {
  const pkg = { source: 'cask' as const, name: 'x', desc: '', version: '' };
  assert.deepEqual(brewCommand('brew', pkg, 'uninstall').args, ['uninstall', '--cask', 'x']);
  assert.deepEqual(brewCommand('brew', { ...pkg, source: 'formula' }, 'upgrade').args, ['upgrade', '--formula', 'x']);
});

test('recognizes brand-new packages', () => {
  const file = (day: string) => [{ upload_time_iso_8601: `2025-${day}T00:00:00Z` }];
  const now = Date.parse('2025-03-01T00:00:00Z');
  assert.ok(isNewPackage({ '1': file('02-20'), '0': [] }, now));
  assert.ok(!isNewPackage({ '1': file('02-20'), '0': file('01-01') }, now));
  assert.ok(!isNewPackage({}, now));
});
