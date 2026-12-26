// Looks for reported malware before anything is installed.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getJson, isMalicious } from './catalog';
import { isSafeName, isSafeVersion, normalize } from './core';

export interface Spec {
  name: string;
  /** Undefined when the installer picks the newest one. */
  version?: string;
}

/** Undefined for lines that leave the choice of version to the installer's resolver, and for URLs and paths. */
export function parseSpec(line: string): Spec | undefined {
  const match = /^\s*([A-Za-z0-9][\w.-]*)\s*(?:\[[^\]]*\])?\s*([^;#\s][^;#]*?)?\s*(?:[;#].*)?$/.exec(line.replace(/\s--hash[=\s].*$/, ''));
  if (!match || !isSafeName(match[1])) return undefined;
  if (!match[2]) return { name: match[1] };
  const version = /^={2,3}\s*(\S+)$/.exec(match[2])?.[1];
  return version && isSafeVersion(version) ? { name: match[1], version } : undefined;
}

/** Every package in uv.lock, dependencies included. */
export function lockedSpecs(text: string): Spec[] {
  return [...text.matchAll(/^\[\[package\]\]\r?\nname = "([^"\n]+)"\r?\nversion = "([^"\n]+)"/gm)]
    .map((m) => ({ name: m[1], version: m[2] }))
    .filter((s) => isSafeName(s.name) && isSafeVersion(s.version));
}

export function readLock(root: string): Spec[] {
  return lockedSpecs(fs.readFileSync(path.join(root, 'uv.lock'), 'utf8'));
}

/** Newest release on PyPI. Undefined if PyPI does not have the package, as with private ones. */
export async function latestVersion(name: string): Promise<string | undefined> {
  try {
    return (await getJson(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`)).info.version;
  } catch (error) {
    if (error instanceof Error && error.message.endsWith('returned HTTP 404')) return undefined;
    throw error;
  }
}

/** Names and versions that are reported as malware. Rejects if any of them could not be checked. */
export async function findMalware(specs: Spec[], latest = latestVersion, malicious = isMalicious): Promise<string[]> {
  const queue = [...new Map(specs.map((s) => [`${normalize(s.name)}==${s.version ?? ''}`, s])).values()];
  const found: string[] = [];
  const work = async () => {
    for (let spec = queue.shift(); spec; spec = queue.shift()) {
      const version = spec.version ?? (await latest(spec.name));
      if (version && (await malicious(spec.name, version))) found.push(`${spec.name} ${version}`);
    }
  };
  await Promise.all(Array.from({ length: 8 }, work));
  return found.sort();
}
