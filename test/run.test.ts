import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { findApps, findUrl, modulePath, runCommand } from '../src/apps';
import { scanProject } from '../src/imports';
import { freePort, isPortBusy, parseLsof, parseNetstat, parseSs, portOwner, Running, scriptName, stopOwner } from '../src/process';

async function project(files: Record<string, string>, run: (root: string) => void | Promise<void>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'venvy-'));
  try {
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), text);
    }
    await run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

test('finds what can be started, best guess first', () => project({
  'manage.py': 'try:\n    from django.core.management import execute_from_command_line\nexcept ImportError:\n    raise\n',
  'src/shop/__init__.py': '',
  'src/shop/api.py': 'from fastapi import FastAPI\napi: FastAPI = FastAPI(title="x")\n',
  'web.py': 'import flask\nserver = flask.Flask(__name__)\n',
  'factory/__init__.py': 'from flask import Flask\ndef create_app(config=None):\n    app = Flask(__name__)\n    return app\n',
  'needs_args.py': 'from flask import Flask\ndef create_app(config):\n    return Flask(__name__)\n',
  'dash.py': 'import streamlit as st\n',
  'job.py': 'if __name__ == "__main__":\n    print(1)\n',
  'main.py': 'print(1)\n',
  'util.py': 'x = 1\n',
  'tests/test_app.py': 'from fastapi import FastAPI\napp = FastAPI()\n',
}, async (root) => {
  const apps = findApps(await scanProject(root));
  assert.deepEqual(apps.map((a) => `${a.kind} ${a.file.replaceAll('\\', '/')} ${a.target ?? ''}`), [
    'django manage.py ', 'fastapi src/shop/api.py api', 'flask web.py server', 'flask factory/__init__.py create_app',
    'streamlit dash.py ', 'script main.py ', 'script job.py ',
  ]);
  assert.deepEqual(modulePath(root, 'src/shop/api.py'), { dir: 'src', module: 'shop.api' });
  assert.deepEqual(modulePath(root, 'main.py'), { dir: '', module: 'main' });
  const args = (i: number, port?: number) => runCommand(root, 'v', apps[i], port).args.join(' ').replaceAll('\\', '/');
  assert.equal(args(0), 'manage.py runserver 8000');
  assert.equal(args(1, 8001), '-m uvicorn shop.api:api --app-dir src --reload --port 8001');
  assert.equal(args(3), '-m flask --app factory/__init__.py:create_app() run --debug --no-debugger --port 5000');
}));

test('finds the address of a server', () => {
  assert.equal(findUrl('INFO: Uvicorn running on http://127.0.0.1:8766 (Press CTRL+C to quit)', 8766), 'http://127.0.0.1:8766/');
  assert.equal(findUrl(' * Running on http://0.0.0.0:5001', 5001), 'http://localhost:5001/');
  assert.equal(findUrl('using http://localhost:9200\nRunning on http://127.0.0.1:8000', 8000), 'http://127.0.0.1:8000/');
  assert.equal(findUrl('fetching http://localhost:9200/items'), undefined);
  assert.equal(findUrl('Running on http://evil.example:8000', 8000), undefined);
});

test('reads port owners and never shows arguments', () => {
  assert.deepEqual(parseLsof('p600\ncControlCenter\nu501\nf12\n'), { pid: 600, name: 'ControlCenter' });
  assert.equal(parseLsof(''), undefined);
  assert.deepEqual(parseSs('LISTEN 0 5 0.0.0.0:8000 0.0.0.0:* users:(("python3",pid=42,fd=3))'), { pid: 42, name: 'python3' });
  const table = '  TCP    127.0.0.1:80001   0.0.0.0:0   LISTENING   1\r\n  TCP    127.0.0.1:5000   1.1.1.1:443   ESTABLISHED   2\r\n  TCP    0.0.0.0:5000   0.0.0.0:0   ABHÖREN   77\r\n';
  assert.equal(parseNetstat(table, 5000), 77);
  assert.equal(scriptName('/usr/bin/python3 /a b/server.py --token=abc'), 'server.py');
  assert.equal(scriptName('python -m uvicorn main:app --key s3cret'), 'uvicorn');
});

const node = (code: string) => ({ file: process.execPath, args: ['-e', code] });

test('runs programs, passes input and reports the exit code', async () => {
  let out = '';
  const program = new Running(node('process.stdin.on("data", (d) => { console.log("got " + d); process.exit(3); })'), { cwd: os.tmpdir() }, (s) => (out += s));
  program.write('hi\n');
  assert.equal(await program.done, 3);
  assert.match(out, /got hi/);
  const missing = new Running({ file: 'venvy-no-such-program', args: [] }, { cwd: os.tmpdir() }, (s) => (out += s));
  assert.equal(await missing.done, undefined);
  assert.match(out, /ENOENT/);
});

test('stopping also ends child processes, and a busy port names its owner', async () => {
  const start = await freePort(20000 + (process.pid % 20000));
  const port = start!;
  assert.equal(await isPortBusy(port), false);
  const server = `require("net").createServer().listen(${port}, "127.0.0.1", () => console.log("up"))`;
  let up!: () => void;
  const ready = new Promise<void>((resolve) => (up = resolve));
  const parent = new Running(node(`require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(server)}], { stdio: "inherit" })`), { cwd: os.tmpdir() }, (s) => s.includes('up') && up());
  await ready;
  assert.equal(await isPortBusy(port), true);
  const owner = await portOwner(port);
  assert.match(owner?.name ?? '', /node/i);
  assert.equal(await stopOwner(port, { pid: owner!.pid + 1, name: owner!.name }), false, 'a different process is left alone');
  assert.equal(await isPortBusy(port), true);
  await parent.stop();
  assert.equal(await isPortBusy(port), false);
});

test('a server on every address counts as busy', async () => {
  const server = net.createServer().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  assert.equal(await isPortBusy((server.address() as net.AddressInfo).port), true);
  server.close();
});
