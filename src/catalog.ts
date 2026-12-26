// Downloads the public package lists and caches them on disk for a day.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { BrewPackage, Installed, normalize } from './core';

const DAY = 24 * 60 * 60 * 1000;

interface Request {
  accept?: string;
  body?: unknown;
}

/** Gives up after 30 seconds without data, so slow connections can still finish. */
export async function getJson(url: string, { accept = 'application/json', body }: Request = {}): Promise<any> {
  const abort = new AbortController();
  const stalled = () => abort.abort(new Error(`${url} stopped responding`));
  let timer = setTimeout(stalled, 30_000);
  try {
    const res = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: { Accept: accept, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: abort.signal,
    });
    if (!res.ok || !res.body) throw new Error(`${url} returned HTTP ${res.status}`);
    const chunks: Uint8Array[] = [];
    const reader = res.body.getReader();
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      clearTimeout(timer);
      timer = setTimeout(stalled, 30_000);
      chunks.push(part.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    clearTimeout(timer);
  }
}

/** Asks osv.dev which of these exact versions have published vulnerabilities. */
export async function findVulnerable(packages: Installed[]): Promise<Set<string>> {
  const vulnerable = new Set<string>();
  for (let i = 0; i < packages.length; i += 500) {
    const batch = packages.slice(i, i + 500);
    const queries = batch.map((p) => ({ package: { name: normalize(p.name), ecosystem: 'PyPI' }, version: p.version }));
    const { results } = await getJson('https://api.osv.dev/v1/querybatch', { body: { queries } });
    batch.forEach((p, n) => results[n]?.vulns?.length && vulnerable.add(p.name));
  }
  return vulnerable;
}

async function cached(dir: string, name: string, load: () => Promise<string>): Promise<string> {
  const file = path.join(dir, name);
  const age = await fs.stat(file).then((s) => Date.now() - s.mtimeMs, () => Infinity);
  if (age < DAY) return fs.readFile(file, 'utf8');
  try {
    const text = await load();
    await fs.mkdir(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, text);
    await fs.rename(tmp, file);
    return text;
  } catch (error) {
    if (age !== Infinity) return fs.readFile(file, 'utf8'); // offline: an old list beats none
    throw error;
  }
}

async function loadPypi(): Promise<string> {
  const data = await getJson('https://pypi.org/simple/', { accept: 'application/vnd.pypi.simple.v1+json' });
  return `\n${data.projects.map((p: { name: string }) => normalize(p.name)).join('\n')}\n`;
}

async function loadRanks(): Promise<string> {
  const data = await getJson('https://hugovk.dev/top-pypi-packages/top-pypi-packages.min.json');
  return data.rows.map((r: { project: string }) => normalize(r.project)).join('\n');
}

async function loadFormulae(): Promise<string> {
  const data = await getJson('https://formulae.brew.sh/api/formula.json');
  const list: BrewPackage[] = data
    .filter((f: any) => !f.disabled)
    .map((f: any) => ({ source: 'formula', name: f.name, desc: f.desc ?? '', version: f.versions?.stable ?? '' }));
  return JSON.stringify(list);
}

async function loadCasks(): Promise<string> {
  const data = await getJson('https://formulae.brew.sh/api/cask.json');
  const list: BrewPackage[] = data
    .filter((c: any) => !c.disabled)
    .map((c: any) => ({ source: 'cask', name: c.token, desc: c.desc ?? '', version: c.version ?? '' }));
  return JSON.stringify(list);
}

/** True when osv.dev lists this exact version as malware ("MAL-" records). */
export async function isMalicious(name: string, version: string): Promise<boolean> {
  const { vulns } = await getJson('https://api.osv.dev/v1/query', {
    body: { package: { name: normalize(name), ecosystem: 'PyPI' }, version },
  });
  return (vulns ?? []).some((v: any) => !v.withdrawn && [v.id, ...(v.aliases ?? [])].some((id) => String(id).startsWith('MAL-')));
}

/** Lists arrive independently, so search works before the big PyPI index is in. */
export class Catalog {
  pypi = '';
  ranks = new Map<string, number>();
  brew: BrewPackage[] = [];
  readonly loading = new Set<string>();
  readonly failed = new Set<string>();
  private fullPypi = false;
  private loadedAt = 0;

  constructor(
    private readonly dir: string,
    private readonly onChange: () => void,
    private readonly log: (message: string) => void,
  ) {}

  load(withBrew: boolean): void {
    if (this.loading.size > 0) return;
    if (Date.now() - this.loadedAt < DAY && this.failed.size === 0) return;
    this.loadedAt = Date.now();
    this.failed.clear();
    const brew: Partial<Record<BrewPackage['source'], BrewPackage[]>> = {};
    const setBrew = (source: BrewPackage['source'], text: string) => {
      brew[source] = JSON.parse(text);
      this.brew = [...(brew.formula ?? []), ...(brew.cask ?? [])];
    };

    // Small and useful lists first; one at a time so none starves on a slow connection.
    const parts: [string, string, () => Promise<string>, (text: string) => void][] = [
      ['PyPI top', 'ranks.txt', loadRanks, (text) => {
        this.ranks = new Map(text.split('\n').filter(Boolean).map((name, i) => [name, i + 1]));
        if (!this.fullPypi) this.pypi = `\n${text}\n`;
      }],
    ];
    if (withBrew) {
      parts.push(['Homebrew', 'formulae.json', loadFormulae, (text) => setBrew('formula', text)]);
      if (process.platform === 'darwin') {
        parts.push(['Homebrew Cask', 'casks.json', loadCasks, (text) => setBrew('cask', text)]);
      }
    }
    parts.push(['PyPI', 'pypi.txt', loadPypi, (text) => {
      this.pypi = text;
      this.fullPypi = true;
    }]);
    for (const [label] of parts) this.loading.add(label);
    void (async () => {
      for (const [label, file, load, apply] of parts) {
        try {
          const text = await cached(this.dir, file, load);
          try {
            apply(text);
          } catch (error) {
            await fs.rm(path.join(this.dir, file), { force: true }); // damaged cache: download again on retry
            throw error;
          }
        } catch (error) {
          this.failed.add(label);
          this.log(`${label}: ${error}`);
        }
        this.loading.delete(label);
        this.onChange();
      }
    })();
  }
}
