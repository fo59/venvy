import assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';
import { diagnoseInstall, diagnoseRun, unexplained } from '../src/diagnose';
import { explain } from '../src/explain';
import { format } from '../src/i18n';

const root = path.resolve('/work/shop');
const context = { root, local: new Set(['helpers']), port: 8000 };
const frame = (file: string, line: number, name = '<module>') => `  File "${path.join(root, file)}", line ${line}, in ${name}\n    code()\n`;
const trace = (frames: string, error: string) => `Traceback (most recent call last):\n${frames}${error}\n`;
const short = (text: string) => {
  const p = diagnoseRun(text, context);
  return p && [p.kind, p.name ?? p.port, p.file && `${p.file.replaceAll('\\', '/')}:${p.line}`].filter(Boolean).join(' ');
};

test('recognizes common errors and points at the user\'s own code', () => {
  const own = frame('app/main.py', 12);
  const library = frame('.venv/lib/python3.13/site-packages/x/y.py', 99);
  const cases: [string, string | undefined][] = [
    [trace(own, "ModuleNotFoundError: No module named 'cv2'"), 'missingModule cv2 app/main.py:12'],
    [trace(own + library, "ModuleNotFoundError: No module named 'yaml.loader'"), 'missingModule yaml app/main.py:12'],
    [trace(own, "ModuleNotFoundError: No module named 'helpers'"), 'localModule helpers app/main.py:12'],
    [trace(own, "ModuleNotFoundError: No module named 'distutils'"), 'removedModule distutils app/main.py:12'],
    ['/work/shop/.venv/bin/python: No module named uvicorn\n', 'missingModule uvicorn'],
    ['C:\\p\\.venv\\Scripts\\python.exe: No module named flask\r\n', 'missingModule flask'],
    [trace(own, "ImportError: cannot import name 'a' from 'werkzeug.urls' (/x.py)"), 'importName werkzeug app/main.py:12'],
    [trace(own, "ImportError: cannot import name 'a' from partially initialized module 'b' (most likely due to a circular import)"), 'circularImport app/main.py:12'],
    [trace(own + '  File "<frozen os>", line 717, in __getitem__\n', "KeyError: 'API_KEY'"), 'envMissing API_KEY app/main.py:12'],
    [trace(own, "KeyError: 'price'"), 'other app/main.py:12'],
    [`  File "${path.join(root, 'a.py')}", line 1\n    def f(:\n          ^\nSyntaxError: invalid syntax\n`, 'syntax a.py:1'],
    [trace(own, "FileNotFoundError: [Errno 2] No such file or directory: 'data.csv'"), 'fileMissing data.csv app/main.py:12'],
    [trace(own, 'sqlite3.OperationalError: no such table: users'), 'noTable app/main.py:12'],
    [trace(own, 'psycopg2.OperationalError: connection to server at "localhost" (::1), port 5432 failed: Connection refused'), 'refused 5432 app/main.py:12'],
    [trace(own, 'redis.exceptions.ConnectionError: Error 61 connecting to localhost:6379. Connection refused.'), 'refused 6379 app/main.py:12'],
    ['ERROR:    [Errno 48] Address already in use\n', 'port 8000'],
    ['Address already in use\nPort 8765 is in use by another program. Either…\n', 'port 8765'],
    ['Error: That port is already in use.\n', 'port 8000'],
    [`\x1b[31mERROR\x1b[0m:    Exception in ASGI application\n${trace(library + own + frame('fa.py', 4, 'home'), 'ZeroDivisionError: division by zero')}`, 'other fa.py:4'],
    [trace(own, "KeyError: 'a'") + '\nDuring handling of the above exception, another exception occurred:\n\n' + trace(frame('b.py', 3), 'ValueError: bad'), 'other b.py:3'],
    [`  | ${trace(own, 'ValueError: x').trimEnd().split('\n').join('\n  | ')}\n  +------------------------------------\n`, 'other app/main.py:12'],
    [trace(own, 'KeyboardInterrupt'), undefined],
    ['INFO: started\nGET / 200\nError: none\n', undefined],
    ['', undefined],
  ];
  for (const [text, expected] of cases) assert.equal(short(text), expected, text);
  assert.equal(unexplained('a\nlast words\n\n').message, 'last words');
});

