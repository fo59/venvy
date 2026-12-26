// Starts the project, keeps track of it and explains what went wrong.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { App, appId, defaultPort, findApps, findUrl, LABELS, runCommand } from './apps';
import { Command, display, findVenv, normalize, venvPython } from './core';
import { cleanOutput, diagnoseInstall, diagnoseRun, Problem, unexplained } from './diagnose';
import { explain, Translate } from './explain';
import { knownPackages, Scan, scanProject } from './imports';
import { freePort, isPortBusy, PortOwner, portOwner, stopOwner } from './process';
import { envKeys } from './project';
import { ProgramTerminal } from './terminal';

export interface Host {
  t: Translate;
  memory: vscode.Memento;
  /** Something the panel shows has changed. */
  changed(): void;
  guard(run: () => Promise<void>): Promise<void>;
  find(name: string, sure: boolean): void;
  runTask(name: string, command: Command, root: string): Promise<void>;
}

interface Card {
  id: number;
  title: string;
  body: string;
  message: string;
  root: string;
  file?: string;
  line?: number;
  output: string;
  terminal?: vscode.Terminal;
  actions: { label: string; run: () => Promise<void> }[];
}

interface Session {
  apps: App[];
  local: Set<string>;
  /** There is no Python code yet. */
  empty?: boolean;
  terminal?: vscode.Terminal;
  program?: ProgramTerminal;
  state: 'idle' | 'starting' | 'running' | 'stopping';
  url?: string;
  /** Port the user moved the program to, until the window closes. */
  port?: number;
}

// Servers print one of these before they load the code again; what came earlier is outdated.
const RELOAD = /(?:detected (?:file )?changes?\b|changed, reloading|Reloading\.\.\.|Restarting with |Performing system checks)[^\n]*\n?/gi;

export class Runner {
  private readonly sessions = new Map<string, Session>();
  private readonly cards = new Map<string, Card>();
  private readonly channel = vscode.window.createOutputChannel('Venvy Output');
  private nextId = 1;

  constructor(private readonly host: Host) {}

  private session(root: string): Session {
    let session = this.sessions.get(root);
    if (!session) this.sessions.set(root, (session = { apps: [], local: new Set(), state: 'idle' }));
    return session;
  }

  isRunning(root: string): boolean {
    return this.session(root).state !== 'idle';
  }

  async scan(root: string): Promise<Scan> {
    const scan = await scanProject(root);
    const session = this.session(root);
    session.apps = findApps(scan);
    session.local = scan.local;
    session.empty = !scan.files.length;
    return scan;
  }

  private chosen(root: string): App | undefined {
    const { apps } = this.session(root);
    const wanted = this.host.memory.get<string>(`app:${root}`);
    return apps.find((app) => appId(app) === wanted) ?? apps[0];
  }

  async choose(root: string, id: string): Promise<void> {
    const session = this.session(root);
    if (session.state !== 'idle' || !session.apps.some((app) => appId(app) === id)) return;
    session.port = undefined;
    await this.host.memory.update(`app:${root}`, id);
    this.host.changed();
  }

  /** What the panel shows. */
  view(root: string | undefined) {
    if (!root) return { apps: [], cards: [] };
    const session = this.session(root);
    const app = this.chosen(root);
    const venv = findVenv(root);
    const cards = ['run', 'install'].map((kind) => this.cards.get(`${kind}:${root}`)).filter((c) => c !== undefined);
    return {
      apps: venv ? session.apps.map((a) => ({ id: appId(a), label: `${LABELS[a.kind]} · ${a.file}` })) : [],
      app: app && appId(app),
      command: app && venv ? display(runCommand(root, path.relative(root, venv), app, session.port)) : '',
      empty: session.empty,
      state: session.state,
      url: session.url,
      cards: cards.map(({ id, title, body, message, file, line, actions }) => ({ id, title, body, message, file, line, actions: actions.map((a) => a.label) })),
    };
  }

  private setCard(kind: 'run' | 'install', root: string, card?: Omit<Card, 'id' | 'root'>): void {
    const key = `${kind}:${root}`;
    const old = this.cards.get(key);
    if (!card) {
      if (!this.cards.delete(key)) return;
    } else {
      const same = old && old.title === card.title && old.message === card.message && old.line === card.line;
      this.cards.set(key, { ...card, root, id: same ? old.id : this.nextId++ });
    }
    this.host.changed();
  }

