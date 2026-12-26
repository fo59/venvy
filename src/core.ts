// Pure logic: nothing in this file touches VS Code or the network.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export type Source = 'pypi' | 'formula' | 'cask';

export interface BrewPackage {
  source: 'formula' | 'cask';
  name: string;
  desc: string;
  version: string;
}

export interface Match {
  source: Source;
  name: string;
  /** Position in the most-downloaded list (PyPI only). */
  rank?: number;
  brew?: BrewPackage;
}

export interface Command {
  file: string;
  args: string[];
}

/** PEP 503 name normalization. */
export function normalize(name: string): string {
  return name.trim().toLowerCase().replace(/[-_.]+/g, '-');
}

/** Rejects anything that could be read as a flag, path or URL by an installer. */
export function isSafeName(name: string): boolean {
  return /^[a-z0-9][a-z0-9._+@-]*$/i.test(name);
}

// 0 exact, 1 prefix, 2 starts a word, 3 anywhere
function tier(name: string, query: string, at: number): number {
  if (name === query) return 0;
  if (at === 0) return 1;
  return name[at - 1] === '-' ? 2 : 3;
}

// Homebrew is a small curated list, so it ranks alongside well-known PyPI packages.
const BREW_RANK = 3000;

/**
 * `pypi` is every normalized name joined by newlines, with a leading and trailing
 * newline. One flat string keeps hundreds of thousands of names cheap to hold and scan.
 */
export function search(
  rawQuery: string,
  pypi: string,
  ranks: Map<string, number>,
  brew: BrewPackage[],
  limit = 40,
): Match[] {
  const query = normalize(rawQuery);
  if (query.length < 2 || !isSafeName(query)) return [];
  const found: { match: Match; tier: number; rank: number }[] = [];

  for (let at = pypi.indexOf(query); at !== -1; ) {
    const start = pypi.lastIndexOf('\n', at) + 1;
    const end = pypi.indexOf('\n', at);
    const name = pypi.slice(start, end);
    const rank = ranks.get(name);
    found.push({
      match: { source: 'pypi', name, rank },
      tier: tier(name, query, at - start),
      rank: rank ?? Number.MAX_SAFE_INTEGER,
    });
    at = pypi.indexOf(query, end);
  }

  for (const pkg of brew) {
    const name = normalize(pkg.name);
    const at = name.indexOf(query);
    if (at === -1) continue;
    found.push({
      match: { source: pkg.source, name: pkg.name, brew: pkg },
      tier: tier(name, query, at),
      rank: BREW_RANK,
    });
  }

  found.sort(
    (a, b) => a.tier - b.tier || a.rank - b.rank || a.match.name.length - b.match.name.length,
  );
  return found.slice(0, limit).map((f) => f.match);
}

export function venvPython(venv: string, platform = process.platform): string {
  return platform === 'win32'
    ? path.join(venv, 'Scripts', 'python.exe')
    : path.join(venv, 'bin', 'python');
}

/** Finds an existing .venv or venv folder. */
export function findVenv(folder: string): string | undefined {
  return ['.venv', 'venv']
    .map((name) => path.join(folder, name))
    .find((dir) => fs.existsSync(path.join(dir, 'pyvenv.cfg')) && fs.existsSync(venvPython(dir)));
}

/** PATH, then the usual install locations (GUI apps can have a short PATH). */
export function searchDirs(): string[] {
  const home = os.homedir();
  const win = process.platform === 'win32';
  return [
    ...(process.env.PATH ?? '').split(path.delimiter),
    path.join(home, '.local', 'bin'),
    path.join(home, '.cargo', 'bin'),
    ...(win ? [] : ['/opt/homebrew/bin', '/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin']),
  ].filter((dir) => path.isAbsolute(dir));
}

export function findExecutable(names: string[]): string | undefined {
  const win = process.platform === 'win32';
  const dirs = searchDirs();
  for (const name of names) {
    for (const dir of dirs) {
      const file = path.join(dir, win ? `${name}.exe` : name);
      try {
        fs.accessSync(file, fs.constants.X_OK);
        if (fs.statSync(file).isFile()) return file;
      } catch {
        // not here
      }
    }
  }
  return undefined;
}

// Python runs with -I, so files in the project such as pip.py or random.py cannot take the place of real modules.
export function createVenvCommand(venv: string, uv?: string, python?: string): Command | undefined {
  // --seed adds pip, so plain `pip install` also works inside the venv.
  if (uv) return { file: uv, args: ['venv', '--seed', venv] };
  if (python) return { file: python, args: ['-I', '-m', 'venv', venv] };
  return undefined;
}

