// Starts and stops programs, and finds out who is using a port.
import { ChildProcess, execFile, spawn } from 'node:child_process';
import * as net from 'node:net';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { Command } from './core';

const exec = promisify(execFile);
const windows = process.platform === 'win32';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Last resort if the extension host goes away without a chance to stop things properly.
const alive = new Set<Running>();
process.on('exit', () => alive.forEach((program) => program.kill()));

/** The editor's own variables would change how some programs start. */
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(VSCODE|ELECTRON)_/.test(key)));

export class Running {
  readonly done: Promise<number | undefined>;
  stopped = false;
  private readonly child: ChildProcess;
  private exited = false;

  constructor(command: Command, options: { cwd: string; env?: NodeJS.ProcessEnv }, onOutput: (text: string) => void) {
    this.child = spawn(command.file, command.args, {
      cwd: options.cwd,
      env: { ...cleanEnv(), PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', ...options.env },
      detached: !windows, // its own process group, so reloaders and workers stop with it
      windowsHide: true,
    });
    for (const stream of [this.child.stdout, this.child.stderr]) {
      stream?.setEncoding('utf8');
      stream?.on('data', onOutput);
    }
    alive.add(this);
    this.child.stdin?.on('error', () => {}); // the program may close its input at any time
    this.done = new Promise((resolve) => {
      const finish = (code: number | undefined) => {
        this.exited = true;
        alive.delete(this);
        resolve(code);
      };
      this.child.on('error', (error) => {
        onOutput(`${error.message}\n`);
        finish(undefined);
      });
      this.child.on('close', (code) => finish(code ?? undefined));
      // A grandchild can keep the output open after the program itself is gone.
      this.child.on('exit', (code) => setTimeout(() => finish(code ?? undefined), 1000));
    });
  }

  write(text: string): void {
    this.child.stdin?.write(text);
  }

  endInput(): void {
    this.child.stdin?.end();
  }

  private signal(name: NodeJS.Signals): void {
    const { pid } = this.child;
    if (!pid) return;
    try {
      if (windows) execFile('taskkill', ['/pid', String(pid), '/T', '/F'], () => {});
      else process.kill(-pid, name);
    } catch {
      // already gone
    }
  }

  kill(): void {
    this.signal('SIGKILL');
  }

  async stop(): Promise<void> {
    if (this.exited) return; // the process number may belong to something else by now
    this.stopped = true;
    this.signal('SIGTERM');
    await Promise.race([this.done, sleep(3000)]);
    this.signal('SIGKILL'); // also ends children that outlived the program
    await Promise.race([this.done, sleep(1000)]);
  }
}

function answers(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const end = (result: boolean) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(500, () => end(false));
    socket.on('connect', () => end(true)).on('error', () => end(false));
  });
}

export async function isPortBusy(port: number): Promise<boolean> {
  // Connecting finds servers that listen on every address, which binding can miss on macOS.
  if ((await Promise.all([answers(port, '127.0.0.1'), answers(port, '::1')])).includes(true)) return true;
  return new Promise((resolve) => {
    const server = net.createServer();
    server.on('error', (error: NodeJS.ErrnoException) => resolve(error.code === 'EADDRINUSE'));
    server.listen({ port, host: '127.0.0.1' }, () => server.close(() => resolve(false)));
  });
}

export async function freePort(after: number): Promise<number | undefined> {
  for (let port = after + 1; port <= Math.min(after + 30, 65535); port++) if (!(await isPortBusy(port))) return port;
  return undefined;
}

export interface PortOwner {
  pid: number;
  name: string;
}

const output = (file: string, args: string[]) => exec(file, args, { timeout: 5000 }).then((r) => r.stdout, () => '');

export const parseLsof = (text: string): PortOwner | undefined => {
  const pid = /^p(\d+)$/m.exec(text)?.[1];
  return pid ? { pid: Number(pid), name: /^c(.+)$/m.exec(text)?.[1] ?? '' } : undefined;
};
export const parseSs = (text: string): PortOwner | undefined => {
  const match = /users:\(\("([^"]+)",pid=(\d+)/.exec(text);
  return match ? { pid: Number(match[2]), name: match[1] } : undefined;
};
export const parseNetstat = (text: string, port: number): number | undefined => {
  for (const line of text.split(/\r?\n/)) {
    const cells = line.trim().split(/\s+/);
    // The state column is translated on non-English Windows; a listener has remote port 0.
    if (cells[0] === 'TCP' && cells[1]?.endsWith(`:${port}`) && cells[2]?.endsWith(':0')) return Number(cells[4]);
  }
  return undefined;
};

/** Script or module a Python process runs. Only that: other arguments may hold secrets. */
export function scriptName(commandLine: string): string | undefined {
  const module = /\s-m\s+([\w.]+)/.exec(commandLine)?.[1];
  const file = /(?:^|[\s/\\])([\w.-]+\.py)(?:\s|$)/.exec(commandLine)?.[1];
  return module ?? file;
}

export async function portOwner(port: number): Promise<PortOwner | undefined> {
  if (windows) {
    const pid = parseNetstat(await output('netstat', ['-ano', '-p', 'TCP']), port);
    if (!pid) return undefined;
    const name = /^"([^"]+)"/.exec(await output('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']))?.[1];
    return { pid, name: name ?? '' };
  }
  const owner = parseLsof(await output('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc']))
    ?? parseSs(await output('ss', ['-ltnpH', `sport = :${port}`]));
  if (owner && /python/i.test(owner.name)) {
    const script = scriptName(await output('ps', ['-o', 'command=', '-p', String(owner.pid)]));
    if (script) owner.name = `${path.basename(owner.name)} (${script})`;
  }
  return owner;
}

/** Stops the process on a port, unless it changed since the user agreed to it. */
export async function stopOwner(port: number, expected: PortOwner): Promise<boolean> {
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    const now = await portOwner(port);
    if (!now) return !(await isPortBusy(port));
    if (now.pid !== expected.pid || now.name !== expected.name) return false;
    if (windows) await output('taskkill', ['/pid', String(now.pid), '/T', '/F']);
    else process.kill(now.pid, signal);
    for (let i = 0; i < 15; i++) {
      if (!(await isPortBusy(port))) return true;
      await sleep(200);
    }
  }
  return false;
}
