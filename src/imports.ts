// Finds imports and environment variables in Python source, without running it.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { normalize } from './core';

// Standard library modules of Python 3.11 through 3.15.
const STDLIB = new Set(`
  abc aifc annotationlib antigravity argparse array ast asynchat asyncio asyncore atexit audioop
  base64 bdb binascii bisect builtins bz2 cProfile calendar cgi cgitb chunk cmath cmd code codecs
  codeop collections colorsys compileall compression concurrent configparser contextlib contextvars
  copy copyreg crypt csv ctypes curses dataclasses datetime dbm decimal difflib dis distutils doctest
  email encodings ensurepip enum errno faulthandler fcntl filecmp fileinput fnmatch fractions ftplib
  functools gc genericpath getopt getpass gettext glob graphlib grp gzip hashlib heapq hmac html http
  idlelib imaplib imghdr imp importlib inspect io ipaddress itertools json keyword lib2to3 linecache
  locale logging lzma mailbox mailcap marshal math mimetypes mmap modulefinder msilib msvcrt
  multiprocessing netrc nis nntplib nt ntpath nturl2path numbers opcode operator optparse os
  ossaudiodev pathlib pdb pickle pickletools pipes pkgutil platform plistlib poplib posix posixpath
  pprint profile profiling pstats pty pwd py_compile pyclbr pydoc pydoc_data pyexpat queue quopri
  random re readline reprlib resource rlcompleter runpy sched secrets select selectors shelve shlex
  shutil signal site smtpd smtplib sndhdr socket socketserver spwd sqlite3 sre_compile sre_constants
  sre_parse ssl stat statistics string stringprep struct subprocess sunau symtable sys sysconfig
  syslog tabnanny tarfile telnetlib tempfile termios textwrap this threading time timeit tkinter
  token tokenize tomllib trace traceback tracemalloc tty turtle turtledemo types typing unicodedata
  unittest urllib uu uuid venv warnings wave weakref webbrowser winreg winsound wsgiref xdrlib xml
  xmlrpc zipapp zipfile zipimport zlib zoneinfo
`.trim().split(/\s+/));

// Import name -> PyPI name. Only packages checked by hand belong here: a wrong guess
// could point people at a malicious look-alike.
const PACKAGES: Record<string, string> = {
  aiohttp: 'aiohttp', anthropic: 'anthropic', bs4: 'beautifulsoup4', boto3: 'boto3', celery: 'celery', click: 'click',
  Crypto: 'pycryptodome', cryptography: 'cryptography', cv2: 'opencv-python', dateutil: 'python-dateutil',
  discord: 'discord.py', django: 'Django', docx: 'python-docx', dotenv: 'python-dotenv', fastapi: 'fastapi',
  fitz: 'PyMuPDF', flask: 'Flask', flask_cors: 'flask-cors', flask_sqlalchemy: 'Flask-SQLAlchemy', git: 'GitPython',
  httpx: 'httpx', jinja2: 'Jinja2', jose: 'python-jose', jwt: 'PyJWT', kivy: 'Kivy', lxml: 'lxml', magic: 'python-magic',
  matplotlib: 'matplotlib', MySQLdb: 'mysqlclient', numpy: 'numpy', openai: 'openai', openpyxl: 'openpyxl',
  pandas: 'pandas', PIL: 'pillow', playwright: 'playwright', plotly: 'plotly', pptx: 'python-pptx', psutil: 'psutil',
  psycopg2: 'psycopg2-binary', pydantic: 'pydantic', pydantic_settings: 'pydantic-settings', pygame: 'pygame',
  pymongo: 'pymongo', pymysql: 'PyMySQL', pytest: 'pytest', redis: 'redis', requests: 'requests',
  rest_framework: 'djangorestframework', rich: 'rich', scipy: 'scipy', seaborn: 'seaborn', selenium: 'selenium',
  serial: 'pyserial', skimage: 'scikit-image', sklearn: 'scikit-learn', sqlalchemy: 'SQLAlchemy', starlette: 'starlette',
  streamlit: 'streamlit', telebot: 'pyTelegramBotAPI', telegram: 'python-telegram-bot', tensorflow: 'tensorflow',
  torch: 'torch', torchvision: 'torchvision', tqdm: 'tqdm', transformers: 'transformers', typer: 'typer',
  usb: 'pyusb', uvicorn: 'uvicorn', websockets: 'websockets', yaml: 'PyYAML', zmq: 'pyzmq',
};