  private card(id: number): [string, Card] | undefined {
    return [...this.cards].find(([, card]) => card.id === id);
  }

  dismiss(id: number): void {
    const found = this.card(id);
    if (found) this.cards.delete(found[0]);
    this.host.changed();
  }

  async act(id: number, index: number): Promise<void> {
    await this.card(id)?.[1].actions[index]?.run();
  }

  showOutput(id: number): void {
    const card = this.card(id)?.[1];
    if (!card) return;
    if (card.terminal && vscode.window.terminals.includes(card.terminal)) return card.terminal.show();
    this.channel.replace(cleanOutput(card.output));
    this.channel.show(true);
  }

  async showSource(id: number): Promise<void> {
    const card = this.card(id)?.[1];
    if (!card?.file) return;
    const line = Math.max(0, (card.line ?? 1) - 1);
    await vscode.window.showTextDocument(vscode.Uri.file(path.join(card.root, card.file)), { selection: new vscode.Range(line, 0, line, 0) });
  }

  private describe(root: string, problem: Problem, running = false): Omit<Card, 'id' | 'root' | 'output'> {
    const { t } = this.host;
    const envFile = path.join(root, '.env');
    const manage = this.session(root).apps.find((app) => app.kind === 'django')?.file;
    const { title, body, fix } = explain(problem, t, {
      envKeys: fs.existsSync(envFile) ? envKeys(fs.readFileSync(envFile, 'utf8')) : undefined,
      django: Boolean(manage),
      running,
    });
    const actions: Card['actions'] = [];
    const name = problem.name ?? '';
    if (fix === 'find') {
      const known = Object.hasOwn(knownPackages(), name) ? knownPackages()[name] : undefined;
      const sure = known ?? (['uvicorn', 'flask', 'streamlit', 'django'].includes(name) ? name : undefined);
      actions.push({ label: sure ? t('Find {0}', sure) : t('Search'), run: async () => this.host.find(normalize(sure ?? name), Boolean(sure)) });
    }
    if (fix === 'openEnv') {
      actions.push({ label: t('Open {0}', path.basename(envFile)), run: async () => void (await vscode.window.showTextDocument(vscode.Uri.file(envFile))) });
    }
    if (fix === 'migrate') {
      actions.push({
        label: t('Run migrations'),
        run: async () => {
          await this.host.runTask(t('Run migrations'), { file: venvPython(findVenv(root)!), args: [manage!, 'migrate'] }, root);
          this.setCard('run', root);
        },
      });
    }
    return { title, body, message: problem.message, file: problem.file, line: problem.line, actions };
  }

  /** Shows why an install failed. Returns a short title, if the reason is known. */
  installFailed(root: string, output: string): string | undefined {
    const problem = diagnoseInstall(output);
    if (!problem) return undefined;
    const card = this.describe(root, problem);
    if (problem.kind === 'other') card.title = this.host.t('The last package operation failed');
    this.setCard('install', root, { ...card, output });
    return problem.kind === 'other' ? undefined : card.title;
  }

  clearInstall(root: string): void {
    this.setCard('install', root);
  }

  async start(root: string): Promise<void> {
    const { t } = this.host;
    const session = this.session(root);
    if (session.state !== 'idle') return;
    session.state = 'starting';
    try {
      this.setCard('run', root);
      this.host.changed();
      await this.scan(root);
      const app = this.chosen(root);
      const venv = findVenv(root);
      if (!app) throw new Error(t('Nothing to start was found in this folder.'));
      if (!venv) throw new Error(t('Create a venv first.'));
      const port = session.port ?? defaultPort(app);
      if (port && (await isPortBusy(port))) {
        session.state = 'idle';
        return await this.portBusy(root, port);
      }
      await vscode.workspace.saveAll(false);
      this.launch(root, session, app, venv, port);
    } finally {
      if (session.state === 'starting') session.state = 'idle';
      this.host.changed();
    }
  }

