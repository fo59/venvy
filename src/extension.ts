import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { Catalog, findVulnerable, getJson, isMalicious } from './catalog';
import {
  Command, Installed, Source,
  brewCommand, cleanFreeze, createVenvCommand, display, findExecutable, findVenv, isSafeName, normalize,
  installedBrew, isNewPackage, isSafeVersion, isUvProject, parseInstalled, pipCommand, pipQuery, pipUninstallCommand,
  releaseVersions, search, venvPython, venvVersion,
} from './core';
import { checkDependencies, DependencyIssue, requirementLines } from './dependencies';
import { Action, historyFile, listHistory, planUndo, record, undoCommands } from './history';
import { format, Language, resolveLanguage, strings } from './i18n';
import { installedModules, missingImports, scanProject, usedEnv } from './imports';
import { addMissingEnv, checkProject, documentEnv, ignoreEnv } from './project';
import { Runner } from './runner';
import { findMalware, parseSpec, readLock, Spec } from './safety';
import { Group, Template, templateFiles, TEMPLATES, writeFiles } from './templates';
import { ProgramTerminal } from './terminal';
import {
  addRequirement, listPythons, PythonChoice, recordedPackages, sitePackages, venvProblem, venvWithCommand,
} from './venv';

const exec = promisify(execFile);

let context: vscode.ExtensionContext;
let catalog: Catalog;
let status: vscode.StatusBarItem;
let runner: Runner;
let view: vscode.WebviewView | undefined;
let selected: string | undefined;
let busy: string | undefined;
let focusSearch = false;
let log: vscode.LogOutputChannel;
let language: Language = 'en';
let translations: Record<string, string> = {};

const t = (key: string, ...args: string[]) => format(translations[key] ?? key, ...args);

function loadLanguage(): void {
  const setting = vscode.workspace.getConfiguration('venvy').get<string>('language');
  language = resolveLanguage(setting, vscode.env.language);
  translations = strings(language);
}

export function activate(ctx: vscode.ExtensionContext): void {
  context = ctx;
  log = vscode.window.createOutputChannel('Venvy', { log: true });
  loadLanguage();
  catalog = new Catalog(ctx.globalStorageUri.fsPath, () => {
    postState();
    post({ type: 'catalog' });
  }, (message) => log.warn(message));
  status = vscode.window.createStatusBarItem('venvy.status', vscode.StatusBarAlignment.Left, 1);
  status.name = 'Venvy';

  runner = new Runner({
    t,
    memory: ctx.workspaceState,
    changed: postRun,
    guard,
    find: (name, sure) => post({ type: 'find', name, sure }),
    runTask: (name, command, root) => working(name, () => runTask(name, command, needFolder(root))),
  });

  const command = (id: string, run: () => Promise<void>) =>
    vscode.commands.registerCommand(`venvy.${id}`, () => guard(run));
  ctx.subscriptions.push(
    log,
    status,
    { dispose: unwatchAll },
    vscode.window.registerWebviewViewProvider('venvy.panel', { resolveWebviewView }, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    command('createVenv', () => createVenv()),
    command('choosePython', choosePython),
    command('rebuildVenv', rebuildVenv),
    command('search', openSearch),
    command('installRequirements', installRequirements),
    command('saveRequirements', saveRequirements),
    command('newProject', newProject),
    command('refresh', refresh),
    ...(['start', 'stop', 'restart'] as const).map((id) => command(id, () => runner[id](needFolder().uri.fsPath))),
    vscode.window.onDidChangeWindowState((e) => {
      if (!e.focused) return;
      postState();
      void sendHealth();
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (/^\.(env.*|gitignore)$|\.py$/.test(path.basename(doc.fileName))) void sendHealth();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      postState();
      void refresh();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('venvy.language')) return;
      loadLanguage();
      postState();
      if (view) renderHtml(view.webview);
    }),
  );
  postState();
}

export const deactivate = (): Promise<void> | undefined => runner?.dispose();

async function guard(run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    log.error(error instanceof Error ? error : String(error));
    void vscode.window.showErrorMessage(`Venvy: ${error instanceof Error ? error.message : error}`);
  } finally {
    postState();
  }
}

/** One install at a time: parallel pip or brew runs can break each other. */
async function working(label: string, run: () => Promise<void>): Promise<void> {
  if (busy) throw new Error(t('Still busy: {0}', busy));
  busy = label;
  postState();
  try {
    await run();
  } finally {
    busy = undefined;
    postState();
    void refresh();
  }
}

async function refresh(): Promise<void> {
  sendHistory();
  await Promise.all([sendInstalled(), sendHealth(), sendDependencies()]);
}

function sendHistory(): void {
  const folder = currentFolder();
  const venv = folder && findVenv(folder.uri.fsPath);
  post({ type: 'history', entries: venv ? listHistory(venv) : [] });
}

/** History is a convenience: failing to write it must never fail an install. */
function recordHistory(venv: string, action: Action, name?: string): boolean {
  try {
    return record(venv, action, name);
  } catch (error) {
    log.warn(String(error));
    return false;
  }
}

/**
 * Every install passes through here, whatever the panel shows. Throws on reported malware. If the check
 * itself fails, the user decides; false means they chose to stop.
 */
