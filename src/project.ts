// Project checks. Only key names ever leave this file, never .env values.
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { findExecutable } from './core';

export type Issue =
  | { id: 'envMissing'; file: string; keys: string[] }
  | { id: 'notIgnored' | 'tracked'; file: string }
  | { id: 'envUndocumented'; file: string; keys: string[] };

/** Names of the keys in a .env file. Skips lines inside multi-line quoted values. */
export function envKeys(text: string): string[] {
  const keys = new Set<string>();
  let quote = '';
  for (const line of text.split(/\r?\n/)) {
    if (quote) {
      if (line.includes(quote)) quote = '';
      continue;
    }
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    keys.add(match[1]);
    const first = match[2][0];
    if ((first === '"' || first === "'" || first === '`') && !match[2].slice(1).includes(first)) quote = first;
  }
  return [...keys];
}

const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined);

const findExample = (folder: string) =>
  ['.env.example', '.env.sample', '.env.template'].find((name) => fs.existsSync(path.join(folder, name)));

export function missingEnv(folder: string): { file: string; keys: string[] } | undefined {
  const name = findExample(folder);
  if (!name) return undefined;
  const example = read(path.join(folder, name)) ?? '';
  const targets = ['.env', '.env.local'].filter((name) => fs.existsSync(path.join(folder, name)));
  const present = new Set(targets.flatMap((name) => envKeys(read(path.join(folder, name)) ?? '')));
  const keys = envKeys(example).filter((key) => !present.has(key));
  return keys.length ? { file: targets[0] ?? '.env', keys } : undefined;
}

function append(file: string, lines: string[], mode?: number): void {
  const current = read(file) ?? '';
  const gap = current && !current.endsWith('\n') ? '\n' : '';
  fs.appendFileSync(file, `${gap}${lines.join('\n')}\n`, { mode });
}

/** Adds missing keys with empty values; existing lines are left alone. */
export function addMissingEnv(folder: string): string | undefined {
  const missing = missingEnv(folder);
  if (!missing) return undefined;
  const file = path.join(folder, missing.file);
  append(file, missing.keys.map((key) => `${key}=`), 0o600);
  return file;
}

/** Variables the code reads that the example file does not mention. */
export function undocumentedEnv(folder: string, used: string[]): { file: string; keys: string[] } | undefined {
  const file = findExample(folder);
  if (!file) return undefined;
  const documented = new Set(envKeys(read(path.join(folder, file)) ?? ''));
  const keys = used.filter((key) => !documented.has(key));
  return keys.length ? { file, keys } : undefined;
}

export function documentEnv(folder: string, used: string[]): string | undefined {
  const missing = undocumentedEnv(folder, used);
  if (!missing) return undefined;
  const file = path.join(folder, missing.file);
  append(file, missing.keys.map((key) => `${key}=`));
  return file;
}

function git(folder: string, args: string[]): Promise<number> {
  // A full path, because Windows would also look for git.exe in the project. A repository can name
  // a program for Git to run as its file monitor; reading the index must not start it.
  const file = findExecutable(['git']);
  if (!file) return Promise.resolve(-1);
  return new Promise((resolve) => {
    execFile(file, ['-c', 'core.fsmonitor=false', ...args], { cwd: folder, timeout: 10_000 }, (error) => {
      resolve(!error ? 0 : typeof error.code === 'number' ? error.code : -1);
    });
  });
}

async function gitIssue(folder: string, file: string): Promise<Issue | undefined> {
  if (!fs.existsSync(path.join(folder, file))) return undefined;
  if ((await git(folder, ['ls-files', '--error-unmatch', '--', file])) === 0) return { id: 'tracked', file };
  // 1 means "not ignored"; anything else (such as 128) means there is no usable repository.
  return (await git(folder, ['check-ignore', '-q', '--', file])) === 1 ? { id: 'notIgnored', file } : undefined;
}

export async function ignoreEnv(folder: string): Promise<void> {
  const issues = await Promise.all(['.env', '.env.local'].map((file) => gitIssue(folder, file)));
  const files = issues.filter((i) => i?.id === 'notIgnored').map((i) => i!.file);
  if (files.length) append(path.join(folder, '.gitignore'), files);
}

export async function checkProject(folder: string, usedEnv: string[] = []): Promise<Issue[]> {
  const missing = missingEnv(folder);
  const leaks = await Promise.all(['.env', '.env.local'].map((file) => gitIssue(folder, file)));
  const undocumented = undocumentedEnv(folder, usedEnv);
  return [
    ...(missing ? [{ id: 'envMissing' as const, ...missing }] : []),
    ...(undocumented ? [{ id: 'envUndocumented' as const, ...undocumented }] : []),
    ...leaks.filter((i) => i !== undefined),
  ];
}
