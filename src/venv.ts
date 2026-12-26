// Python versions, damaged venvs and requirements.txt edits.
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { Command, findExecutable, isSafeName, isSafeVersion, normalize, searchDirs, venvPython } from './core';

const exec = promisify(execFile);

export interface PythonChoice {
  version: string;
  /** Undefined when uv would have to download it. */
  path?: string;
}

const newestFirst = (a: PythonChoice, b: PythonChoice) =>
  b.version.localeCompare(a.version, 'en', { numeric: true });

export function parseUvPythons(json: string): PythonChoice[] {
  const byMinor = new Map<string, PythonChoice>();
  for (const p of JSON.parse(json)) {
    if (p.implementation !== 'cpython' || p.variant !== 'default' || !/^\d+\.\d+\.\d+$/.test(p.version)) continue;
    const minor = p.version.split('.').slice(0, 2).join('.');
    const known = byMinor.get(minor);
    // One row per minor version; an installed one wins over a newer download.
    if (!known || (!known.path && p.path)) byMinor.set(minor, { version: p.version, path: p.path ?? undefined });
  }
  return [...byMinor.values()].sort(newestFirst);
}

export function parsePyLauncher(text: string): PythonChoice[] {
  return [...text.matchAll(/^\s*-V:(\d+\.\d+)\S*\s+(?:\*\s+)?(\S.*?)\s*$/gm)]
    .map((m) => ({ version: m[1], path: m[2] }))
    .sort(newestFirst);
}

export async function listPythons(uv?: string): Promise<PythonChoice[]> {
  if (uv) {
    const { stdout } = await exec(uv, ['python', 'list', '--output-format', 'json'], { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
    return parseUvPythons(stdout);
  }
  if (process.platform === 'win32') {
    const py = findExecutable(['py']);
    return py ? parsePyLauncher((await exec(py, ['--list-paths'], { timeout: 30_000 })).stdout) : [];
  }
  const found = new Map<string, PythonChoice>();
  for (const dir of searchDirs()) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const version = /^python(3\.\d+)$/.exec(name)?.[1];
      const file = path.join(dir, name);
      if (version && !found.has(version) && fs.existsSync(file)) found.set(version, { version, path: file });
    }
  }
  return [...found.values()].sort(newestFirst);
}

export function venvWithCommand(venv: string, choice: PythonChoice, uv?: string): Command | undefined {
  if (uv) return { file: uv, args: ['venv', '--seed', '--python', choice.path ?? choice.version, venv] };
  return choice.path ? { file: choice.path, args: ['-I', '-m', 'venv', venv] } : undefined;
}

export interface VenvProblem {
  venv: string;
  reason: 'broken' | 'moved';
}

const real = (file: string) => {
  try {
    return fs.realpathSync(file);
  } catch {
    return undefined;
  }
};

/** A venv whose Python is gone, or that still points at the folder it was created in. */
export function venvProblem(folder: string, platform = process.platform): VenvProblem | undefined {
  for (const name of ['.venv', 'venv']) {
    const venv = path.join(folder, name);
    if (!fs.existsSync(path.join(venv, 'pyvenv.cfg'))) continue;
    const python = venvPython(venv, platform);
    if (!fs.existsSync(python)) return { venv, reason: 'broken' };
    const script = path.join(path.dirname(python), 'activate');
    const text = fs.existsSync(script) ? fs.readFileSync(script, 'utf8') : '';
    const recorded = /^\s*(?:export\s+)?VIRTUAL_ENV=(["']?)((?:\/|[A-Za-z]:\\)[^"'\n\r$]*)\1\s*$/m.exec(text)?.[2];
    return recorded && real(recorded) !== real(venv) ? { venv, reason: 'moved' } : undefined;
  }
  return undefined;
}

export function sitePackages(venv: string): string[] {
  const libs = [path.join(venv, 'Lib', 'site-packages')];
  for (const lib of ['lib', 'lib64']) {
    try {
      for (const name of fs.readdirSync(path.join(venv, lib))) libs.push(path.join(venv, lib, name, 'site-packages'));
    } catch {
      // not on this platform
    }
  }
  const seen = new Set<string>();
  return libs.filter((dir) => {
    const target = real(dir);
    if (!target || seen.has(target)) return false;
    seen.add(target);
    return true;
  });
}

/** Exact versions read from the files of a venv whose Python no longer runs. */
export function recordedPackages(venv: string): string[] {
  const specs = new Set<string>();
  for (const dir of sitePackages(venv)) {
    for (const entry of fs.readdirSync(dir)) {
      if (!entry.endsWith('.dist-info') || fs.existsSync(path.join(dir, entry, 'direct_url.json'))) continue;
      const file = path.join(dir, entry, 'METADATA');
      const head = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n\r?\n/)[0] : '';
      const name = /^Name:\s*(\S+)/m.exec(head)?.[1] ?? '';
      const version = /^Version:\s*(\S+)/m.exec(head)?.[1] ?? '';
      if (name !== 'pip' && isSafeName(name) && isSafeVersion(version)) specs.add(`${name}==${version}`);
    }
  }
  return [...specs].sort();
}

/**
 * Adds a package, or moves its `==` pin. Comments and order stay as they are, and any
 * other kind of constraint is left alone. Undefined means the file must be edited by hand.
 */
export function addRequirement(text: string, name: string, version: string): string | undefined {
  if (/--hash[=\s]/.test(text)) return undefined;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const match = /^(\s*([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*)(.*)$/.exec(lines[i]);
    if (!match || normalize(match[2]) !== normalize(name)) continue;
    const pin = /^==\s*[^\s,;#*]+(?=\s*(?:[;#].*)?$)/;
    if (pin.test(match[3])) lines[i] = match[1] + match[3].replace(pin, `==${version}`);
    return lines.join(eol);
  }
  const gap = text && !/\n$/.test(text) ? eol : '';
  return `${text}${gap}${name}==${version}${eol}`;
}