async function passesMalwareCheck(specs: () => Spec[]): Promise<boolean> {
  let malware: string[];
  try {
    malware = await findMalware(specs());
  } catch (error) {
    log.warn(String(error));
    const choice = await vscode.window.showWarningMessage(
      t('Continue without a malware check?'),
      { modal: true, detail: t('Venvy could not check whether these packages are reported as malware. Check your connection and try again, or continue if you trust them.') },
      t('Continue'),
    );
    return choice === t('Continue');
  }
  if (malware.length) throw new Error(t('Stopped before installing: {0} is reported as malware.', malware.join(', ')));
  return true;
}

/** Packages in requirements.txt whose version is known before pip runs. */
function requirementSpecs(root: string): Spec[] {
  const lines = requirementLines(root);
  if (!lines) throw new Error('requirements.txt includes a file that cannot be read');
  return lines.map(parseSpec).filter((spec) => spec !== undefined);
}

/** Runs something that changes packages and files the result under one history entry. */
async function tracked(venv: string, action: Action, name: string | undefined, run: () => Promise<void>): Promise<void> {
  recordHistory(venv, 'outside'); // anything changed earlier is not part of this step
  try {
    await run();
  } finally {
    recordHistory(venv, action, name);
  }
}

// Watching the package folders catches `pip install` in any terminal, also outside VS Code.
const watchers = new Map<string, fs.FSWatcher[]>();

function unwatch(venv: string): void {
  watchers.get(venv)?.forEach((w) => w.close());
  watchers.delete(venv);
}

function unwatchAll(): void {
  for (const venv of [...watchers.keys()]) unwatch(venv);
}

function watchVenvs(): void {
  const venvs = (vscode.workspace.workspaceFolders ?? []).map((f) => findVenv(f.uri.fsPath)).filter((v) => v !== undefined);
  for (const venv of [...watchers.keys()]) if (!venvs.includes(venv)) unwatch(venv);
  for (const venv of venvs) {
    if (watchers.has(venv)) continue;
    let timer: NodeJS.Timeout | undefined;
    const changed = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (busy || !watchers.has(venv) || !fs.existsSync(venvPython(venv))) return; // Venvy records its own steps
        if (recordHistory(venv, 'outside')) void refresh();
      }, 2000);
    };
    try {
      watchers.set(venv, sitePackages(venv).map((dir) => fs.watch(dir, changed).on('error', () => unwatch(venv))));
    } catch (error) {
      log.warn(String(error));
      watchers.set(venv, []);
    }
    if (!busy) recordHistory(venv, 'outside');
  }
}

let healthRun = 0;

async function sendHealth(): Promise<void> {
  if (!view?.visible) return;
  const run = ++healthRun;
  const root = currentFolder()?.uri.fsPath;
  const issues: unknown[] = [];
  if (root) {
    try {
      const scan = await runner.scan(root);
      postRun();
      const problem = venvProblem(root);
      if (problem) issues.push({ id: problem.reason, file: path.basename(problem.venv) });
      const venv = findVenv(root);
      if (venv) {
        const missing = missingImports(scan, installedModules(sitePackages(venv)));
        issues.push(...missing.slice(0, 20).map((m) => ({ id: 'import', ...m })));
      }
      issues.push(...(await checkProject(root, usedEnv(scan))));
    } catch (error) {
      log.error(String(error));
    }
  }
  if (run === healthRun) post({ type: 'health', issues }); // a newer check may have started meanwhile
}

function currentFolder(): vscode.WorkspaceFolder | undefined {
  const folders = vscode.workspace.workspaceFolders ?? [];
  return folders.find((f) => f.uri.toString() === selected) ?? folders[0];
}

function needFolder(root?: string): vscode.WorkspaceFolder {
  const folder = root ? vscode.workspace.workspaceFolders?.find((f) => f.uri.fsPath === root) : currentFolder();
  if (!folder) throw new Error(t('Open a folder first.'));
  return folder;
}

function needVenv(folder: vscode.WorkspaceFolder): string {
  const venv = findVenv(folder.uri.fsPath);
  if (!venv) throw new Error(t('Create a venv first.'));
  return venv;
}

const findUv = () => findExecutable(['uv']);
const findBrew = () => (process.platform === 'win32' ? undefined : findExecutable(['brew']));
const requirementsFile = (folder: vscode.WorkspaceFolder) => path.join(folder.uri.fsPath, 'requirements.txt');

function post(message: unknown): void {
  void view?.webview.postMessage(message);
}

function postRun(): void {
  post({ type: 'run', ...runner.view(currentFolder()?.uri.fsPath) });
}

