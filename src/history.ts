// Package history of a venv, kept inside the venv so it disappears together with it.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Command, isSafeName, isSafeVersion, normalize, pipCommand, venvPython } from './core';
import { recordedPackages } from './venv';

export const ACTIONS = ['install', 'update', 'remove', 'requirements', 'undo', 'rebuild', 'outside'] as const;
export type Action = (typeof ACTIONS)[number];

/** Name -> version. */
export type Packages = Record<string, string>;

interface Snapshot {
  /** When it was taken, in ms. Also identifies the change that led to it. */
  time: number;
  action: Action;
  name?: string;
  packages: Packages;
}

export interface Changes {
  added: string[];
  removed: string[];
  changed: { name: string; from: string; to: string }[];
}

export interface HistoryEntry extends Changes {
  id: number;
  action: Action;
  name?: string;
}

const MAX_SNAPSHOTS = 50;
// A slow `pip install` in a terminal changes files in bursts; those belong together.
const BURST = 30_000;

export const historyFile = (venv: string) => path.join(venv, '.venvy-history.json');

/** The file sits in the project, so nothing in it is trusted. */
function parse(text: string): Snapshot[] {
  const data = JSON.parse(text);
  if (!Array.isArray(data)) return [];
  const snapshots: Snapshot[] = [];
  for (const s of data) {
    if (!Number.isSafeInteger(s?.time) || !ACTIONS.includes(s.action) || typeof s.packages !== 'object' || !s.packages) continue;
    const packages = Object.entries(s.packages);
    if (!packages.every(([name, version]) => isSafeName(name) && typeof version === 'string' && isSafeVersion(version))) continue;
    snapshots.push({
      time: s.time,
      action: s.action,
      name: typeof s.name === 'string' && isSafeName(s.name) ? s.name : undefined,
      packages: Object.fromEntries(packages) as Packages,
    });
  }
  return snapshots;
}

export function readSnapshots(venv: string): Snapshot[] {
  try {
    return parse(fs.readFileSync(historyFile(venv), 'utf8'));
  } catch {
    return []; // none yet, or damaged: start over
  }
}

export function currentPackages(venv: string): Packages {
  return Object.fromEntries(recordedPackages(venv).map((spec) => spec.split('==') as [string, string]));
}

export function compare(before: Packages, after: Packages): Changes {
  const index = (packages: Packages) => new Map(Object.entries(packages).map(([name, version]) => [normalize(name), { name, version }]));
  const old = index(before);
  const now = index(after);
  const changes: Changes = { added: [], removed: [], changed: [] };
  for (const [key, { name, version }] of now) {
    const previous = old.get(key);
    if (!previous) changes.added.push(`${name}==${version}`);
    else if (previous.version !== version) changes.changed.push({ name, from: previous.version, to: version });
  }
  for (const [key, { name, version }] of old) if (!now.has(key)) changes.removed.push(`${name}==${version}`);
  return changes;
}

const isEmpty = (c: Changes) => !c.added.length && !c.removed.length && !c.changed.length;

/** Adds the current packages to the history if they changed. Returns whether they did. */
export function record(venv: string, action: Action, name?: string, now = Date.now()): boolean {
  const packages = currentPackages(venv);
  const snapshots = readSnapshots(venv);
  const last = snapshots.at(-1);
  if (last && isEmpty(compare(last.packages, packages))) return false;

  const time = Math.max(now, (last?.time ?? 0) + 1);
  const burst = action === 'outside' && last?.action === 'outside' && snapshots.length > 1 && now - last.time < BURST;
  if (burst) snapshots.pop();
  const base = snapshots.at(-1);
  if (!burst || !base || !isEmpty(compare(base.packages, packages))) snapshots.push({ time, action, name, packages });

  const file = historyFile(venv);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(snapshots.slice(-MAX_SNAPSHOTS)));
  fs.renameSync(tmp, file);
  return true;
}

/** Newest first. The oldest snapshot is only a starting point, not a change. */
export function listHistory(venv: string, limit = 20): HistoryEntry[] {
  const snapshots = readSnapshots(venv);
  return snapshots
    .slice(1)
    .map((s, i) => ({ id: s.time, action: s.action, name: s.name, ...compare(snapshots[i].packages, s.packages) }))
    .reverse()
    .slice(0, limit);
}

/** What has to happen to get back to the packages from just before a change. */
export function planUndo(venv: string, id: number): Changes | undefined {
  const snapshots = readSnapshots(venv);
  const index = snapshots.findIndex((s) => s.time === id);
  return index < 1 ? undefined : compare(currentPackages(venv), snapshots[index - 1].packages);
}

/**
 * Installs come first: if an old version is no longer available, nothing has changed yet.
 * Every version is known, so dependencies are not resolved again.
 */
export function undoCommands(venv: string, plan: Changes, uv?: string): Command[] {
  const install = [...plan.added, ...plan.changed.map((c) => `${c.name}==${c.to}`)];
  const remove = plan.removed.map((spec) => spec.split('==')[0]);
  const commands: Command[] = [];
  if (install.length) commands.push(pipCommand(venv, ['--no-deps', ...install], uv));
  if (remove.length) {
    commands.push(uv
      ? { file: uv, args: ['pip', 'uninstall', '--python', venvPython(venv), ...remove] }
      : { file: venvPython(venv), args: ['-I', '-m', 'pip', 'uninstall', '-y', ...remove] });
  }
  return commands;
}