export function pipCommand(venv: string, args: string[], uv?: string): Command {
  const python = venvPython(venv);
  return uv
    ? { file: uv, args: ['pip', 'install', '--python', python, ...args] }
    : { file: python, args: ['-I', '-m', 'pip', 'install', ...args] };
}

/** Release numbers as PyPI writes them (PEP 440), and nothing else. */
export function isSafeVersion(version: string): boolean {
  return /^[0-9][A-Za-z0-9.!+_-]*$/.test(version);
}

/** Folder uses uv's lockfile, so changes must go through `uv add` to be kept. */
export function isUvProject(folder: string, venv: string, uv?: string): boolean {
  return Boolean(uv) && path.basename(venv) === '.venv'
    && ['uv.lock', 'pyproject.toml'].every((name) => fs.existsSync(path.join(folder, name)));
}

/** Names Homebrew has installed, read from its own folders. */
export function installedBrew(brew: string): Set<string> {
  const prefix = path.dirname(path.dirname(brew));
  const names = (dir: string, source: Source) => {
    try {
      return fs.readdirSync(path.join(prefix, dir)).map((name) => `${source}:${name}`);
    } catch {
      return [];
    }
  };
  return new Set([...names('Cellar', 'formula'), ...names('Caskroom', 'cask')]);
}

/** Newest first, without versions whose files were all withdrawn. */
export function releaseVersions(releases: Record<string, { upload_time_iso_8601: string; yanked: boolean }[]>): string[] {
  return Object.entries(releases)
    .filter(([version, files]) => isSafeVersion(version) && files.some((f) => !f.yanked))
    .sort((a, b) => b[1][0].upload_time_iso_8601.localeCompare(a[1][0].upload_time_iso_8601))
    .map(([version]) => version);
}

/** First upload is less than 30 days old, as is typical of look-alike packages. */
export function isNewPackage(releases: Record<string, { upload_time_iso_8601: string }[]>, now = Date.now()): boolean {
  const times = Object.values(releases).flat().map((f) => Date.parse(f.upload_time_iso_8601));
  return times.length > 0 && now - times.reduce((a, b) => Math.min(a, b)) < 30 * 24 * 60 * 60 * 1000;
}

export function pipUninstallCommand(venv: string, name: string, uv?: string): Command {
  const python = venvPython(venv);
  return uv
    ? { file: uv, args: ['pip', 'uninstall', '--python', python, name] }
    : { file: python, args: ['-I', '-m', 'pip', 'uninstall', '-y', name] };
}

/** Read-only pip queries: `list` and `freeze`. */
export function pipQuery(venv: string, args: string[], uv?: string): Command {
  const python = venvPython(venv);
  return uv
    ? { file: uv, args: ['pip', args[0], '--python', python, ...args.slice(1)] }
    : { file: python, args: ['-I', '-m', 'pip', '--disable-pip-version-check', ...args] };
}

export interface Installed {
  name: string;
  version: string;
  latest?: string;
  vulnerable?: boolean;
}

export function parseInstalled(json: string): Installed[] {
  return JSON.parse(json).map((p: any) => ({ name: p.name, version: p.version, latest: p.latest_version }));
}

/** Drops pip itself, which `uv venv --seed` installs and nobody wants pinned. */
export function cleanFreeze(text: string): string {
  const lines = text.split(/\r?\n/).filter((line) => line && !/^pip(==| @)/.test(line));
  return lines.length ? `${lines.join('\n')}\n` : '';
}

/** Python version recorded in pyvenv.cfg. */
export function venvVersion(venv: string): string | undefined {
  const cfg = fs.readFileSync(path.join(venv, 'pyvenv.cfg'), 'utf8');
  return /^version(?:_info)?\s*=\s*(\d+(?:\.\d+)*)/m.exec(cfg)?.[1];
}

export function brewCommand(brew: string, pkg: BrewPackage, action: 'install' | 'upgrade' | 'uninstall' = 'install'): Command {
  return { file: brew, args: [action, pkg.source === 'cask' ? '--cask' : '--formula', pkg.name] };
}

export function display(command: Command): string {
  const quote = (s: string) => (/\s/.test(s) ? `"${s}"` : s);
  return [path.basename(command.file), ...command.args.map(quote)].join(' ');
}