function postState(): void {
  for (const f of vscode.workspace.workspaceFolders ?? []) {
    // Drop terminal activation for venvs that were deleted.
    if (!findVenv(f.uri.fsPath)) {
      context.environmentVariableCollection.getScoped({ workspaceFolder: f }).clear();
    }
  }
  watchVenvs();
  const folder = currentFolder();
  const venv = folder && findVenv(folder.uri.fsPath);
  const problem = folder && !venv ? venvProblem(folder.uri.fsPath) : undefined;
  if (folder) {
    status.text = busy ? `$(sync~spin) ${busy}` : venv ? `$(package) ${path.basename(venv)}` : problem ? `$(warning) ${path.basename(problem.venv)}` : `$(add) ${t('Create venv')}`;
    status.tooltip = t(venv || problem ? 'Open Venvy' : 'Create venv');
    status.command = venv || busy || problem ? 'venvy.search' : 'venvy.createVenv';
    status.show();
  } else {
    status.hide();
  }
  post({
    type: 'state',
    folder: folder?.name,
    manyFolders: (vscode.workspace.workspaceFolders?.length ?? 0) > 1,
    venv: venv && { name: path.basename(venv), version: venvVersion(venv) },
    broken: problem && path.basename(problem.venv),
    uvProject: Boolean(folder && isUvProject(folder.uri.fsPath, venv ?? path.join(folder.uri.fsPath, '.venv'), findUv())),
    requirements: Boolean(folder && fs.existsSync(requirementsFile(folder))),
    brew: Boolean(findBrew()),
    busy,
    loading: [...catalog.loading],
    failed: [...catalog.failed],
  });
  postRun();
}

/**
 * Runs in the terminal panel without a shell, so arguments are never re-parsed. Work in a folder goes through
 * our own terminal, which keeps the output for a diagnosis. Homebrew needs a real one to ask for a password.
 */
async function runTask(name: string, command: Command, folder?: vscode.WorkspaceFolder): Promise<void> {
  const root = folder?.uri.fsPath;
  // Without a real terminal pip hides its progress bar unless colors are forced.
  const program = root ? new ProgramTerminal(command, { cwd: root, env: { FORCE_COLOR: '1' }, close: true }) : undefined;
  if (root) runner.clearInstall(root);
  const task = new vscode.Task(
    { type: 'venvy', name },
    folder ?? vscode.TaskScope.Workspace,
    name,
    'Venvy',
    program ? new vscode.CustomExecution(async () => program) : new vscode.ProcessExecution(command.file, command.args),
    [],
  );
  task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, panel: vscode.TaskPanelKind.Shared };

  let execution: vscode.TaskExecution | undefined;
  const early: vscode.TaskProcessEndEvent[] = [];
  let settle: ((code: number | undefined) => void) | undefined;
  const listeners = [
    vscode.tasks.onDidEndTaskProcess((e) => {
      if (!execution) early.push(e);
      else if (e.execution === execution) settle?.(e.exitCode);
    }),
    // Fires even when the process could not be started; let the event above win.
    vscode.tasks.onDidEndTask((e) => {
      if (execution && e.execution === execution) setTimeout(() => settle?.(undefined), 500);
    }),
  ];
  try {
    execution = await vscode.tasks.executeTask(task);
    if (program) {
      const code = await program.done;
      if (code === 0) return;
      const reason = program.stopped ? undefined : runner.installFailed(root!, program.output);
      throw new Error(reason ?? t('"{0}" failed. See the terminal panel for details.', name));
    }
    const done = early.find((e) => e.execution === execution);
    const code = done ? done.exitCode : await new Promise<number | undefined>((resolve) => (settle = resolve));
    if (code !== 0) throw new Error(t('"{0}" failed. See the terminal panel for details.', name));
  } finally {
    listeners.forEach((l) => l.dispose());
  }
}

async function activateVenv(folder: vscode.WorkspaceFolder, venv: string): Promise<void> {
  const scoped = context.environmentVariableCollection.getScoped({ workspaceFolder: folder });
  scoped.clear();

  // With the Python extension installed, it owns the interpreter and terminal activation.
  const python = vscode.extensions.getExtension('ms-python.python');
  if (python) {
    const api = await python.activate();
    if (api?.environments?.updateActiveEnvironmentPath) {
      await api.environments.updateActiveEnvironmentPath(venvPython(venv), folder);
      return;
    }
  }

  const options = { applyAtProcessCreation: true, applyAtShellIntegration: true };
  scoped.description = `Activates ${path.basename(venv)}`;
  scoped.replace('VIRTUAL_ENV', venv, options);
  scoped.prepend('PATH', path.dirname(venvPython(venv)) + path.delimiter, options);
}

const defaultVenvCommand = (venv: string) =>
  createVenvCommand(venv, findUv(), findExecutable(['python3', 'python', 'py']));

async function ensureVenv(folder: vscode.WorkspaceFolder, choice?: PythonChoice): Promise<string> {
  const existing = findVenv(folder.uri.fsPath);
  const venv = existing ?? path.join(folder.uri.fsPath, '.venv');
  if (!existing) {
    if (venvProblem(folder.uri.fsPath)) throw new Error(t('This venv no longer works. Rebuild it first.'));
    if (fs.existsSync(venv)) {
      throw new Error(t('.venv exists but is not a working venv. Remove or rename it, then try again.'));
    }
    const command = choice ? venvWithCommand(venv, choice, findUv()) : defaultVenvCommand(venv);
    if (!command) throw new Error(t('Neither uv nor Python was found. Install one of them first.'));
    await runTask(t('Create venv'), command, folder);
  }
  await activateVenv(folder, venv);
  return venv;
}

