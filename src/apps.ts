// Works out how a project is started.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Command, venvPython } from './core';
import { Scan } from './imports';

export type AppKind = 'django' | 'fastapi' | 'flask' | 'streamlit' | 'script';

export interface App {
  kind: AppKind;
  /** Relative to the project folder. */
  file: string;
  /** Variable or factory function that holds the app. */
  target?: string;
  factory?: boolean;
}

export const LABELS: Record<AppKind, string> = {
  django: 'Django', fastapi: 'FastAPI', flask: 'Flask', streamlit: 'Streamlit', script: 'Python',
};
const PORTS: Partial<Record<AppKind, number>> = { django: 8000, fastapi: 8000, flask: 5000, streamlit: 8501 };

export const defaultPort = (app: App): number | undefined => PORTS[app.kind];
export const appId = (app: App) => `${app.kind}:${app.file}`;

const isTest = (file: string) => file.split(/[\\/]/).some((part) => /^(tests?|conftest\.py|test_.*|.*_test\.py)$/.test(part));
const depth = (file: string) => file.split(/[\\/]/).length;
const ORDER: AppKind[] = ['django', 'fastapi', 'flask', 'streamlit', 'script'];
const USUAL = ['main.py', 'app.py', 'server.py', 'run.py'];

export function findApps(scan: Scan): App[] {
  const apps: App[] = [];
  for (const { file, info } of scan.files) {
    if (isTest(file) || !file.endsWith('.py')) continue;
    const imports = (name: string) => info.imports.some((i) => i.name === name);
    if (path.basename(file) === 'manage.py' && info.all.includes('django')) apps.push({ kind: 'django', file });
    else if (info.app) apps.push({ ...info.app, file });
    else if (imports('streamlit') && depth(file) <= 2 && path.dirname(file) !== 'pages') apps.push({ kind: 'streamlit', file });
    else if (depth(file) === 1 && (info.main || USUAL.includes(file))) apps.push({ kind: 'script', file });
  }
  const usual = (app: App) => (USUAL.indexOf(path.basename(app.file)) + USUAL.length + 1) % (USUAL.length + 1);
  return apps
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || depth(a.file) - depth(b.file) || usual(a) - usual(b) || a.file.localeCompare(b.file))
    .slice(0, 20);
}

/** Import path of a file, and the folder it is relative to: the first one that is not a package. */
export function modulePath(root: string, file: string): { dir: string; module: string } {
  const parts = file.replace(/\.py$/, '').split(/[\\/]/);
  let start = parts.length - 1;
  while (start > 0 && fs.existsSync(path.join(root, ...parts.slice(0, start), '__init__.py'))) start--;
  const names = parts.slice(start);
  if (names.length > 1 && names.at(-1) === '__init__') names.pop();
  return { dir: parts.slice(0, start).join('/'), module: names.join('.') };
}

export function runCommand(root: string, venv: string, app: App, port?: number): Command {
  const python = venvPython(venv);
  const at = String(port ?? defaultPort(app));
  switch (app.kind) {
    case 'django':
      return { file: python, args: [app.file, 'runserver', at] };
    case 'fastapi': {
      const { dir, module } = modulePath(root, app.file);
      return {
        file: python,
        args: ['-m', 'uvicorn', `${module}:${app.target}`, ...(app.factory ? ['--factory'] : []), ...(dir ? ['--app-dir', dir] : []), '--reload', '--port', at],
      };
    }
    case 'flask':
      // The in-browser debugger can run code, and it hides errors from the terminal.
      return { file: python, args: ['-m', 'flask', '--app', `${app.file}:${app.target}${app.factory ? '()' : ''}`, 'run', '--debug', '--no-debugger', '--port', at] };
    case 'streamlit':
      return { file: python, args: ['-m', 'streamlit', 'run', app.file, '--server.port', at, '--server.headless', 'true'] };
    default:
      return { file: python, args: [app.file] };
  }
}

/** Address a server prints when it is ready. Without a known port, the line has to say that it serves there. */
export function findUrl(text: string, port?: number): string | undefined {
  const address = /\bhttps?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})\b/;
  const match = text.split('\n')
    .filter((line) => port || /running|listening|serving|started|available|ready|local url/i.test(line))
    .map((line) => address.exec(line))
    .find((found) => found && (!port || Number(found[2]) === port));
  if (!match) return undefined;
  const host = match[1] === '0.0.0.0' || match[1] === '[::]' ? 'localhost' : match[1];
  return `${match[0].startsWith('https') ? 'https' : 'http'}://${host}:${match[2]}/`;
}
