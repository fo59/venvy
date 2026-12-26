// Recognizes common failures in program output. Anything unknown is passed on as it is:
// a wrong explanation costs more time than none.
import * as path from 'node:path';

export type ProblemKind =
  | 'missingModule' | 'removedModule' | 'localModule' | 'importName' | 'circularImport' | 'port' | 'envMissing' | 'syntax'
  | 'fileMissing' | 'noTable' | 'refused' | 'noVersion' | 'pythonVersion' | 'conflict' | 'build' | 'offline' | 'diskFull' | 'other';

export interface Problem {
  kind: ProblemKind;
  /** Module, package, variable, file or host the problem is about. */
  name?: string;
  port?: number;
  /** Original message, unchanged. */
  message: string;
  /** Last line of the user's own code that was involved. */
  file?: string;
  line?: number;
}

export interface Context {
  root: string;
  /** Module names that exist in the project. */
  local: Set<string>;
  /** Port the program was asked to use. */
  port?: number;
}

// Modules that were part of Python and no longer are.
const REMOVED = new Set(['asynchat', 'asyncore', 'distutils', 'imp', 'smtpd', 'aifc', 'audioop', 'cgi', 'cgitb', 'chunk', 'crypt',
  'imghdr', 'mailcap', 'msilib', 'nis', 'nntplib', 'ossaudiodev', 'pipes', 'sndhdr', 'spwd', 'sunau', 'telnetlib', 'uu', 'xdrlib']);

const SERVICES: Record<number, string> = { 3306: 'MySQL', 5432: 'PostgreSQL', 6379: 'Redis', 27017: 'MongoDB', 5672: 'RabbitMQ', 9200: 'Elasticsearch' };
export const serviceName = (port?: number) => (port ? SERVICES[port] : undefined);

const MAX = 64 * 1024;

export function cleanOutput(text: string): string {
  return text
    .slice(-MAX)
    .replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.slice(line.lastIndexOf('\r') + 1).slice(0, 1000))
    .join('\n');
}

interface Trace {
  type: string;
  message: string;
  frames: { file: string; line: number; name: string }[];
}

/** The last complete traceback, which is the one that ended the program. */
function lastTrace(text: string): Trace | undefined {
  let frames: Trace['frames'] = [];
  let trace: Trace | undefined;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/^[\s|+│]*[|│] ?/, ''); // exception groups and boxed tracebacks
    if (/Traceback \(most recent call last\)/.test(line)) {
      frames = [];
      continue;
    }
    const frame = /^\s*File "([^"]+)", line (\d+)(?:, in (.+))?/.exec(line) ?? /^(\S.*\.py):(\d+) in (\S+)/.exec(line);
    if (frame) {
      frames.push({ file: frame[1], line: Number(frame[2]), name: frame[3] ?? '' });
      continue;
    }
    const error = /^([A-Za-z_][\w.]*)(?:: (.*))?$/.exec(line);
    if (!error || !frames.length) continue;
    const type = error[1].split('.').at(-1)!;
    // Custom exceptions can have any name, but code and log lines are not exceptions.
    if (!/(Error|Exception|Exit|Interrupt|Warning|Group|DoesNotExist|NotFound|Configured)$/.test(type)) continue;
    trace = { type, message: error[2]?.trim() ?? '', frames };
    frames = [];
  }
  return trace;
}

function ownFrame(trace: Trace, root: string): { file: string; line: number } | undefined {
  for (const frame of [...trace.frames].reverse()) {
    if (frame.file.startsWith('<')) continue;
    const file = path.relative(root, path.resolve(root, frame.file));
    if (file.startsWith('..') || path.isAbsolute(file) || /(^|[\\/])(site-packages|\.?venv)[\\/]/.test(file)) continue;
    return { file, line: frame.line };
  }
  return undefined;
}

const lastLine = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean).at(-1) ?? '';
const lineWith = (text: string, pattern: RegExp) => text.split('\n').reverse().find((l) => pattern.test(l))?.trim() ?? '';

const BUSY = /address already in use|port is already in use|port \d+ is (?:already )?in use|port \d+ is not available|only one usage of each socket address|WinError 10048/i;