async function createVenv(choice?: PythonChoice): Promise<void> {
  const folder = needFolder();
  await working(t('Preparing venv'), async () => {
    const venv = await ensureVenv(folder, choice);
    const message = t('{0} is active. New terminals will use it.', path.basename(venv));
    // Not awaited: the work is finished even if the notification stays open.
    void vscode.window.showInformationMessage(message, t('Open Terminal')).then((choice) => {
      if (choice) openTerminal(folder);
    });
  });
}

async function choosePython(): Promise<void> {
  const folder = needFolder();
  if (findVenv(folder.uri.fsPath)) throw new Error(t('This folder already has a venv. Remove it first to use another Python.'));
  const choices = await listPythons(findUv());
  if (!choices.length) throw new Error(t('Neither uv nor Python was found. Install one of them first.'));
  const pick = await vscode.window.showQuickPick(
    choices.map((choice) => ({
      label: `Python ${choice.version}`,
      description: choice.path ?? t('uv will download it'),
      choice,
    })),
    { placeHolder: t('Python version for the new venv') },
  );
  if (pick) await createVenv(pick.choice);
}

/** Replaces a damaged venv. The old one is only thrown away once the new one is complete. */
async function rebuildVenv(): Promise<void> {
  const folder = needFolder();
  const root = folder.uri.fsPath;
  const venv = venvProblem(root)?.venv ?? needVenv(folder);
  if (runner.isRunning(root)) throw new Error(t('Stop the running program first.'));
  const uv = findUv();
  const useLock = Boolean(uv) && isUvProject(root, venv, uv);
  const useFile = !useLock && fs.existsSync(requirementsFile(folder));
  const recorded = useLock || useFile ? [] : recordedPackages(venv);
  const source = useLock ? t('Packages will be installed from {0}.', 'uv.lock')
    : useFile ? t('Packages will be installed from {0}.', 'requirements.txt')
    : recorded.length ? t('There is no requirements.txt, so these versions found in the old venv will be installed: {0}', recorded.join(', '))
    : t('No package list was found, so the new venv will be empty.');
  const choice = await vscode.window.showWarningMessage(
    t('Rebuild {0}?', path.basename(venv)),
    { modal: true, detail: `${source}\n\n${t('The old venv moves to the Trash only after the new one is ready.')}` },
    t('Rebuild'),
  );
  if (choice !== t('Rebuild')) return;

  await working(t('Rebuilding venv'), async () => {
    const create = defaultVenvCommand(venv);
    if (!create) throw new Error(t('Neither uv nor Python was found. Install one of them first.'));
    const specs = () => (useLock ? readLock(root) : useFile ? requirementSpecs(root) : recorded.map(parseSpec).filter((s) => s !== undefined));
    if (!(await passesMalwareCheck(specs))) return;
    const backup = `${venv}.backup-${Date.now()}`;
    unwatch(venv); // an open watcher can block the rename on Windows
    await fs.promises.rename(venv, backup);
    try {
      await runTask(t('Create venv'), create, folder);
      const install = useLock ? { file: uv!, args: ['sync', '--inexact'] }
        : useFile ? pipCommand(venv, ['-r', requirementsFile(folder)], uv)
        : recorded.length ? pipCommand(venv, recorded, uv) : undefined;
      if (install) await runTask(t('Installing requirements'), install, folder);
    } catch (error) {
      await fs.promises.rm(venv, { recursive: true, force: true });
      await fs.promises.rename(backup, venv);
      throw error;
    }
    if (fs.existsSync(historyFile(backup))) await fs.promises.copyFile(historyFile(backup), historyFile(venv));
    recordHistory(venv, 'rebuild');
    await activateVenv(folder, venv);
    try {
      await vscode.workspace.fs.delete(vscode.Uri.file(backup), { recursive: true, useTrash: true });
    } catch (error) {
      log.warn(String(error));
      void vscode.window.showWarningMessage(t('The old venv was kept in {0}.', path.basename(backup)));
    }
  });
}

/** Creates the skeleton of a project. Files are written last, so a failed install leaves the folder as it was. */
async function newProject(): Promise<void> {
  const folder = needFolder();
  const root = folder.uri.fsPath;
  const groups: Record<Group, string> = {
    Web: 'Web', Bots: t('Bots'), 'Desktop and games': t('Desktop and games'), Data: t('Data'), General: t('General'),
  };
  const choices = TEMPLATES.flatMap((template, i): (vscode.QuickPickItem & { template?: Template })[] => [
    ...(template.group === TEMPLATES[i - 1]?.group ? [] : [{ label: groups[template.group], kind: vscode.QuickPickItemKind.Separator }]),
    { label: t(template.label), description: template.packages.join(', '), template },
  ]);
  const template = (await vscode.window.showQuickPick(choices, { placeHolder: t('What do you want to build?'), matchOnDescription: true }))?.template;
  if (!template) return;

  const files = templateFiles(path.join(context.extensionPath, 'templates'), template);
  if (fs.existsSync(path.join(root, '.gitignore'))) files.delete('.gitignore');
  const generated = template.generated?.files ?? [];
  const paths = [...generated, ...files.keys()];
  const taken = paths.filter((file) => fs.existsSync(path.join(root, file)));
  if (taken.length) throw new Error(t('Nothing was created, because these files already exist: {0}', taken.join(', ')));
  const choice = await vscode.window.showInformationMessage(
    t('Create a {0} project in {1}?', t(template.label), folder.name),
    { modal: true, detail: `${[...new Set([...paths, 'requirements.txt'])].sort().join('\n')}\n\n${t('Packages: {0}', template.packages.join(', '))}` },
    t('Create'),
  );
  if (choice !== t('Create')) return;

  const label = t('Creating project');
  let created = false;
  await working(label, async () => {
    if (!(await passesMalwareCheck(() => template.packages.map((name) => ({ name }))))) return;
    const venv = await ensureVenv(folder);
    await tracked(venv, 'install', template.id, () => runTask(label, installCommand(root, venv, template.packages), folder));
    if (template.generated) await runTask(label, { file: venvPython(venv), args: template.generated.args }, folder);
    writeFiles(root, files);
    if (!isUvProject(root, venv, findUv())) await recordRequirements(folder, venv, template.packages);
    created = true;
  });
  if (created) await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, template.main)));
}