  private launch(root: string, session: Session, app: App, venv: string, port?: number): void {
    let recent = '';
    let timer: NodeJS.Timeout | undefined;
    const look = (ended: boolean) => {
      const explained = this.cards.has(`run:${root}`);
      const problem = diagnoseRun(recent, { root, local: session.local, port }) ?? (ended && !explained ? unexplained(program.output) : undefined);
      if (!problem) return;
      if (problem.kind === 'port') {
        if (ended && problem.port) void this.portBusy(root, problem.port, problem.message);
        return;
      }
      recent = ''; // explained once is enough, also after the user closed the card
      this.setCard('run', root, { ...this.describe(root, problem, !ended), output: program.output, terminal });
    };
    const program: ProgramTerminal = new ProgramTerminal(
      runCommand(root, venv, app, port),
      { cwd: root, env: { VIRTUAL_ENV: venv, PATH: path.dirname(venvPython(venv)) + path.delimiter + (process.env.PATH ?? '') } },
      (text) => {
        if (session.program !== program) return;
        recent = (recent + text).slice(-64 * 1024);
        const reload = [...recent.matchAll(RELOAD)].at(-1);
        if (reload) {
          recent = recent.slice(reload.index + reload[0].length);
          this.setCard('run', root);
        }
        if (!session.url) {
          session.url = findUrl(recent, app.kind === 'script' ? undefined : port);
          if (session.url) this.host.changed();
        }
        clearTimeout(timer);
        timer = setTimeout(() => session.program === program && session.state === 'running' && look(false), 500);
      },
    );
    session.terminal?.dispose();
    session.program = program;
    session.url = undefined;
    session.state = 'running';
    const terminal = vscode.window.createTerminal({ name: `${LABELS[app.kind]}: ${path.basename(app.file)}`, pty: program, iconPath: new vscode.ThemeIcon('play') });
    session.terminal = terminal;
    terminal.show(true);
    void program.done.then((code) => {
      clearTimeout(timer);
      if (session.program !== program) return;
      session.state = 'idle';
      session.url = undefined;
      if (!program.stopped && code !== 0) look(true);
      this.host.changed();
    });
  }

  async stop(root: string): Promise<void> {
    const session = this.session(root);
    if (session.state !== 'running') return;
    session.state = 'stopping';
    this.host.changed();
    await session.program?.stop();
  }

  async restart(root: string): Promise<void> {
    await this.stop(root);
    await this.start(root);
  }

  async openUrl(root: string): Promise<void> {
    const { url } = this.session(root);
    if (url) await vscode.env.openExternal(vscode.Uri.parse(url));
  }

  private async portBusy(root: string, port: number, message = ''): Promise<void> {
    const { t } = this.host;
    const session = this.session(root);
    const app = this.chosen(root);
    const [owner, next] = await Promise.all([portOwner(port), app && defaultPort(app) ? freePort(port) : undefined]);
    const airplay = process.platform === 'darwin' && owner?.name.startsWith('ControlCe');
    const actions: Card['actions'] = [];
    if (next) {
      actions.push({
        label: t('Start on port {0}', String(next)),
        run: async () => {
          session.port = next;
          await this.start(root);
        },
      });
    }
    // Low process numbers belong to the system.
    if (owner && !airplay && owner.pid > 10 && owner.pid !== process.pid) {
      actions.push({ label: t('Stop {0}', owner.name || String(owner.pid)), run: () => this.stopOther(root, port, owner) });
    }
    this.setCard('run', root, {
      title: t('Port {0} is in use', String(port)),
      body: airplay ? t('macOS uses it for AirPlay. Start on another port, or turn off AirPlay Receiver in System Settings.')
        : owner ? t('Used by {0}, process {1}.', owner.name, String(owner.pid))
        : t('Another program is already listening on it.'),
      message,
      output: session.program?.output ?? '',
      terminal: session.terminal,
      actions,
    });
  }

  private async stopOther(root: string, port: number, owner: PortOwner): Promise<void> {
    const { t } = this.host;
    const choice = await vscode.window.showWarningMessage(
      t('Stop {0}?', `${owner.name} (${owner.pid})`),
      { modal: true, detail: t('It was not started by Venvy. Anything it has not saved will be lost.') },
      t('Stop'),
    );
    if (choice !== t('Stop')) return;
    if (!(await stopOwner(port, owner))) throw new Error(t('Port {0} is still in use.', String(port)));
    await this.start(root);
  }

  /** Nothing may keep running after the window is gone. */
  async dispose(): Promise<void> {
    this.channel.dispose();
    await Promise.all([...this.sessions.values()].map((session) => session.program?.stop()));
  }
}
