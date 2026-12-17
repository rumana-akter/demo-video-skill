# Setting up the demo video skill

One-time setup, about 10 minutes (most of it is a 350 MB voice-model download).

## 1. Unzip and run the setup

Unzip anywhere (Downloads is fine), open the `demo-video` folder and pick one:

| Who | What to do |
|---|---|
| Anyone on Windows | Double-click `setup-windows.cmd` (SmartScreen: More info, Run anyway) |
| Anyone on macOS | Double-click `setup-mac.command`. If macOS blocks it: System Settings, Privacy & Security, Open Anyway; or in Terminal run `bash ` followed by the file dragged in |
| In Claude Code | Say "set up the demo video skill" |
| In a terminal | `node setup.mjs --install-ffmpeg` |

The setup:

1. Copies the skill into `~/.claude/skills/demo-video/`, where Claude Code finds it in every project, and continues
   there (unless it already runs from a `.claude/skills` folder; `--here` sets it up in place). Running a newer copy
   the same way updates the skill and keeps `.env` and the voice models.
2. Installs Node.js and Python if they are missing (double-click versions only; uses winget or Homebrew).
3. Installs ffmpeg if it is missing (winget, Homebrew or apt).
4. Installs the Node packages and the Chromium browser used for recording.
5. Creates a Python environment in `.venv` with the pinned packages from `requirements.txt`.
6. Downloads the Kokoro voice models into `models/` and checks their SHA-256.
7. Creates `.env` from `.env.example`.
8. Runs the checks (`npm run doctor`) and lists anything left to do.

Running it again is safe: finished steps are skipped. On a Mac without Homebrew, install Node.js (nodejs.org) and
Python 3.12 (python.org) with their installers, and Homebrew (brew.sh) for ffmpeg; the setup says which is missing.

## 2. Try it

In a terminal, in `~/.claude/skills/demo-video`:

```
npm run example:cards     # narrated slides, no app needed (about a minute the first time)
npm run example           # records the bundled example app: typing, spotlight, zoom, redaction
```

Videos land in `out/<name>/`.

## 3. Recording your own app (optional)

Cards-only videos need nothing else. To record an app, fill in `.env` in this folder:

```
ALLOWED_HOSTS=dev.myapp.example.com,login.myapp.example.com
APP_URL=https://dev.myapp.example.com
APP_USERNAME=...
APP_PASSWORD=...
```

- `ALLOWED_HOSTS` is required. The recorder refuses every other host. List Dev, QA or staging hosts and the login
  or SSO host. Never list production.
- Keep comments on their own line. A value may contain `#`, but ` #` (space, hash) starts a comment.
- For SSO or MFA logins, save a Playwright `storageState` file and set `STATE_FILE` to its path.

## Tickets

Claude reads tickets through the connectors already in Claude Code: Linear, Atlassian (Jira), `gh` for GitHub and
`az` for Azure DevOps. No API keys go in `.env`. If a connector is not authorized, authorize it in claude.ai
connector settings, or paste the ticket details into the chat.

## Manual setup (if the script cannot run)

| Tool | Install | Check |
|---|---|---|
| Node.js 18+ | https://nodejs.org | `node -v` |
| Python 3.10+ (3.12 tested) | https://python.org | `python --version` |
| ffmpeg | Windows `winget install Gyan.FFmpeg`, macOS `brew install ffmpeg`, Linux `sudo apt-get install ffmpeg` | `ffmpeg -version` |

Then, in this folder:

```
npm install
npx playwright install chromium
python -m venv .venv
.venv/Scripts/python -m pip install -r requirements.txt      # macOS/Linux: .venv/bin/python
.venv/Scripts/python download_models.py
npm run doctor
```

## Troubleshooting

| Problem | Fix |
|---|---|
| `ffmpeg` missing right after installing it | Open a new terminal so PATH updates, then `npm run doctor` |
| Model checksum mismatch | Delete the file in `models/` and run `npm run models` |
| `pip install` fails on a new Python version | Use Python 3.12 (`PYTHON=` in `.env` can point at it), delete `.venv`, run setup again |
| Doctor warns about `DEBUG` | Unset it: Playwright debug logging prints typed values, passwords included |
| Another tool now needs `npx playwright install` | Installing Chromium removes old Playwright browser builds no installed version uses |

## Removing it

Delete this folder. Nothing is installed outside it except Node.js, Python and ffmpeg (if setup installed them)
and the Chromium build in the shared Playwright cache.