function openTerminal(folder: vscode.WorkspaceFolder): void {
  vscode.window.createTerminal({ cwd: folder.uri }).show();
}

async function openSearch(): Promise<void> {
  focusSearch = true;
  await vscode.commands.executeCommand('venvy.panel.focus');
  post({ type: 'focusSearch' });
}

async function installRequirements(): Promise<void> {
  const folder = needFolder();
  const file = requirementsFile(folder);
  if (!fs.existsSync(file)) throw new Error(t('This folder has no requirements.txt.'));
  await working(t('Installing requirements'), async () => {
    if (!(await passesMalwareCheck(() => requirementSpecs(folder.uri.fsPath)))) return;
    const venv = await ensureVenv(folder);
    await tracked(venv, 'requirements', undefined, () =>
      runTask(t('Install requirements.txt'), pipCommand(venv, ['-r', file], findUv()), folder));
  });
}

async function query(folder: vscode.WorkspaceFolder, venv: string, args: string[]): Promise<string> {
  const command = pipQuery(venv, args, findUv());
  const { stdout } = await exec(command.file, command.args, {
    cwd: folder.uri.fsPath,
    maxBuffer: 32 * 1024 * 1024,
    timeout: 120_000,
  });
  return stdout;
}

async function saveRequirements(): Promise<void> {
  const folder = needFolder();
  const text = cleanFreeze(await query(folder, needVenv(folder), ['freeze']));
  if (!text) throw new Error(t('There are no packages to save yet.'));
  const file = requirementsFile(folder);
  if (fs.existsSync(file)) {
    const choice = await vscode.window.showWarningMessage(
      t('Replace requirements.txt?'),
      { modal: true, detail: t('Its current contents, including any comments, will be replaced with the exact versions installed in the venv.') },
      t('Replace'),
    );
    if (choice !== t('Replace')) return;
  }
  await fs.promises.writeFile(file, text);
  await vscode.window.showTextDocument(vscode.Uri.file(file));
}

/** Venvs whose dependencies the user asked to check; they are checked again after every change. */
const checkedVenvs = new Set<string>();
let dependencyRun = 0;

async function sendDependencies(check = false): Promise<void> {
  const folder = currentFolder();
  const venv = folder && findVenv(folder.uri.fsPath);
  if (venv && check) checkedVenvs.add(venv);
  const run = ++dependencyRun;
  let issues: DependencyIssue[] = [];
  if (folder && venv && checkedVenvs.has(venv)) {
    try {
      issues = await checkDependencies(folder.uri.fsPath, venv, findUv());
    } catch (reason) {
      log.error(String(reason));
      if (check) throw new Error(t('Could not check the dependencies.'));
    }
  }
  if (run === dependencyRun) post({ type: 'dependencies', issues });
}

/** Writes down a package that the code imports but the project does not list. */
async function declare(name: string): Promise<void> {
  const folder = needFolder();
  const venv = needVenv(folder);
  const uv = findUv();
  if (uv && isUvProject(folder.uri.fsPath, venv, uv)) {
    const label = t('Adding {0}', name);
    await working(label, () => tracked(venv, 'install', name, () => runTask(label, { file: uv, args: ['add', name] }, folder)));
  } else if (fs.existsSync(requirementsFile(folder))) {
    await recordRequirements(folder, venv, [name]);
    await sendDependencies();
  } else {
    await vscode.window.showTextDocument(vscode.Uri.file(path.join(folder.uri.fsPath, 'pyproject.toml')));
  }
}

/** Sends the installed list; with `check`, also looks for updates and vulnerabilities. */
async function sendInstalled(check = false): Promise<void> {
  if (!view) return;
  const folder = currentFolder();
  const venv = folder && findVenv(folder.uri.fsPath);
  if (!folder || !venv) return post({ type: 'installed', items: [] });

  let items: Installed[];
  try {
    items = parseInstalled(await query(folder, venv, ['list', '--format=json'])).filter((p) => p.name !== 'pip');
  } catch (error) {
    log.error(String(error));
    return post({ type: 'installed', items: [], error: t('Could not read the packages in this venv.') });
  }
  const problems: string[] = [];
  if (check) {
    const [outdated, vulnerable] = await Promise.allSettled([
      query(folder, venv, ['list', '--outdated', '--format=json']).then(parseInstalled),
      findVulnerable(items),
    ]);
    if (outdated.status === 'fulfilled') {
      const latest = new Map(outdated.value.map((p) => [normalize(p.name), p.latest]));
      for (const item of items) item.latest = latest.get(normalize(item.name));
    } else {
      log.error(String(outdated.reason));
      problems.push(t('Could not check for updates.'));
    }
    if (vulnerable.status === 'fulfilled') {
      for (const item of items) item.vulnerable = vulnerable.value.has(item.name);
    } else {
      log.error(String(vulnerable.reason));
      problems.push(t('Could not check for vulnerabilities.'));
    }
  }
  // The user may have switched folders while pip was running.
  if (currentFolder() === folder) {
    post({ type: 'installed', items, checked: check && problems.length === 0, error: problems.join(' ') });
  }
}

