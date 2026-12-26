# Changelog

## 0.5.1

- Checks for reported malware before every PyPI install and update, not only in the search panel. This covers `requirements.txt`, rebuilt venvs and new projects.
- Files in a project, such as `pip.py` or `random.py`, can no longer interfere with pip and venv.
- Checking a folder no longer runs a file monitor set in its Git configuration.
- The history shows a name for projects made from a template.

## 0.5.0

- Creates new projects from 20 skeletons, from FastAPI and Django to Kivy and Telegram bots.

## 0.4.0

- Starts FastAPI, Flask, Django and Streamlit projects and plain scripts, and shows who uses a busy port.
- Explains failed programs and installs, with the line in your code.
- Finds conflicting, unlisted and unused packages.

## 0.3.0

- Package history, including changes made in a terminal, with undo to any earlier step.

## 0.2.0

- Finds imports whose package is not installed.
- Rebuilds venvs that broke after a Python upgrade or a move.
- Lets you choose the Python version of a new venv.
- Saves packages to `requirements.txt` while installing, or as uv dev dependencies.
- Updates and removes Homebrew packages.
- Blocks versions reported as malware and warns about brand-new packages.
- Lists environment variables missing from `.env.example`.
- New look that follows your VS Code theme. Language moved to the settings button.

## 0.1.0

First version.
