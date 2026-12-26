// Skeletons for new projects. The files are in templates/; a leading "_" there stands for a dot.
import * as fs from 'node:fs';
import * as path from 'node:path';

export type Group = 'Web' | 'Bots' | 'Desktop and games' | 'Data' | 'General';

export interface Template {
  group: Group;
  id: string;
  label: string;
  packages: string[];
  /** File to open when the project is ready. */
  main: string;
  /** Files that the framework creates itself, with these arguments for Python. */
  generated?: { files: string[]; args: string[] };
}

export const TEMPLATES: Template[] = [
  { group: 'Web', id: 'fastapi', label: 'FastAPI + SQLite', packages: ['fastapi', 'uvicorn', 'sqlalchemy', 'httpx2', 'pytest'], main: 'app/main.py' },
  { group: 'Web', id: 'flask', label: 'Flask', packages: ['flask', 'pytest'], main: 'app/routes.py' },
  {
    group: 'Web', id: 'django', label: 'Django', packages: ['django'], main: 'config/urls.py',
    generated: {
      files: ['manage.py', ...['__init__', 'asgi', 'settings', 'urls', 'wsgi'].map((name) => `config/${name}.py`)],
      args: ['-m', 'django', 'startproject', 'config', '.'],
    },
  },
  { group: 'Web', id: 'streamlit', label: 'Streamlit', packages: ['streamlit'], main: 'app.py' },
  { group: 'Web', id: 'dash', label: 'Dash', packages: ['dash'], main: 'main.py' },
  { group: 'Web', id: 'nicegui', label: 'NiceGUI', packages: ['nicegui'], main: 'main.py' },
  { group: 'Web', id: 'graphql', label: 'GraphQL API', packages: ['fastapi', 'uvicorn', 'strawberry-graphql', 'pytest'], main: 'app/schema.py' },
  { group: 'Web', id: 'websocket', label: 'WebSocket chat', packages: ['fastapi', 'uvicorn', 'websockets', 'httpx2', 'pytest'], main: 'app/main.py' },
  { group: 'Bots', id: 'telegram', label: 'Telegram bot', packages: ['python-telegram-bot', 'python-dotenv'], main: 'bot/handlers.py' },
  { group: 'Bots', id: 'discord', label: 'Discord bot', packages: ['discord.py', 'python-dotenv'], main: 'bot/client.py' },
  { group: 'Desktop and games', id: 'kivy', label: 'Kivy', packages: ['kivy'], main: 'main.py' },
  { group: 'Desktop and games', id: 'customtkinter', label: 'CustomTkinter', packages: ['customtkinter'], main: 'app/window.py' },
  { group: 'Desktop and games', id: 'pyside', label: 'PySide6 (Qt)', packages: ['pyside6-essentials'], main: 'app/window.py' },
  { group: 'Desktop and games', id: 'pygame', label: 'Pygame', packages: ['pygame-ce'], main: 'main.py' },
  { group: 'Data', id: 'data', label: 'Data analysis', packages: ['pandas', 'matplotlib'], main: 'main.py' },
  { group: 'Data', id: 'ml', label: 'Machine learning', packages: ['scikit-learn'], main: 'model/train.py' },
  { group: 'Data', id: 'scraper', label: 'Web scraper', packages: ['httpx', 'beautifulsoup4', 'pytest'], main: 'scraper/pages.py' },
  { group: 'General', id: 'python', label: 'Python', packages: ['pytest'], main: 'main.py' },
  { group: 'General', id: 'cli', label: 'Command line tool', packages: ['typer', 'pytest'], main: 'app/cli.py' },
  { group: 'General', id: 'scheduler', label: 'Scheduled jobs', packages: ['apscheduler'], main: 'jobs/hello.py' },
];

/** Contents of the files we bring ourselves, by path in the new project. */
export function templateFiles(source: string, { id }: Template): Map<string, string> {
  const files = new Map([['.gitignore', fs.readFileSync(path.join(source, '_gitignore'), 'utf8')]]);
  const visit = (dir: string, prefix: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const from = path.join(dir, entry.name);
      const to = prefix + entry.name.replace(/^_(?!_)/, '.');
      if (entry.isDirectory()) visit(from, `${to}/`);
      else files.set(to, fs.readFileSync(from, 'utf8'));
    }
  };
  if (fs.existsSync(path.join(source, id))) visit(path.join(source, id), '');
  return files;
}

export function writeFiles(root: string, files: Map<string, string>): void {
  for (const [file, text] of files) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text, { flag: 'wx' }); // fails rather than replace a file
  }
}