function pageUrl(source: Source, name: string): string {
  const safe = encodeURIComponent(name);
  return source === 'pypi' ? `https://pypi.org/project/${safe}/` : `https://formulae.brew.sh/${source}/${safe}`;
}

function findBrewPackage(source: Source, name: string) {
  const pkg = catalog.brew.find((p) => p.source === source && p.name === name);
  if (!pkg) throw new Error(t('{0} was not found in Homebrew.', name));
  return pkg;
}

const pinned = (name: string, version?: string) => (version ? `${name}==${version}` : name);

function installCommand(folder: string, venv: string, specs: string[], dev = false): Command {
  const uv = findUv();
  return uv && isUvProject(folder, venv, uv) ? { file: uv, args: ['add', ...(dev ? ['--dev'] : []), ...specs] } : pipCommand(venv, specs, uv);
}

/** Everything the user should see before pressing Install. */
async function sendDetails(source: Source, name: string, version?: string): Promise<void> {
  const reply = { type: 'details', source, name, wanted: version };
  try {
    if (source !== 'pypi') {
      const pkg = findBrewPackage(source, name);
      const command = display(brewCommand(findBrew() ?? 'brew', pkg));
      return post({ ...reply, version: pkg.version, summary: pkg.desc, command, note: t('Installs system-wide, not into the venv.') });
    }
    const url = `https://pypi.org/pypi/${encodeURIComponent(name)}`;
    const { info, releases, vulnerabilities } = await getJson(`${url}/${version ? `${encodeURIComponent(version)}/` : ''}json`);
    const folder = currentFolder();
    const venv = folder && findVenv(folder.uri.fsPath);
    const root = folder?.uri.fsPath ?? '';
    const known = (vulnerabilities ?? []).filter((v: any) => !v.withdrawn).map((v: any) => v.aliases?.[0] ?? v.id);
    const malicious = await isMalicious(name, info.version).catch((error) => {
      log.error(String(error));
      return undefined;
    });
    const warnings = [
      malicious ? t('This version is reported as malware. Do not install it.') : '',
      malicious === undefined ? t('Could not check whether this package is reported as malware.') : '',
      releases && isNewPackage(releases) ? t('This package first appeared less than 30 days ago.') : '',
      known.length ? t('This version has known vulnerabilities: {0}', [...new Set(known)].join(', ')) : '',
      info.yanked ? t('This version was withdrawn by its authors.') : '',
      catalog.ranks.size > 0 && !catalog.ranks.has(name)
        ? t('Not among the most downloaded packages. Check that this is the name you meant.')
        : '',
    ];
    post({
      ...reply,
      version: info.version,
      versions: releases && releaseVersions(releases).slice(0, 100),
      summary: info.summary ?? '',
      python: info.requires_python ?? '',
      command: display(installCommand(root, venv ?? path.join(root, '.venv'), [pinned(name, version)])),
      note: folder && !venv ? t('A new .venv will be created first.') : '',
      warnings: warnings.filter(Boolean),
      blocked: malicious === true,
    });
  } catch (error) {
    log.error(String(error));
    post({ ...reply, error: t('Could not load the details. Check your connection and try again.') });
  }
}

/** Runs a Homebrew action and refreshes the "Installed" marks. */
async function runBrew(source: Source, name: string, action: 'install' | 'upgrade' | 'uninstall', label: string): Promise<void> {
  const brew = findBrew();
  if (!brew) throw new Error(t('Homebrew was not found.'));
  const command = brewCommand(brew, findBrewPackage(source, name), action);
  await working(label, () => runTask(label, command));
  post({ type: 'catalog' });
}

interface InstallOptions {
  version?: string;
  /** uv projects: add as a development dependency. */
  dev?: boolean;
  /** Other projects: record the package in requirements.txt. */
  save?: boolean;
}

async function install(source: Source, name: string, { version, dev, save }: InstallOptions): Promise<void> {
  const label = t('Installing {0}', name);
  if (source !== 'pypi') return runBrew(source, name, 'install', label);
  const folder = needFolder();
  await working(label, async () => {
    if (!(await passesMalwareCheck(() => [{ name, version }]))) return;
    const venv = await ensureVenv(folder);
    await tracked(venv, 'install', name, () =>
      runTask(label, installCommand(folder.uri.fsPath, venv, [pinned(name, version)], dev), folder));
    if (save && !isUvProject(folder.uri.fsPath, venv, findUv())) await recordRequirements(folder, venv, [name]);
  });
}