// Set by the system or the shell, so not something a project documents.
const SYSTEM_ENV = new Set(['APPDATA', 'CI', 'HOME', 'LANG', 'LOCALAPPDATA', 'PATH', 'PWD', 'PYTHONPATH', 'SHELL',
  'TEMP', 'TERM', 'TMP', 'TMPDIR', 'USER', 'USERNAME', 'USERPROFILE', 'VIRTUAL_ENV']);

export interface SourceInfo {
  imports: { name: string; line: number }[];
  env: string[];
  /** Every imported name, also ones that may fail on purpose. */
  all: string[];
  /** Web app defined at the top level of the file. */
  app?: { kind: 'fastapi' | 'flask'; target: string; factory?: boolean };
  /** Has an `if __name__ == "__main__"` block. */
  main: boolean;
}

const blank = (text: string) => text.replace(/[^\n]/g, ' ');

/**
 * Blanks out comments and strings, keeping line numbers. One pass over the text, because
 * a regular expression can take minutes on a malformed file and would freeze the editor.
 */
function strip(text: string): { code: string; withStrings: string } {
  const code: string[] = [];
  const withStrings: string[] = [];
  let from = 0;
  const cut = (start: number, end: number, keep: boolean) => {
    const plain = text.slice(from, start);
    const token = text.slice(start, end);
    code.push(plain, blank(token));
    withStrings.push(plain, keep ? token : blank(token));
    from = end;
  };
  for (let i = 0; i < text.length; ) {
    const char = text[i];
    if (char !== '#' && char !== '"' && char !== "'") {
      i++;
      continue;
    }
    const start = i;
    const long = char !== '#' && text.startsWith(char.repeat(3), i);
    if (char === '#') {
      while (i < text.length && text[i] !== '\n') i++;
    } else {
      const quote = long ? char.repeat(3) : char;
      i += quote.length;
      while (i < text.length && !text.startsWith(quote, i) && (long || text[i] !== '\n')) i += text[i] === '\\' ? 2 : 1;
      if (text.startsWith(quote, i)) i += quote.length;
    }
    i = Math.min(i, text.length);
    cut(start, i, char !== '#' && !long);
  }
  cut(text.length, text.length, false);
  return { code: code.join(''), withStrings: withStrings.join('') };
}

