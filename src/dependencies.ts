// Compares what a project declares, what it imports and what is installed.
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { isUvProject, normalize, pipQuery, venvPython } from './core';
import { Scan, scanProject } from './imports';
import { sitePackages } from './venv';

const exec = promisify(execFile);

export interface Distribution {
  name: string;
  modules: string[];
  /** Normalized names from Requires-Dist, optional ones included. */
  requires: string[];
  /** Has commands or plugins, so it is useful without being imported. */
  entryPoints: boolean;
}

export type DependencyIssue =
  | { id: 'conflict'; name: string; needs: string; has?: string }
  | { id: 'undeclared'; name: string; file: string; line: number }
  | { id: 'unused'; name: string; file: string };

function readDistributions(venv: string): Distribution[] {
  const found: Distribution[] = [];
  for (const dir of sitePackages(venv)) {
    for (const entry of fs.readdirSync(dir)) {
      if (!entry.endsWith('.dist-info')) continue;
      const read = (name: string) => {
        try {
          return fs.readFileSync(path.join(dir, entry, name), 'utf8');
        } catch {
          return '';
        }
      };
      const head = read('METADATA').split(/\r?\n\r?\n/)[0];
      const name = /^Name:\s*(\S+)/m.exec(head)?.[1];
      if (!name) continue;
      const modules = new Set<string>();
      for (const line of read('RECORD').split(/\r?\n/)) {
        const top = /^"?([^/,"]+)(\/)?/.exec(line);
        if (!top || top[1] === '..' || top[1].endsWith('-info') || top[1] === '__pycache__') continue;
        if (top[2] || /\.(py|so|pyd)$/.test(top[1])) modules.add(top[1].split('.')[0]);
      }
      const requires = [...head.matchAll(/^Requires-Dist:\s*([A-Za-z0-9][\w.-]*)/gm)].map((m) => normalize(m[1]));
      found.push({ name, modules: [...modules], requires, entryPoints: /^\s*\[/m.test(read('entry_points.txt')) });
    }
  }
  return found;
}

export interface Declared {
  /** File that lists the packages the program needs to run. */
  file: string;
  runtime: string[];
  /** Everything else that is written down: extras, groups. */
  other: string[];
}

const requirementName = (line: string) => /^\s*([A-Za-z0-9][\w.-]*)/.exec(line)?.[1];

/** Names in requirements.txt and the files it includes. Undefined if one of them cannot be followed. */
export function readRequirements(root: string, file?: string): string[] | undefined {
  return requirementLines(root, file)?.map(requirementName).filter((name) => name !== undefined);
}