async function recordRequirements(folder: vscode.WorkspaceFolder, venv: string, names: string[]): Promise<void> {
  const packages = parseInstalled(await query(folder, venv, ['list', '--format=json']));
  const file = requirementsFile(folder);
  const before = fs.existsSync(file) ? await fs.promises.readFile(file, 'utf8') : '';
  let after = before;
  for (const name of names) {
    const found = packages.find((p) => normalize(p.name) === normalize(name));
    if (!found) continue;
    const next = addRequirement(after, found.name, found.version);
    if (next === undefined) void vscode.window.showWarningMessage(t('requirements.txt uses hashes, so {0} was not added to it.', name));
    after = next ?? after;
  }
  if (after !== before) await fs.promises.writeFile(file, after);
}

async function update(name: string): Promise<void> {
  const folder = needFolder();
  const venv = needVenv(folder);
  const uv = findUv();
  const command = uv && isUvProject(folder.uri.fsPath, venv, uv)
    ? { file: uv, args: ['sync', '--inexact', '--upgrade-package', name] }
    : pipCommand(venv, ['--upgrade', name], uv);
  const label = t('Updating {0}', name);
  const version = async () => parseInstalled(await query(folder, venv, ['list', '--format=json']))
    .find((p) => normalize(p.name) === normalize(name))?.version;
  await working(label, async () => {
    if (!(await passesMalwareCheck(() => [{ name }]))) return;
    const before = await version();
    await tracked(venv, 'update', name, () => runTask(label, command, folder));
    if ((await version()) === before) {
      void vscode.window.showWarningMessage(t('{0} was not updated. A version limit in your project may be holding it back.', name));
    }
  });
}

/** Puts the venv back to how it was just before a change in the history. */
async function undo(id: number): Promise<void> {
  const folder = needFolder();
  const venv = needVenv(folder);
  const plan = planUndo(venv, id);
  if (!plan) throw new Error(t('This step is no longer in the history.'));
  const uv = findUv();
  const commands = undoCommands(venv, plan, uv);
  if (!commands.length) {
    void vscode.window.showInformationMessage(t('Nothing to undo: the packages already match.'));
    return;
  }
  const files = isUvProject(folder.uri.fsPath, venv, uv) ? t('pyproject.toml and uv.lock stay as they are, so the next uv sync will bring the changes back.')
    : fs.existsSync(requirementsFile(folder)) ? t('requirements.txt stays as it is.') : '';
  const lines = [
    ...plan.changed.map((c) => `${c.name} ${c.from} → ${c.to}`),
    ...plan.added.map((spec) => `+ ${spec.replace('==', ' ')}`),
    ...plan.removed.map((spec) => `− ${spec.replace('==', ' ')}`),
  ];
  const shown = lines.length > 25 ? [...lines.slice(0, 25), t('and {0} more', String(lines.length - 25))] : lines;
  const choice = await vscode.window.showWarningMessage(
    t('Undo these package changes?'),
    { modal: true, detail: [shown.join('\n'), files].filter(Boolean).join('\n\n') },
    t('Undo'),
  );
  if (choice !== t('Undo')) return;

  const label = t('Undoing package changes');
  await working(label, async () => {
    const wanted = [...plan.added.map((spec) => spec.split('==')), ...plan.changed.map((c) => [c.name, c.to])];
    if (!(await passesMalwareCheck(() => wanted.map(([name, version]) => ({ name, version }))))) return;
    await tracked(venv, 'undo', undefined, async () => {
      for (const command of commands) await runTask(label, command, folder);
    });
  });
}

async function uninstallBrew(source: Source, name: string): Promise<void> {
  const choice = await vscode.window.showWarningMessage(
    t('Remove {0} from Homebrew?', name),
    { modal: true, detail: t('It will be removed from the whole system, not just this project.') },
    t('Remove'),
  );
  if (choice === t('Remove')) await runBrew(source, name, 'uninstall', t('Removing {0}', name));
}

async function uninstall(name: string): Promise<void> {
  const folder = needFolder();
  const venv = needVenv(folder);
  const choice = await vscode.window.showWarningMessage(
    t('Remove {0} from {1}?', name, path.basename(venv)),
    { modal: true, detail: t('Packages that depend on it may stop working.') },
    t('Remove'),
  );
  if (choice !== t('Remove')) return;
  const uv = findUv();
  const command = uv && isUvProject(folder.uri.fsPath, venv, uv)
    ? { file: uv, args: ['remove', name] }
    : pipUninstallCommand(venv, name, uv);
  const label = t('Removing {0}', name);
  await working(label, () => tracked(venv, 'remove', name, () => runTask(label, command, folder)));
}

