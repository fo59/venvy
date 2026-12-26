import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { compare, historyFile, listHistory, planUndo, readSnapshots, record, undoCommands } from '../src/history';

const SP = path.join('lib', 'python3.13', 'site-packages');

function inTemp(run: (venv: string, set: (packages: Record<string, string>) => void) => void) {
  return () => {
    const venv = fs.mkdtempSync(path.join(os.tmpdir(), 'venvy-'));
    const set = (packages: Record<string, string>) => {
      fs.rmSync(path.join(venv, SP), { recursive: true, force: true });
      fs.mkdirSync(path.join(venv, SP), { recursive: true });
      for (const [name, version] of Object.entries(packages)) {
        const dir = path.join(venv, SP, `${name}-${version}.dist-info`);
        fs.mkdirSync(dir);
        fs.writeFileSync(path.join(dir, 'METADATA'), `Name: ${name}\nVersion: ${version}\n`);
      }
    };
    try {
      set({});
      run(venv, set);
    } finally {
      fs.rmSync(venv, { recursive: true, force: true, maxRetries: 3 });
    }
  };
}

test('compares packages, ignoring how names are spelled', () => {
  assert.deepEqual(compare({ 'Foo.Bar': '1', numpy: '2.2', old: '1' }, { 'foo-bar': '1', numpy: '1.26', new: '3' }),
    { added: ['new==3'], removed: ['old==1'], changed: [{ name: 'numpy', from: '2.2', to: '1.26' }] });
});

test('records steps and plans going back to any of them', inTemp((venv, set) => {
  set({ numpy: '2.2' });
  assert.ok(record(venv, 'outside', undefined, 1000));
  assert.deepEqual(listHistory(venv), []);
  assert.ok(!record(venv, 'install', 'x', 2000), 'no change, no entry');
  set({ numpy: '1.26', pandas: '2.0' });
  record(venv, 'install', 'pandas', 3000);
  set({ numpy: '1.26', pandas: '2.0', six: '1.0' });
  record(venv, 'install', 'six', 3000);
  const [six, pandas] = listHistory(venv);
  assert.deepEqual([six.name, pandas.name, six.id], ['six', 'pandas', 3001]);
  assert.deepEqual(planUndo(venv, six.id), { added: [], removed: ['six==1.0'], changed: [] });
  assert.deepEqual(planUndo(venv, pandas.id), { added: [], removed: ['pandas==2.0', 'six==1.0'], changed: [{ name: 'numpy', from: '1.26', to: '2.2' }] });
  assert.equal(planUndo(venv, 1000), undefined);
  assert.equal(planUndo(venv, 42), undefined);
}));

test('joins bursts from one terminal command, not separate ones', inTemp((venv, set) => {
  record(venv, 'outside', undefined, 0);
  set({ a: '1' });
  record(venv, 'outside', undefined, 100_000);
  set({ a: '1', b: '1' });
  record(venv, 'outside', undefined, 110_000);
  assert.deepEqual(listHistory(venv).map((e) => e.added), [['a==1', 'b==1']]);
  set({ a: '1', b: '1', c: '1' });
  record(venv, 'outside', undefined, 200_000);
  assert.equal(listHistory(venv).length, 2);
  set({ a: '1', b: '1' });
  record(venv, 'outside', undefined, 205_000);
  assert.equal(listHistory(venv).length, 1, 'a change that cancels itself leaves nothing');
}));

test('keeps a limited history', inTemp((venv, set) => {
  for (let i = 1; i <= 60; i++) {
    set({ a: String(i) });
    record(venv, 'update', 'a', i * 1000);
  }
  assert.equal(readSnapshots(venv).length, 50);
}));

test('ignores damaged or hostile history files', inTemp((venv) => {
  const good = { time: 1, action: 'install', packages: { six: '1' } };
  for (const bad of ['', '{', 'null', '{"a":1}', JSON.stringify([null, 1, { ...good, time: 'x' }, { ...good, action: 'rm' },
    { ...good, packages: { '--index-url=http://x': '1' } }, { ...good, packages: { six: '1 --pre' } }, { ...good, packages: { six: 1 } }])]) {
    fs.writeFileSync(historyFile(venv), bad);
    assert.deepEqual(readSnapshots(venv), []);
  }
  fs.writeFileSync(historyFile(venv), JSON.stringify([{ ...good, name: '<b>' }]));
  assert.equal(readSnapshots(venv)[0].name, undefined);
}));

test('installs before it removes', () => {
  const plan = { added: ['a==1'], removed: ['b==2'], changed: [{ name: 'c', from: '3', to: '2' }] };
  assert.deepEqual(undoCommands('/v', plan, 'uv').map((c) => c.args.filter((a) => !a.includes('python'))),
    [['pip', 'install', '--no-deps', 'a==1', 'c==2'], ['pip', 'uninstall', 'b']]);
  assert.ok(undoCommands('/v', plan)[1].args.includes('-y'));
  assert.deepEqual(undoCommands('/v', { added: [], removed: [], changed: [] }), []);
});
