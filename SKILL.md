---
name: demo-video
description: Make a narrated demo video (MP4 with offline voice-over, subtitles and title cards) from a ticket ID, an app URL or a few bullet points. Use when the user asks for a demo video, sprint demo, feature walkthrough or release video, or asks to set up or check the demo video skill.
---

# Demo video

Turns a storyboard (JSON) into an MP4: title cards, live recordings of the app, voice-over generated offline,
subtitles, a talk track and contact sheets. Everything runs from this skill's folder (below: `SKILL_DIR`).
Storyboard keys and step actions: `README.md`. Setup details: `setup.md`.

## 0. Make sure it is set up

Run `node demo.mjs doctor` in `SKILL_DIR`. If anything is FAIL, run `node setup.mjs` there (it installs Node
packages, Chromium, a Python venv and the voice models, and creates `.env`). If the user unzipped the skill
somewhere else, run `node setup.mjs` in that folder: it installs the skill into `~/.claude/skills/demo-video` first. If only ffmpeg is missing, ask the
user before running `node setup.mjs --install-ffmpeg`, because it uses winget, Homebrew or apt. People who do not
use a terminal can double-click `setup-windows.cmd` or `setup-mac.command` instead.

## 1. Get what to show

Use the connectors in this session. No Jira or Linear API keys are needed.

| Source | How |
|---|---|
| Linear (`TEAM-123`) | Linear MCP tools: get the issue, its description, comments and attachments |
| Jira (`PROJ-123`) | Atlassian MCP tools: get the issue, including the acceptance criteria field |
| GitHub | `gh issue view <n> --repo <owner/repo>` or `gh pr view` |
| Azure DevOps | `az boards work-item show --id <n>` |
| Nothing available | Ask once: "What should the video show? Two or three bullet points are enough." |

If a connector needs authorizing, say so (claude.ai connector settings) and offer to work from pasted details.
Read linked PRs for what actually changed. Never invent features or results.

## 2. Pick the mode

| You have | Mode | Scenes |
|---|---|---|
| Bullet points, an API-only change, or no app access | Cards only | `card` |
| App access, but only a few screens to show | Screenshots | `screenshot` + `card` |
| App access and clear steps | Live recording | `browser` + `card` |

Recording an app needs, in `SKILL_DIR/.env`: `ALLOWED_HOSTS` (Dev, QA or staging hosts, plus login and SSO hosts;
never production), `APP_URL`, and the login values the storyboard uses. If the user pastes credentials, write them
to `.env` without repeating them back, and refer to them only as `${NAME}`.

## 3. Look at the app (screenshot and browser modes)

`node discover.mjs <url> --story <storyboard.json>` logs in with the storyboard's `login` block, applies the same
redaction as the recorder, and writes `page.png` (masked) and `elements.json` (labels and suggested selectors).
Read both before writing selectors. Do not open the app another way: this keeps credentials inside the scripts and
patient data out of your context. Elements inside iframes cannot be targeted.

## 4. Write the storyboard

Save it next to the other demo outputs (for example `outputs/demo/<topic>-storyboard.json`), then run
`node demo.mjs <storyboard> --check` and fix every error it lists.

Shape: `title`, `meta`, `narration` (lines with `id`, `text`, optional `tag`, `speak`), `scenes`, plus `login` and
`privacy` when the app is recorded. Order: title card, "what's new" card, one or more scenes per feature, summary
card, optional "coming next" card, thank-you card.

Narration:
- Short, plain, first person ("Here I open the scheduler..."). Aim for 10 to 20 lines.
- Describe the finished product. Never mention defects, rejected work or ticket statuses.
- Ticket IDs go only in `tag` (the badge on the subtitle), never in the spoken text.
- Fix pronunciation with `speak` on a line, or for a term used everywhere with `pronounce` in the storyboard.

Privacy, when the app shows people:
- Emails, phone numbers and SSNs are always redacted. Add `"maskDates": true` for dates of birth, and
  `maskSelectors` for names, chart numbers and similar columns. Check the contact sheets afterwards.
- Record test data only, on Dev, QA or staging.

## 5. Record

```
node demo.mjs <storyboard> --fast --out <dir> --name <Topic>        # silent preview, checks every selector
node demo.mjs <storyboard> --out <dir> --name <Topic>-<yyyy-mm-dd>  # the real video
```

Read the contact sheets in `<dir>/sheets/` and look for the wrong screen, anything unmasked, cut-off text or a
caption over something important. Fix and rerun. Unchanged scenes are reused. If only the app changed, re-record
one scene with `--scene <number or id>`.

On failure the run stops with exit code 2, names the scene and step, saves a masked `error-<scene>.png`, and
assembles nothing. A click on a save-type control is refused unless the scene has `"readOnly": false`; ask the
user before setting that.

## 6. Deliver

Give the paths to `<name>.mp4`, `<name>.srt`, `<name>-talk-track.md` and the contact sheets, with the length and
anything that was estimated rather than synced (the run summary lists it).

## Rules

- Dev, QA, staging or local only. Never add a production host to `ALLOWED_HOSTS`.
- Never put credentials in a storyboard, a command line or your reply. Use `${NAME}` placeholders from `.env`.
- Do not set `DEBUG=pw:api`: Playwright then logs typed values, passwords included.
- Recordings are read-only by default. Changing data needs the user's approval and test data.