async function onMessage(message: any): Promise<void> {
  const source: Source = message.source === 'formula' || message.source === 'cask' ? message.source : 'pypi';
  const name = String(message.name ?? '');
  const version = message.version ? String(message.version) : undefined;
  if (('name' in message && !isSafeName(name)) || (version && !isSafeVersion(version))) {
    throw new Error(t('Unexpected package name or version.'));
  }
  switch (message.type) {
    case 'ready':
      catalog.load(Boolean(findBrew()));
      postState();
      if (focusSearch) post({ type: 'focusSearch' });
      return refresh();
    case 'search': {
      const text = String(message.query);
      const pypi = message.filter === 'brew' ? '' : catalog.pypi;
      const brew = message.filter === 'pypi' || !findBrew() ? [] : catalog.brew;
      const brewPath = brew.length ? findBrew() : undefined;
      const have = brewPath ? installedBrew(brewPath) : new Set<string>();
      const items = search(text, pypi, catalog.ranks, brew)
        .map((m) => ({ ...m, installed: have.has(`${m.source}:${m.name}`) }));
      return post({ type: 'results', query: text, filter: message.filter, items });
    }
    case 'retry': return catalog.load(Boolean(findBrew()));
    case 'details': return sendDetails(source, name, version);
    case 'install': return install(source, name, { version, dev: message.dev === true, save: message.save === true });
    case 'update': return source === 'pypi' ? update(name) : runBrew(source, name, 'upgrade', t('Updating {0}', name));
    case 'uninstall': return source === 'pypi' ? uninstall(name) : uninstallBrew(source, name);
    case 'check':
      await Promise.all([sendInstalled(true), sendDependencies(true)]);
      return;
    case 'declare': return declare(name);
    case 'start': case 'stop': case 'restart': case 'openUrl':
      return runner[message.type as 'start' | 'stop' | 'restart' | 'openUrl'](needFolder().uri.fsPath);
    case 'chooseApp': return runner.choose(needFolder().uri.fsPath, String(message.id));
    case 'cardAction': return runner.act(Number(message.id), Number(message.index));
    case 'cardOutput': return runner.showOutput(Number(message.id));
    case 'cardSource': return runner.showSource(Number(message.id));
    case 'cardDismiss': return runner.dismiss(Number(message.id));
    case 'newProject': return newProject();
    case 'createVenv': return createVenv();
    case 'installRequirements': return installRequirements();
    case 'saveRequirements': return saveRequirements();
    case 'undo': return undo(Number(message.id));
    case 'choosePython': return choosePython();
    case 'rebuildVenv': return rebuildVenv();
    case 'openTerminal': return openTerminal(needFolder());
    case 'addEnvKeys': {
      const file = addMissingEnv(needFolder().uri.fsPath);
      await sendHealth();
      if (file) await vscode.window.showTextDocument(vscode.Uri.file(file));
      return;
    }
    case 'ignoreEnv':
      await ignoreEnv(needFolder().uri.fsPath);
      return sendHealth();
    case 'language':
      if (!['en', 'tr', 'ru'].includes(message.value)) return;
      await vscode.workspace.getConfiguration('venvy').update('language', message.value, vscode.ConfigurationTarget.Global);
      return;
    case 'openAuthor':
      await vscode.env.openExternal(vscode.Uri.parse('https://github.com/fo59'));
      return;
    case 'documentEnv': {
      const root = needFolder().uri.fsPath;
      const file = documentEnv(root, usedEnv(await scanProject(root)));
      await sendHealth();
      if (file) await vscode.window.showTextDocument(vscode.Uri.file(file));
      return;
    }
    case 'openFile': {
      // Only files the scan itself reports, so the panel can never open anything else.
      const root = needFolder().uri.fsPath;
      const found = (await scanProject(root)).files.find((f) => f.file === message.file);
      const line = Math.max(0, Number(message.line) - 1 || 0);
      if (found) await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, found.file)), { selection: new vscode.Range(line, 0, line, 0) });
      return;
    }
    case 'openAdvisories':
      await vscode.env.openExternal(vscode.Uri.parse(`https://osv.dev/list?ecosystem=PyPI&q=${encodeURIComponent(normalize(name))}`));
      return;
    case 'openPage':
      await vscode.env.openExternal(vscode.Uri.parse(pageUrl(source, name)));
      return;
    case 'pickFolder': {
      const folder = await vscode.window.showWorkspaceFolderPick();
      if (!folder) return;
      selected = folder.uri.toString();
      postState();
      return refresh();
    }
  }
}

function resolveWebviewView(webviewView: vscode.WebviewView): void {
  view = webviewView;
  const { webview } = webviewView;
  const media = vscode.Uri.joinPath(context.extensionUri, 'media');
  webview.options = { enableScripts: true, localResourceRoots: [media] };
  webview.onDidReceiveMessage((message) => guard(() => onMessage(message)));
  webviewView.onDidDispose(() => (view = undefined));
  webviewView.onDidChangeVisibility(() => {
    if (!webviewView.visible) return;
    catalog.load(Boolean(findBrew()));
    void refresh();
  });
  renderHtml(webview);
}

function renderHtml(webview: vscode.Webview): void {
  const media = vscode.Uri.joinPath(context.extensionUri, 'media');
  const nonce = randomBytes(16).toString('hex');
  const uri = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(media, file)).toString();
  webview.html = fs
    .readFileSync(vscode.Uri.joinPath(media, 'panel.html').fsPath, 'utf8')
    .replaceAll('{{csp}}', `default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'`)
    .replaceAll('{{nonce}}', nonce)
    .replaceAll('{{lang}}', language)
    .replaceAll('{{version}}', context.extension.packageJSON.version)
    .replaceAll('{{strings}}', () => JSON.stringify(translations).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'))
    .replaceAll('{{css}}', uri('panel.css'))
    .replaceAll('{{js}}', uri('panel.js'));
}