export function diagnoseRun(output: string, context: Context): Problem | undefined {
  const text = cleanOutput(output);
  if (BUSY.test(text)) {
    const message = lineWith(text, BUSY);
    return { kind: 'port', port: Number(/port (\d+)/i.exec(message)?.[1]) || context.port, message };
  }
  const runner = /^.*python[\w.]*(?:\.exe)?: No module named (['"]?)([\w.]+)\1/im.exec(text);
  if (runner) return { kind: 'missingModule', name: runner[2].split('.')[0], message: `No module named ${runner[2]}` };

  const trace = lastTrace(text);
  if (!trace) return undefined;
  const { type } = trace;
  if (type === 'KeyboardInterrupt' || type.endsWith('Warning')) return undefined;
  const problem = (kind: ProblemKind, name?: string, port?: number): Problem => ({
    kind, name, port, message: trace.message ? `${type}: ${trace.message}` : type, ...ownFrame(trace, context.root),
  });

  if (type === 'ModuleNotFoundError') {
    const name = /No module named '([\w.]+)'/.exec(trace.message)?.[1].split('.')[0];
    if (!name) return problem('other');
    return problem(context.local.has(name) ? 'localModule' : REMOVED.has(name) ? 'removedModule' : 'missingModule', name);
  }
  if (/partially initialized module/.test(trace.message)) return problem('circularImport');
  if (type === 'ImportError') {
    const from = /cannot import name '[^']+' from '([\w.]+)'/.exec(trace.message)?.[1].split('.')[0];
    return from && !context.local.has(from) ? problem('importName', from) : problem('other');
  }
  if (type === 'KeyError') {
    const last = trace.frames.at(-1)!;
    const name = /^'([A-Za-z_]\w*)'$/.exec(trace.message)?.[1];
    if (name && last.name === '__getitem__' && /(^<frozen os>$|[\\/]os\.py$)/.test(last.file)) return problem('envMissing', name);
  }
  if (['SyntaxError', 'IndentationError', 'TabError'].includes(type)) return problem('syntax');
  if (type === 'FileNotFoundError') {
    const name = /: '([^']+)'$/.exec(trace.message)?.[1];
    if (name) return problem('fileMissing', name);
  }
  if (/no such table|relation "[^"]+" does not exist|table '[^']+' doesn't exist/i.test(trace.message)) return problem('noTable');
  if (/connection refused|actively refused/i.test(trace.message)) {
    const port = Number(/\bport[ =](\d+)/i.exec(trace.message)?.[1] ?? /:(\d{2,5})\b/.exec(trace.message)?.[1]) || undefined;
    return problem('refused', undefined, port);
  }
  return problem('other');
}

/** For programs that ended with an error but left no traceback. */
export function unexplained(output: string): Problem {
  return { kind: 'other', message: lastLine(cleanOutput(output)) };
}

export function diagnoseInstall(output: string): Problem | undefined {
  const text = cleanOutput(output);
  const found = (kind: ProblemKind, pattern: RegExp, name?: string): Problem => ({ kind, name, message: lineWith(text, pattern) });
  const spec = (value?: string) => /^[A-Za-z0-9][\w.-]*/.exec(value ?? '')?.[0];

  const disk = /no space left on device|not enough space on the disk/i;
  if (disk.test(text)) return found('diskFull', disk);
  const offline = /failed to establish a new connection|temporary failure in name resolution|name or service not known|getaddrinfo failed|nodename nor servname|dns error|failed to resolve|proxy-connection-failed|tcp connect error|client error \(connect\)|read timed out/i;
  if (offline.test(text)) return found('offline', offline);
  const python = /requires a different python|(?:current|requested) python version .*does not satisfy/i;
  const build = /failed building wheel for ([\w.-]+)|failed to build [`'"]?([\w.-]+)|metadata-generation-failed|microsoft visual c\+\+ \d+/i;
  const conflict = /conflicting dependencies|resolutionimpossible|are incompatible/i;
  if (conflict.test(text)) {
    const cause = /The conflict is caused by:\n((?: {4}.+\n?)+)/.exec(text)?.[1].split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
    const uv = /cause: (Because [\s\S]+?)(?:\n\s*And|, we can conclude)/.exec(text)?.[1];
    return { kind: 'conflict', message: (cause ?? uv ?? lineWith(text, conflict)).slice(0, 600) };
  }
  if (build.test(text)) {
    const match = /failed building wheel for ([\w.-]+)/i.exec(text) ?? /failed to build [`'"]?([\w.-]+)/i.exec(text);
    const reason = lineWith(text, /command .+ failed|microsoft visual c\+\+|xcrun: error|fatal error/i);
    return { kind: 'build', name: match?.[1], message: reason || lineWith(text, build) };
  }
  // pip also prints versions it skipped because of Python; that only matters if nothing was left.
  const none = /could not find a version that satisfies the requirement (\S+)|no matching distribution found for (\S+)/i.exec(text);
  const wanted = none?.[1] ?? none?.[2];
  const skipped = lineWith(text, /ignored the following versions that require a different python/i);
  const version = /==([\w.]+)/.exec(wanted ?? '')?.[1];
  if (wanted && skipped && (version ? skipped.includes(` ${version} Requires-Python`) : /from versions: none/.test(text))) {
    return { kind: 'pythonVersion', name: spec(wanted), message: skipped.slice(0, 300) };
  }
  if (!none && python.test(text)) return found('pythonVersion', python);
  if (none) return { kind: 'noVersion', name: none[1] ?? none[2], message: none[0].slice(0, 300) };
  const uv = /because (?:there is no version of )?([\w.-]+(?:==[\w.]+)?)(?: was not found| has no | and |,| you)/i.exec(text);
  if (/no solution found/i.test(text)) return { kind: 'noVersion', name: uv?.[1], message: /cause: (.+)/.exec(text)?.[1].slice(0, 300) ?? lastLine(text) };
  const error = lineWith(text, /^\s*error:/i);
  return error ? { kind: 'other', message: error } : undefined;
}
