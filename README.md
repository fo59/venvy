![Venvy: Python environments, packages and projects in one side panel](docs/banner.png)

[Türkçe](README.tr.md) | [Русский](README.ru.md)

Venvy is a side panel for Python in VSCodium and other editors based on VS Code. It creates the venv, installs what your code imports, starts your project, and tells you when something is broken or unsafe.

**Free and open source. No account, no telemetry, no AI.**

## From an empty folder to a running app

![An empty folder becomes a running FastAPI project: pick a template, review the files, press start](docs/demo.gif)

Pick one of 20 templates, look over the files, and press start. The recording is sped up while packages download.

## What it does

| Search and install | Find problems | Go back |
| :---: | :---: | :---: |
| ![Search result for jinja2 with a warning about known vulnerabilities](docs/search.png) | ![An explained error and a list of project problems](docs/checks.png) | ![History of package changes with an undo button](docs/history.png) |
| PyPI and Homebrew in one search. You see warnings and the exact command first. | Errors explained with the line in your code, plus missing packages and `.env` keys. | Every package change is listed, even `pip install` in a terminal. |

## Features

**Projects**
- Templates for FastAPI, Flask, Django, Streamlit, Dash, NiceGUI, GraphQL, WebSocket, Telegram and Discord bots, Kivy, CustomTkinter, PySide6, Pygame, data analysis, machine learning, scraping, command line tools and scheduled jobs. Existing files are never replaced.
- Start, stop and restart your app. If the port is taken, Venvy tells you which program has it and offers the next free one.
- Errors are explained offline with fixed rules. If Venvy doesn't recognize one, it shows the original message and doesn't guess.

**Environments**
- Create a venv with one click, or pick a Python version first. New terminals open with it active.
- Rebuild a venv that broke after a Python upgrade or a move, with the same packages. The old one is kept until the new one works.

**Packages**
- Install, update, remove, or choose an older version, and save it to `requirements.txt` as you go. Projects with a `uv.lock` use `uv add`.
- `import cv2` leads you to `opencv-python`, `import yaml` to `PyYAML`.
- Find packages that are outdated, vulnerable, conflicting, unlisted or seemingly unused.
- Undo touches only packages in the venv, not your files. Packages installed from a folder or URL aren't tracked.

**Secrets**
- Find keys missing from `.env` or `.env.example`, and `.env` files that Git would commit.

## Install

1. Open **Extensions** in VSCodium.
2. Search for **Venvy** and press **Install**.
3. Open a project folder and click the Venvy icon in the side bar.

You need Python 3 or [uv](https://docs.astral.sh/uv/). Homebrew search needs `brew` on macOS or Linux. On first use Venvy downloads the package lists, about 18 MB.

The panel is available in English, Turkish and Russian.

## Is it safe to install packages this way?

Packages come from the official PyPI and Homebrew servers, or the index set in your pip or uv config. But anyone can publish on PyPI, so Venvy checks first:

- **Reported malware is stopped.** Before it installs or updates PyPI packages, including those in `requirements.txt`, Venvy looks them up in [OSV](https://osv.dev). If the check can't be completed, you decide whether to continue.
- **Risky packages come with a warning:** known vulnerabilities, withdrawn releases, packages under 30 days old, and names outside the 15,000 most downloaded.
- **Nothing runs in folders you haven't trusted.** Venvy stays off in Restricted Mode.

It has limits. It can't recognize malware nobody has reported yet. Dependencies that a package brings along, and `requirements.txt` lines with a version range, are not checked before they are installed. For something unfamiliar, read the project page first.

## What leaves your computer

There is no telemetry. Venvy downloads lists from `pypi.org`, `formulae.brew.sh` and `hugovk.dev`. When you open, install, update or restore PyPI packages, their names and versions go to `pypi.org` and `osv.dev`. This includes the packages in `requirements.txt` when you install from it, and those in `uv.lock` when you rebuild a venv. **Check packages** sends the names and versions of your installed packages to `osv.dev`. Values in `.env` files are never shown or sent.

## Contributing

```bash
npm install
npm test
```

Press <kbd>F5</kbd> in the editor to run it. Bug reports are welcome in [Issues](https://github.com/fo59/venvy/issues), in English, Turkish or Russian.

MIT licensed. Made by [fo59](https://github.com/fo59).