/** Top-level names a file imports, and the environment variables it reads. */
export function parsePython(source: string): SourceInfo {
  const { code, withStrings } = strip(source.replace(/\r\n?/g, '\n'));

  const imports: SourceInfo['imports'] = [];
  const all = new Set<string>();
  let app: SourceInfo['app'];
  let factory: string | undefined;
  const optional: number[] = []; // indents of enclosing blocks whose imports may fail on purpose
  code.split('\n').forEach((line, i) => {
    if (line.length > 1000 || !line.trim()) return; // generated code, not something to analyze
    const indent = line.length - line.trimStart().length;
    while (optional.length && indent <= optional[optional.length - 1]) optional.pop();
    if (/^\s*(try|except\b[^:]*\b(ImportError|ModuleNotFoundError)\b[^:]*|if\s+(\w+\.)?TYPE_CHECKING)\s*:/.test(line)) {
      optional.push(indent);
      return;
    }
    const created = /^(\w+)\s*(?::[^=]+)?=\s*(?:\w+\.)?(FastAPI|Flask)\s*\(/.exec(line);
    if (created && !app) app = { kind: created[2] === 'Flask' ? 'flask' : 'fastapi', target: created[1] };
    // A factory can only be called for the user if every argument is optional.
    const made = /^def\s+(create_app|make_app)\s*\(([^)]*)\)/.exec(line);
    if (made?.[2].split(',').every((arg) => !arg.trim() || arg.includes('=') || arg.trim().startsWith('*'))) factory ??= made[1];
    const from = /^\s*from\s+(\w[\w.]*)\s+import\b/.exec(line);
    const plain = /^\s*import\s+([^;]+)/.exec(line);
    const names = from ? [from[1].split('.')[0]] : plain ? plain[1].split(',').map((part) => part.trim().split(/[.\s]/)[0]) : [];
    for (const name of names) {
      if (!/^[^\W\d]\w*$/.test(name)) continue;
      all.add(name);
      if (!optional.length) imports.push({ name, line: i + 1 });
    }
  });

  const env = new Set<string>();
  const reads = /\b(?:getenv\(\s*|environ\.get\(\s*|environ\[\s*)(["'])([A-Za-z_]\w*)\1(\s*\]\s*=(?!=))?/g;
  for (const match of withStrings.matchAll(reads)) if (!match[3] && !SYSTEM_ENV.has(match[2])) env.add(match[2]);
  const web = all.has('fastapi') ? 'fastapi' : all.has('flask') ? 'flask' : undefined;
  if (!app && factory && web) app = { kind: web, target: factory, factory: true };
  return { imports, env: [...env], all: [...all], app, main: /^if\s+__name__\s*==\s*["']__main__["']/m.test(withStrings) };
}

export interface MissingImport {
  name: string;
  /** Known PyPI name; undefined means we do not guess. */
  package?: string;
  file: string;
  line: number;
}

const SKIP = new Set(['node_modules', 'site-packages', '__pycache__', 'build', 'dist', 'venv', 'env']);
const MAX_FILES = 2000;
const MAX_SIZE = 1024 * 1024;
const cache = new Map<string, { stamp: string; info: SourceInfo }>();

export interface Scan {
  files: { file: string; info: SourceInfo }[];
  /** Every module or folder name in the project; imports of these are local. */
  local: Set<string>;
  /** Notebooks, templates and settings, which can use packages without importing them. */
  other: string[];
  /** The project is too large to have been read completely. */
  partial: boolean;
}

const OTHER = /\.(ipynb|html|cfg|ini|ya?ml|toml|sh)$|^(Procfile|Dockerfile|Makefile)/;

export async function scanProject(folder: string): Promise<Scan> {
  const scan: Scan = { files: [], local: new Set(), other: [], partial: false };
  const folders = [folder];
  while (folders.length && scan.files.length < MAX_FILES) {
    const dir = folders.pop()!;
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
    if (dir !== folder && entries.some((e) => e.name === 'pyvenv.cfg')) continue;
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
        scan.local.add(entry.name);
        folders.push(file);
      } else if (entry.isFile() && /\.pyi?$/.test(entry.name)) {
        scan.local.add(entry.name.replace(/\.pyi?$/, ''));
        const stat = await fs.promises.stat(file).catch(() => undefined);
        if (!stat || stat.size > MAX_SIZE || scan.files.length >= MAX_FILES) continue;
        const stamp = `${stat.mtimeMs}:${stat.size}`;
        let hit = cache.get(file);
        if (hit?.stamp !== stamp) {
          hit = { stamp, info: parsePython(await fs.promises.readFile(file, 'utf8').catch(() => '')) };
          cache.set(file, hit);
        }
        scan.files.push({ file: path.relative(folder, file), info: hit.info });
      } else if (entry.isFile() && OTHER.test(entry.name) && scan.other.length < MAX_FILES) {
        scan.other.push(path.relative(folder, file));
      }
    }
  }
  scan.partial = scan.files.length >= MAX_FILES || scan.other.length >= MAX_FILES;
  return scan;
}

/** Module names that can be imported from a venv. */
export function installedModules(sitePackages: string[]): Set<string> {
  const names = new Set<string>();
  for (const dir of sitePackages) {
    for (const entry of fs.readdirSync(dir)) {
      const dist = /^(.+?)-[^-]+\.(dist|egg)-info$/.exec(entry);
      // Distribution names cover editable installs, which have no folder of their own here.
      names.add(dist ? normalize(dist[1]) : normalize(entry.split('.')[0]));
    }
  }
  return names;
}

export function missingImports(scan: Scan, installed: Set<string>): MissingImport[] {
  const missing = new Map<string, MissingImport>();
  for (const { file, info } of scan.files) {
    for (const { name, line } of info.imports) {
      if (missing.has(name) || name.startsWith('_') || STDLIB.has(name) || scan.local.has(name)) continue;
      const known = Object.hasOwn(PACKAGES, name) ? PACKAGES[name] : undefined;
      if (installed.has(normalize(name)) || (known && installed.has(normalize(known)))) continue;
      missing.set(name, { name, package: known, file, line });
    }
  }
  return [...missing.values()];
}

export function usedEnv(scan: Scan): string[] {
  return [...new Set(scan.files.flatMap((f) => f.info.env))].sort();
}

export const knownPackages = (): Record<string, string> => PACKAGES;