test('stays fast on hostile output', () => {
  const started = Date.now();
  for (const text of ['  File "a.py", line 1\n'.repeat(50_000), '|'.repeat(1e6), `Traceback (most recent call last):\n${'A.'.repeat(5e5)}`, '\x1b]'.repeat(5e5), 'because '.repeat(1e5)]) {
    diagnoseRun(text, context);
    diagnoseInstall(text);
  }
  assert.ok(Date.now() - started < 3000);
});

test('explains failed installs', () => {
  const cases: [string, string, string?][] = [
    ['ERROR: Could not find a version that satisfies the requirement zz-no (from versions: none)\nERROR: No matching distribution found for zz-no\n', 'noVersion', 'zz-no'],
    ['ERROR: Ignored the following versions that require a different python version: 0.8 Requires-Python >=3.6,<3.7\nERROR: Could not find a version that satisfies the requirement dataclasses==0.8 (from versions: 0.1, 0.6)\n', 'pythonVersion', 'dataclasses'],
    ['ERROR: Ignored the following versions that require a different python version: 0.8 Requires-Python >=3.6,<3.7\nERROR: Could not find a version that satisfies the requirement dataclasses==99 (from versions: 0.1, 0.6)\n', 'noVersion', 'dataclasses==99'],
    ['The conflict is caused by:\n    The user requested urllib3==2.0\n    botocore 1.30.0 depends on urllib3<1.27\n\nERROR: ResolutionImpossible: for help visit\n', 'conflict'],
    ['error: No solution found when resolving dependencies\n  cause: Because botocore==1.30.0 depends on urllib3>=1.25.4,<1.27 and you require urllib3==2.0, we can conclude that your requirements and botocore==1.30.0 are incompatible.\n', 'conflict'],
    ['error: No solution found when resolving dependencies\n  cause: Because zz-no was not found in the package registry and you require zz-no, we can conclude that your requirements are unsatisfiable.\n', 'noVersion', 'zz-no'],
    ['error: No solution found when resolving dependencies\n  cause: Because the requested Python version (>=3.8) does not satisfy Python>=3.10 and x depends on Python>=3.10, we can conclude\n', 'pythonVersion'],
    ['error: metadata-generation-failed\nerror: command clang failed: No such file or directory\n', 'build'],
    ['ERROR: Failed building wheel for lxml\n', 'build', 'lxml'],
    ['error: proxy-connection-failed\n', 'offline'],
    ['error: Request failed after 3 retries\n  cause: client error (Connect)\n  cause: tcp connect error\n', 'offline'],
    ['OSError: [Errno 28] No space left on device\n', 'diskFull'],
    ['ERROR: something new\n', 'other'],
  ];
  for (const [text, kind, name] of cases) {
    const problem = diagnoseInstall(text);
    assert.deepEqual([problem?.kind, problem?.name], [kind, name], text);
    assert.ok(problem?.message, text);
  }
  assert.equal(diagnoseInstall('Successfully installed six\n'), undefined);
});

test('explanations use what is known about the project', () => {
  const env = { kind: 'envMissing', name: 'KEY', message: '' } as const;
  assert.match(explain(env, format, { envKeys: ['KEY'] }).body, /load_dotenv/);
  assert.equal(explain(env, format).fix, undefined);
  assert.equal(explain({ kind: 'noTable', message: '' }, format, { django: true }).fix, 'migrate');
  assert.equal(explain({ kind: 'refused', port: 5432, message: '' }, format).title, 'PostgreSQL is not answering');
});
