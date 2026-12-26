import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { findApps } from '../src/apps';
import { isSafeName } from '../src/core';
import { scanProject } from '../src/imports';
import { templateFiles, TEMPLATES, writeFiles } from '../src/templates';

const source = path.join(__dirname, '..', '..', 'templates');

test('every template can be started and never replaces a file', async () => {
  assert.equal(new Set(TEMPLATES.map((template) => template.id)).size, TEMPLATES.length);
  for (const template of TEMPLATES) {
    assert.ok(isSafeName(template.id), 'the history only keeps safe names');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'venvy-'));
    try {
      const files = templateFiles(source, template);
      const names = [...files.keys(), ...(template.generated?.files ?? [])];
      assert.ok(names.includes(template.main), template.id);
      assert.ok(names.includes('.gitignore') && !names.some((name) => /(^|\/)_(?!_)/.test(name)), template.id);
      writeFiles(root, files);
      if (!template.generated) {
        const [app] = findApps(await scanProject(root));
        const kind = ['graphql', 'websocket'].includes(template.id) ? 'fastapi' : ['fastapi', 'flask', 'streamlit'].includes(template.id) ? template.id : 'script';
        assert.equal(app?.kind, kind, template.id);
      }
      fs.writeFileSync(path.join(root, '.gitignore'), 'mine');
      assert.throws(() => writeFiles(root, files), /EEXIST/);
      assert.equal(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), 'mine');
    } finally {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  }
});
