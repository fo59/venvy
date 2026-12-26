// @ts-check
// Panel UI. Remote text is only ever written with textContent.
(() => {
  // @ts-ignore
  const vscode = acquireVsCodeApi();
  /** @returns {any} */
  const $ = (id) => document.getElementById(id);
  const send = (type, data = {}) => vscode.postMessage({ type, ...data });

  const strings = JSON.parse(document.documentElement.dataset.strings || '{}');
  const t = (key, ...args) => (strings[key] ?? key).replace(/\{(\d)\}/g, (_, i) => args[Number(i)] ?? '');
  for (const node of document.querySelectorAll('[data-t]')) node.textContent = t(node.textContent);
  for (const node of document.querySelectorAll('[data-label]')) {
    const label = t(/** @type {HTMLElement} */ (node).dataset.label);
    node.setAttribute('aria-label', label);
    if (node.tagName === 'BUTTON') node.setAttribute('title', label);
  }

  const AUTHOR = 'fo59';
  let issues = [];
  let dependencies = [];
  let run = { apps: [], cards: [] };
  let state = { loading: [], failed: [] };
  let installed = [];
  let history = [];
  let results = [];
  let answered = ''; // the query the current results belong to
  let filter = 'all';
  let open = ''; // key of the expanded result
  let checking = false;
  let checked = false;
  let installedError = '';
  const details = new Map();
  const options = { save: false, dev: false, ...vscode.getState()?.options };
  let wanted = ''; // result to expand as soon as the search returns it
  let timer;

  const keyOf = (item) => `${item.source}:${item.name}`;
  const normalize = (name) => name.toLowerCase().replace(/[-_.]+/g, '-');
  const query = () => $('query').value.trim();

  function el(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function button(className, text, label, run) {
    const node = el('button', className, text);
    if (label) node.setAttribute('aria-label', label);
    node.disabled = Boolean(state.busy);
    node.addEventListener('click', run);
    return node;
  }

  function iconButton(icon, label, className, run) {
    const node = button(`icon ${className}`, '', label, run);
    node.title = label;
    node.append($(`icon-${icon}`).content.cloneNode(true));
    return node;
  }

  function search() {
    clearTimeout(timer);
    if (query().length < 2) {
      results = [];
      answered = '';
      render();
      return;
    }
    timer = setTimeout(() => send('search', { query: query(), filter }), 120);
    render();
  }

  function renderHeader() {
    const { folder, venv, busy } = state;
    $('folder').hidden = !state.manyFolders;
    $('folder').textContent = folder ? `${folder} ▾` : '';
    const { broken } = state;
    $('dot').className = `dot ${broken ? 'bad' : venv ? 'on' : ''}`;
    $('title').textContent = broken || (venv ? venv.name : t(folder ? 'No venv yet' : 'No folder open'));
    $('subtitle').textContent = busy ? `${busy}…`
      : broken ? t('Needs repair')
      : venv ? `Python ${venv.version ?? ''}`
      : folder ? '' : t('Open a project folder to begin.');
    $('dot').title = venv && !broken ? t('Active') : '';
    $('create-row').hidden = !folder || Boolean(venv || broken);
    $('new-project').hidden = !folder || !run.empty || Boolean(broken);
    for (const id of ['create', 'python', 'new-project']) $(id).disabled = Boolean(busy);
    $('terminal').hidden = !venv;
    $('filters').hidden = !state.brew;

    const failed = state.failed.length > 0;
    $('notice').hidden = !failed && state.loading.length === 0;
    $('notice').firstElementChild.textContent = failed
      ? t('Could not load: {0}.', state.failed.join(', '))
      : t('Loading the full package lists. Popular packages come first.');
    $('notice').lastElementChild.hidden = !failed;
  }

  function subtitle(item) {
    if (item.brew) return item.brew.desc;
    return item.rank ? t('#{0} most downloaded', String(item.rank)) : '';
  }

  function tag(item) {
    if (item.installed || (item.source === 'pypi' && installed.some((p) => normalize(p.name) === item.name))) return t('Installed');
    return item.source === 'pypi' ? 'PyPI' : 'brew';
  }

  function renderDetails(item) {
    const box = el('div', 'details');
    const info = details.get(keyOf(item));
    if (!info || info.error) {
      box.append(el('p', 'meta', info ? info.error : t('Loading…')));
      return box;
    }
    if (info.summary) box.append(el('p', '', info.summary));
    const versions = info.versions?.length ? info.versions : [];
    if (versions.length > 1) {
      const row = el('label', 'option', t('Version'));
      const select = /** @type {HTMLSelectElement} */ (el('select'));
      select.dataset.key = `version:${keyOf(item)}`;
      for (const v of new Set([info.version, ...versions])) select.append(new Option(v, v, false, v === info.version));
      select.addEventListener('change', () => send('details', { source: item.source, name: item.name, version: select.value }));
      row.append(select);
      box.append(row);
    } else if (info.version) {
      box.append(el('p', 'meta', `${t('Version')} ${info.version}`));
    }
    if (info.python) box.append(el('p', 'meta', `Python ${info.python}`));
    if (info.note) box.append(el('p', 'meta', info.note));
    for (const warning of info.warnings ?? []) box.append(el('p', 'warning', warning));
    box.append(el('code', '', info.command));
    const target = { source: item.source, name: item.name };
    const actions = el('div', 'buttons');
    if (item.installed) {
      actions.append(
        button('secondary', t('Update'), '', () => send('update', target)),
        button('secondary', t('Remove'), '', () => send('uninstall', target)),
      );
    } else {
      const has = item.source === 'pypi' && installed.some((p) => normalize(p.name) === item.name && p.version === info.version);
      let option;
      if (item.source === 'pypi' && state.folder && !has) {
        const key = state.uvProject ? 'dev' : 'save';
        const row = el('label', 'option');
        option = /** @type {HTMLInputElement} */ (el('input'));
        option.type = 'checkbox';
        option.checked = Boolean(options[key]);
        option.dataset.key = `option:${keyOf(item)}`;
        option.addEventListener('change', () => {
          options[key] = option.checked;
          vscode.setState({ options: { save: options.save } }); // "dev" is a per-package choice
        });
        row.append(option, el('span', '', t(state.uvProject ? 'Development dependency' : 'Add to requirements.txt')));
        box.append(row);
      }
      const add = button('primary', t(has ? 'Installed' : 'Install'), '', () => {
        send('install', { ...target, version: info.wanted, [state.uvProject ? 'dev' : 'save']: option?.checked ?? false });
        options.dev = false;
      });
      if (has || info.blocked || (item.source === 'pypi' && !state.folder)) add.disabled = true;
      actions.append(add);
    }
    const page = button('link', t('View page'), '', () => send('openPage', target));
    page.disabled = false;
    actions.append(page);
    box.append(actions);
    return box;
  }

  function toggle(item) {
    const key = keyOf(item);
    open = open === key ? '' : key;
    if (open) {
      if (details.get(key)?.error) details.delete(key);
      send('details', { source: item.source, name: item.name });
    }
    render();
  }

  function renderResults() {
    const searching = query().length >= 2;
    $('results').hidden = !searching;
    $('installed').hidden = searching;
    $('history').hidden = searching || history.length === 0;
    $('health').hidden = searching || issues.length + dependencies.length === 0;
    $('run').hidden = searching || run.apps.length === 0;
    $('cards').hidden = searching;
    if (!searching) return;
    $('result-list').replaceChildren(...results.map((item) => {
      const li = el('li');
      const row = el('button', 'row');
      row.dataset.key = keyOf(item);
      row.setAttribute('aria-expanded', String(open === keyOf(item)));
      row.append(el('span', 'name', item.name), el('span', 'sub', subtitle(item)), el('span', 'tag', tag(item)));
      row.addEventListener('click', () => toggle(item));
      li.append(row);
      if (open === keyOf(item)) li.append(renderDetails(item));
      return li;
    }));
    $('result-empty').hidden = results.length > 0;
    $('result-empty').textContent = answered !== query() ? t('Searching…')
      : state.loading.length ? t('Nothing yet. The full lists are still loading.') : t('No packages match “{0}”.', query());
  }

  /** @returns {[title: string, body: string, action?: [label: string, run: () => void]]} */
  function describe(issue) {
    const keys = issue.keys?.join(', ');
    switch (issue.id) {
      case 'broken': return [t('{0} no longer works', issue.file), t('The Python it was created with is gone.'), [t('Rebuild'), () => send('rebuildVenv')]];
      case 'moved': return [t('{0} was moved or copied', issue.file), t('Its scripts still point to the old folder.'), [t('Rebuild'), () => send('rebuildVenv')]];
      case 'import': return [t('{0} is imported but not installed', issue.name), `${issue.file}:${issue.line}`,
        [issue.package ? t('Find {0}', issue.package) : t('Search'), () => find(issue.package ?? issue.name, Boolean(issue.package))]];
      case 'conflict': return [t('{0} needs {1}', issue.name, issue.needs), issue.has ? t('Installed: {0}', issue.has) : t('Not installed'),
        [t('Find {0}', needed(issue)), () => find(needed(issue), true)]];
      case 'undeclared': return [t('{0} is used but not listed', issue.name), `${issue.file}:${issue.line}`, [t('Add'), () => send('declare', { name: issue.name })]];
      case 'unused': return [t('{0} is listed but seems unused', issue.name), t('No import of it was found. It is listed in {0}.', issue.file)];
      case 'envMissing': return [t('Missing from {0}', issue.file), keys, [t('Add keys'), () => send('addEnvKeys')]];
      case 'envUndocumented': return [t('Used in code, missing from {0}', issue.file), keys, [t('Add keys'), () => send('documentEnv')]];
      case 'tracked': return [t('{0} is tracked by Git', issue.file), t('Run “git rm --cached {0}” and replace any secrets already pushed.', issue.file)];
      default: return [t('{0} is not ignored by Git', issue.file), t('Its secrets could be committed by accident.'), [t('Ignore'), () => send('ignoreEnv')]];
    }
  }

  const needed = (issue) => /^[\w.-]+/.exec(issue.needs)?.[0] ?? '';

  /** Searches PyPI for a name and, if we are sure of it, opens its details. Never installs. */
  function find(name, sure) {
    $('query').value = name;
    setFilter('pypi');
    wanted = sure ? `pypi:${normalize(name)}` : '';
    $('query').focus();
  }

  function renderHealth() {
    $('health-list').replaceChildren(...[...issues, ...dependencies].map((issue) => {
      const [title, body, action] = describe(issue);
      const li = el('li', 'row issue');
      const text = el('div', 'issue-text');
      const line = el('p');
      if (issue.line) line.append(button('link', body, '', () => send('openFile', { file: issue.file, line: issue.line })));
      else line.textContent = body;
      text.append(el('div', '', title), line);
      li.append(text);
      if (action) li.append(button('link', action[0], '', action[1]));
      return li;
    }));
  }

  function renderRun() {
    const { apps, app, command, state: phase, url, cards } = run;
    $('app').replaceChildren(...apps.map(({ id, label }) => new Option(label, id, false, id === app)));
    $('app').disabled = phase !== 'idle';
    const control = (icon, label, type) => {
      const node = iconButton(icon, t(label), '', () => send(type));
      node.dataset.key = `run:${type}`;
      node.disabled = phase === 'starting' || phase === 'stopping';
      return node;
    };
    $('run-buttons').replaceChildren(...(phase === 'running' || phase === 'stopping'
      ? [control('restart', 'Restart', 'restart'), control('stop', 'Stop', 'stop')] : [control('play', 'Start', 'start')]));
    $('url').hidden = !url;
    $('url').textContent = url ? t('Open {0}', url) : '';
    $('run-command').textContent = command ?? '';
    $('cards').replaceChildren(...cards.map(renderCard));
  }

  function renderCard({ id, title, body, message, file, line, actions }) {
    const card = el('div', 'card');
    const head = el('div', 'card-head');
    head.append(el('span', '', title), iconButton('close', t('Dismiss'), '', () => send('cardDismiss', { id })));
    card.append(head);
    if (body) card.append(el('p', '', body));
    if (file) card.append(button('link', `${file}:${line}`, '', () => send('cardSource', { id })));
    if (message) card.append(el('code', '', message));
    const buttons = el('div', 'buttons');
    buttons.append(
      ...actions.map((label, index) => button('link', label, '', () => send('cardAction', { id, index }))),
      button('link', t('Show output'), '', () => send('cardOutput', { id })),
    );
    card.append(buttons);
    return card;
  }

  function renderInstalled() {
    $('installed-list').replaceChildren(...installed.map((item) => {
      const li = el('li', 'row');
      li.append(el('span', 'name', item.name), el('span', 'sub', item.latest ? `${item.version} → ${item.latest}` : item.version));
      if (item.vulnerable) {
        const alert = button('alert', t('Vulnerable'), '', () => send('openAdvisories', { name: item.name }));
        alert.title = t('Known vulnerability');
        li.append(alert);
      }
      if (item.latest) li.append(iconButton('up', `${t('Update')}: ${item.name}`, '', () => send('update', { name: item.name })));
      li.append(iconButton('trash', `${t('Remove')}: ${item.name}`, 'quiet', () => send('uninstall', { name: item.name })));
      return li;
    }));
    const any = installed.length > 0;
    const upToDate = checked && any && !installed.some((p) => p.latest || p.vulnerable);
    $('check').hidden = !any;
    $('check').disabled = checking || Boolean(state.busy);
    $('check').textContent = t(checking ? 'Checking…' : upToDate ? 'Up to date, no known vulnerabilities' : 'Check packages');
    $('installed-error').hidden = !installedError;
    $('installed-error').textContent = installedError;
    $('installed-empty').hidden = any || Boolean(installedError);
    $('installed-empty').textContent = t(state.venv
      ? 'Nothing installed yet. Search above to add a package.' : 'Packages in your venv will appear here.');
    $('req-install').hidden = !state.requirements;
    $('req-save').hidden = !any;
    for (const id of ['req-install', 'req-save']) $(id).disabled = Boolean(state.busy);
  }

  function historyTitle({ action, name }) {
    switch (action) {
      case 'install': return t('{0} installed', name ?? '');
      case 'update': return t('{0} updated', name ?? '');
      case 'remove': return t('{0} removed', name ?? '');
      case 'requirements': return t('requirements.txt installed');
      case 'undo': return t('Changes undone');
      case 'rebuild': return t('Venv rebuilt');
      default: return t('Changed outside Venvy');
    }
  }

  function formatTime(time) {
    const date = new Date(time);
    const today = date.toDateString() === new Date().toDateString();
    return date.toLocaleString(document.documentElement.lang, today
      ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  function renderHistory() {
    $('history-list').replaceChildren(...history.map((entry, i) => {
      const changes = [
        ...entry.changed.map((c) => `${c.name} ${c.from} → ${c.to}`),
        ...entry.added.map((spec) => `+${spec.replace('==', ' ')}`),
        ...entry.removed.map((spec) => `−${spec.replace('==', ' ')}`),
      ];
      const li = el('li', 'row issue');
      const text = el('div', 'issue-text');
      const short = changes.slice(0, 3).join(', ') + (changes.length > 3 ? ` ${t('and {0} more', String(changes.length - 3))}` : '');
      text.append(el('div', '', historyTitle(entry)), el('p', '', `${formatTime(entry.id)} · ${short}`));
      text.title = changes.join('\n');
      const undo = iconButton('undo', t(i === 0 ? 'Undo' : 'Undo this and everything after it'), i === 0 ? '' : 'quiet', () => send('undo', { id: entry.id }));
      undo.dataset.key = `undo:${entry.id}`;
      li.append(text, undo);
      return li;
    }));
  }

  function render() {
    // Lists are rebuilt, so put keyboard focus back on the same row.
    const focused = /** @type {HTMLElement | null} */ (document.activeElement)?.dataset?.key;
    $('clear').hidden = !$('query').value;
    renderHeader();
    renderResults();
    renderRun();
    renderHealth();
    renderInstalled();
    renderHistory();
    if (focused) /** @type {any} */ ([...document.querySelectorAll('[data-key]')]
      .find((n) => /** @type {HTMLElement} */ (n).dataset.key === focused))?.focus();
  }

  window.addEventListener('message', ({ data }) => {
    switch (data.type) {
      case 'state':
        if (data.folder !== state.folder || data.venv?.name !== state.venv?.name || data.uvProject !== state.uvProject) {
          details.clear(); // commands and notes depend on the venv
          if (open) {
            const at = open.indexOf(':');
            send('details', { source: open.slice(0, at), name: open.slice(at + 1) });
          }
        }
        state = data;
        break;
      case 'catalog':
        if (query().length >= 2) send('search', { query: query(), filter });
        break;
      case 'results':
        if (data.query !== query() || data.filter !== filter) return;
        results = data.items;
        answered = data.query;
        if (wanted && results.some((r) => keyOf(r) === wanted)) {
          const item = results.find((r) => keyOf(r) === wanted);
          wanted = '';
          if (open !== keyOf(item)) return toggle(item);
        }
        break;
      case 'details':
        // Only the first answer lists every version; keep it when one is picked.
        data.versions ??= details.get(keyOf(data))?.versions;
        details.set(keyOf(data), data);
        break;
      case 'installed':
        installed = data.items;
        installedError = data.error || '';
        checked = Boolean(data.checked);
        checking = false;
        break;
      case 'history':
        history = data.entries;
        break;
      case 'health':
        issues = data.issues;
        break;
      case 'dependencies':
        dependencies = data.issues;
        break;
      case 'run':
        run = data;
        break;
      case 'find':
        find(data.name, data.sure);
        break;
      case 'focusSearch':
        $('query').focus();
        $('query').select();
        return;
    }
    render();
  });

  $('query').addEventListener('input', () => {
    wanted = '';
    search();
  });
  $('query').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') $('clear').click();
    if (e.key === 'ArrowDown') document.querySelector('#result-list .row')?.focus();
  });
  $('result-list').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = [...document.querySelectorAll('#result-list .row')];
    const at = rows.indexOf(document.activeElement);
    if (at === -1) return;
    e.preventDefault();
    (rows[at + (e.key === 'ArrowDown' ? 1 : -1)] ?? (e.key === 'ArrowUp' ? $('query') : rows[at])).focus();
  });
  $('clear').addEventListener('click', () => {
    $('query').value = '';
    $('query').focus();
    search();
  });
  function setFilter(next) {
    filter = next;
    for (const b of $('filters').children) b.setAttribute('aria-pressed', String(b.dataset.filter === filter));
    search();
  }
  $('filters').addEventListener('click', (e) => {
    if (e.target.dataset.filter) setFilter(e.target.dataset.filter);
  });
  $('settings-toggle').addEventListener('click', () => {
    $('settings').hidden = !$('settings').hidden;
    $('settings-toggle').setAttribute('aria-expanded', String(!$('settings').hidden));
  });
  $('author').textContent = t('Made by {0}', AUTHOR);
  $('author').addEventListener('click', () => send('openAuthor'));
  $('app').addEventListener('change', () => send('chooseApp', { id: $('app').value }));
  $('url').addEventListener('click', () => send('openUrl'));
  $('new-project').addEventListener('click', () => send('newProject'));
  $('python').addEventListener('click', () => send('choosePython'));
  $('check').addEventListener('click', () => {
    checking = true;
    render();
    send('check');
  });
  $('notice').lastElementChild.addEventListener('click', () => send('retry'));
  $('folder').addEventListener('click', () => send('pickFolder'));
  $('create').addEventListener('click', () => send('createVenv'));
  $('terminal').addEventListener('click', () => send('openTerminal'));
  $('req-install').addEventListener('click', () => send('installRequirements'));
  $('req-save').addEventListener('click', () => send('saveRequirements'));

  $('query').placeholder = t('Search packages');
  $('language').value = document.documentElement.lang;
  $('language').addEventListener('change', () => send('language', { value: $('language').value }));

  render();
  send('ready');
})();