/** The lines that name a package, from the same files. */
export function requirementLines(root: string, file = 'requirements.txt', seen = new Set<string>()): string[] | undefined {
  const full = path.resolve(root, file);
  const relative = path.relative(root, full);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return undefined;
  if (seen.has(full)) return [];
  seen.add(full);
  let text: string;
  try {
    text = fs.readFileSync(full, 'utf8');
  } catch {
    return undefined;
  }
  const lines: string[] = [];
  for (const line of text.replace(/\\\r?\n/g, ' ').split(/\r?\n/)) {
    const include = /^\s*(?:-r|--requirement)[\s=]+(\S+)/.exec(line);
    if (include) {
      const more = requirementLines(root, path.join(path.dirname(relative), include[1]), seen);
      if (!more) return undefined;
      lines.push(...more);
      continue;
    }
    const egg = /[#&]egg=([\w.-]+)/.exec(line)?.[1];
    // Installed from an address, so its version on PyPI says nothing.
    if (egg) lines.push(`${egg} @ url`);
    else if (!/^\s*(-|#|\.|\/|[a-z+]+:\/\/)/i.test(line) && requirementName(line)) lines.push(line);
  }
  return lines;
}

/** Python that prints pyproject.toml as JSON; pip brings a parser for versions before 3.11. */
const TOML_SCRIPT = `import json, sys
try:
    import tomllib
except ImportError:
    from pip._vendor import tomli as tomllib
with open(sys.argv[1], "rb") as f:
    print(json.dumps(tomllib.load(f), default=str))`;

export function parsePyproject(json: string): Declared | undefined {
  const data = JSON.parse(json);
  const names = (list: unknown) => (Array.isArray(list) ? list.filter((s) => typeof s === 'string').map(requirementName) : []);
  const clean = (list: (string | undefined)[]) => list.filter((n) => n !== undefined);
  const poetry = data.tool?.poetry;
  if (data.project?.dynamic?.includes?.('dependencies')) return undefined;
  if (!Array.isArray(data.project?.dependencies) && !poetry?.dependencies) return undefined;
  return {
    file: 'pyproject.toml',
    runtime: clean([...names(data.project?.dependencies), ...Object.keys(poetry?.dependencies ?? {}).filter((n) => n !== 'python')]),
    other: clean([
      ...Object.values(data.project?.['optional-dependencies'] ?? {}).flatMap(names),
      ...Object.values(data['dependency-groups'] ?? {}).flatMap(names),
      ...Object.values(poetry?.group ?? {}).flatMap((g: any) => Object.keys(g?.dependencies ?? {})),
      ...Object.keys(poetry?.['dev-dependencies'] ?? {}),
      ...names(data.tool?.uv?.['dev-dependencies']),
    ]),
  };
}

/** Output of `pip check` or `uv pip check`. */
export function parseCheck(text: string): DependencyIssue[] {
  const issues: DependencyIssue[] = [];
  for (const line of text.split(/\r?\n/)) {
    const uv = /^The package `([^`]+)` requires `([^`]+)`, but (?:`([^`]+)` is installed|it's not installed)/.exec(line);
    const missing = /^(\S+) \S+ requires (\S+), which is not installed\.$/.exec(line);
    const wrong = /^(\S+) \S+ has requirement (.+), but you have \S+ (\S+?)\.?$/.exec(line);
    const match = uv ?? missing ?? wrong;
    if (match) issues.push({ id: 'conflict', name: match[1], needs: match[2].split(';')[0].trim(), has: match[3] });
  }
  return issues;
}

/** The project's code and settings, to find packages that are used by name only, for example as plugins. */
function projectText(root: string, scan: Scan): string {
  const read = (file: string) => {
    try {
      const full = path.join(root, file);
      return fs.statSync(full).size > 1024 * 1024 ? '' : fs.readFileSync(full, 'utf8');
    } catch {
      return '';
    }
  };
  return [...scan.files.map((f) => f.file), ...scan.other.filter((f) => !/pyproject\.toml$/.test(f))].map(read).join('\n');
}

// Database drivers and servers that are chosen by an address or a command.
const INDIRECT = new Set(['psycopg2', 'psycopg2-binary', 'psycopg', 'mysqlclient', 'pymysql', 'oracledb', 'aiosqlite', 'asyncpg', 'setuptools', 'wheel', 'pip', 'tzdata']);

export function compareDeclared(declared: Declared, scan: Scan, installed: Distribution[], text: string): DependencyIssue[] {
  const issues: DependencyIssue[] = [];
  const written = new Set([...declared.runtime, ...declared.other].map(normalize));
  const reported = new Set<string>();
  for (const { file, info } of scan.files) {
    for (const { name, line } of info.imports) {
      if (scan.local.has(name)) continue;
      const providers = installed.filter((d) => d.modules.includes(name));
      // Several packages can share a module name, like the google ones; then the owner is unclear.
      if (providers.length !== 1 || written.has(normalize(providers[0].name)) || reported.has(providers[0].name)) continue;
      reported.add(providers[0].name);
      issues.push({ id: 'undeclared', name: providers[0].name, file, line });
    }
  }
  if (scan.partial) return issues;
  const words = new Set(text.match(/\w+/g));
  const imported = new Set(scan.files.flatMap((f) => f.info.all));
  const needed = new Set(installed.flatMap((d) => d.requires));
  for (const name of new Set(declared.runtime)) {
    const dist = installed.find((d) => normalize(d.name) === normalize(name));
    // Plugins, commands and database drivers are used without an import.
    if (!dist || !dist.modules.length || dist.entryPoints || needed.has(normalize(name)) || INDIRECT.has(normalize(name)) || /^types-|-stubs$/.test(name)) continue;
    if (dist.modules.some((m) => imported.has(m) || words.has(m))) continue;
    issues.push({ id: 'unused', name: dist.name, file: declared.file });
  }
  return issues;
}

/** What the project says it needs. Undefined when nothing is declared, or it cannot be read completely. */
function readDeclared(root: string, uvProject: boolean, pyprojectJson?: string): Declared | undefined {
  const pyproject = pyprojectJson ? parsePyproject(pyprojectJson) : undefined;
  if (uvProject || !fs.existsSync(path.join(root, 'requirements.txt'))) return pyproject;
  const runtime = readRequirements(root);
  if (!runtime) return undefined;
  const more = fs.readdirSync(root).filter((f) => /^(requirements[-_.].*|dev-requirements|constraints)\.txt$/.test(f) && f !== 'requirements.txt');
  return {
    file: 'requirements.txt',
    runtime,
    other: [...more.flatMap((f) => readRequirements(root, f) ?? []), ...(pyproject?.runtime ?? []), ...(pyproject?.other ?? [])],
  };
}

export async function checkDependencies(root: string, venv: string, uv?: string): Promise<DependencyIssue[]> {
  const pyproject = path.join(root, 'pyproject.toml');
  const check = pipQuery(venv, ['check'], uv);
  const options = { cwd: root, timeout: 60_000, maxBuffer: 8 * 1024 * 1024 };
  const [conflicts, toml, scan] = await Promise.all([
    exec(check.file, check.args, options).then((r) => r.stdout, (error) => {
      if (error.code !== 1) throw error; // 1 means that there are conflicts
      return `${error.stdout}\n${error.stderr}`;
    }),
    // A half-finished edit, or an old Python without pip: then there is nothing to compare with.
    fs.existsSync(pyproject) ? exec(venvPython(venv), ['-I', '-c', TOML_SCRIPT, pyproject], options).then((r) => r.stdout, () => undefined) : undefined,
    scanProject(root),
  ]);
  const declared = readDeclared(root, isUvProject(root, venv, uv), toml);
  return [
    ...parseCheck(conflicts),
    ...(declared ? compareDeclared(declared, scan, readDistributions(venv), projectText(root, scan)) : []),
  ];
}
