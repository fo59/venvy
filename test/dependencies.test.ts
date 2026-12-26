import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { compareDeclared, Distribution, parseCheck, parsePyproject, readRequirements } from '../src/dependencies';
import { parsePython, Scan } from '../src/imports';

test('reads conflicts from pip and uv', () => {
  const pip = 'requests 2.32.3 requires idna, which is not installed.\nrequests 2.32.3 has requirement urllib3<3,>=1.21.1, but you have urllib3 1.20.\n';
  const uv = "Checked 3 packages in 1ms\nThe package `requests` requires `idna>=2.5,<4`, but it's not installed\nThe package `requests` requires `urllib3>=1.21.1,<3`, but `1.20` is installed\n";
  assert.deepEqual(parseCheck(pip), [
    { id: 'conflict', name: 'requests', needs: 'idna', has: undefined },
    { id: 'conflict', name: 'requests', needs: 'urllib3<3,>=1.21.1', has: '1.20' },
  ]);
  assert.deepEqual(parseCheck(uv).map((i) => 'has' in i && i.has), [undefined, '1.20']);
  assert.deepEqual(parseCheck('No broken requirements found.\n'), []);
});

test('reads requirement files, but not outside the project', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'venvy-'));
  try {
    const write = (file: string, text: string) => fs.writeFileSync(path.join(root, file), text);
    write('base.txt', 'idna\n-r requirements.txt\n');
    write('requirements.txt', '# c\nFlask[async]>=2 ; python_version > "3"\n-r base.txt\n-e .\n./local\nhttps://x/y.whl\ngit+https://x/y#egg=thing\nsix==1 \\\n  --hash=sha256:aa\nurl-pkg @ https://x\n');
    assert.deepEqual(readRequirements(root), ['Flask', 'idna', 'thing', 'six', 'url-pkg']);
    write('requirements.txt', '-r ../secret.txt\n');
    assert.equal(readRequirements(root), undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('reads pyproject.toml data', () => {
  const data = { project: { dependencies: ['httpx>=1'], 'optional-dependencies': { x: ['rich'] } }, 'dependency-groups': { dev: ['pytest', { 'include-group': 'x' }] } };
  assert.deepEqual(parsePyproject(JSON.stringify(data)), { file: 'pyproject.toml', runtime: ['httpx'], other: ['rich', 'pytest'] });
  assert.deepEqual(parsePyproject('{"tool":{"poetry":{"dependencies":{"python":"^3","django":"^5"}}}}')?.runtime, ['django']);
  assert.equal(parsePyproject('{"tool":{}}'), undefined);
  assert.equal(parsePyproject('{"project":{"dynamic":["dependencies"],"dependencies":[]}}'), undefined);
});

test('finds undeclared and unused packages without false alarms', () => {
  const dist = (name: string, modules: string[], more: Partial<Distribution> = {}): Distribution => ({ name, modules, requires: [], entryPoints: false, ...more });
  const installed = [
    dist('PyYAML', ['yaml', '_yaml']), dist('requests', ['requests'], { requires: ['idna'] }), dist('idna', ['idna']), dist('six', ['six']),
    dist('gunicorn', ['gunicorn'], { entryPoints: true }), dist('psycopg2-binary', ['psycopg2']), dist('plugin', ['my_plugin']),
    dist('google-a', ['google']), dist('google-b', ['google']), dist('ujson', ['ujson']),
  ];
  const source = 'import yaml\nimport requests\nimport google\nimport helpers\nimport os\ntry:\n    import ujson\nexcept ImportError:\n    ujson = None\n';
  const scan: Scan = { files: [{ file: 'a.py', info: parsePython(source) }], local: new Set(['helpers']), other: [], partial: false };
  const declared = { file: 'requirements.txt', runtime: ['Requests', 'idna', 'six', 'gunicorn', 'psycopg2-binary', 'plugin', 'ujson', 'not-installed'], other: [] };
  const text = `${source}PLUGINS = ["my_plugin"]`;
  assert.deepEqual(compareDeclared(declared, scan, installed, text), [
    { id: 'undeclared', name: 'PyYAML', file: 'a.py', line: 1 },
    { id: 'unused', name: 'six', file: 'requirements.txt' },
  ]);
  assert.deepEqual(compareDeclared({ ...declared, other: ['pyyaml'] }, { ...scan, partial: true }, installed, text), []);
});
