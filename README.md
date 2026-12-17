# Demo video skill: storyboard reference

A storyboard is one JSON file. `npm run demo -- <storyboard.json>` turns it into:

| File | What |
|---|---|
| `<name>.mp4` | 1600x900, H.264 25 fps, AAC, loudness-normalised |
| `<name>.srt` | Subtitles, same text as the on-screen captions |
| `<name>-talk-track.md` | Time, tag and words of every line |
| `<name>-timeline.json` | Start and end of every line, and how it was placed |
| `sheets/sheet_NN.png` | One frame per line, 3 x 3 per page, for review |

Setup: `setup.md`. How Claude uses it: `SKILL.md`.

## Command

```
npm run demo -- <storyboard.json> [options]
  --out <dir>        output folder (default out/<storyboard name>)
  --name <name>      output file name
  --check            validate only
  --fast             silent preview with short waits (checks selectors quickly)
  --scene <n|id,..>  re-record these scenes even if the storyboard did not change
  --fresh            re-record everything
  --voice <name>     af_heart (default, US), af_bella (US), bf_emma (UK)
  --speed <x>        voice speed, default 1.0
  --serve <dir>      serve a local folder as ${APP_URL} (used by the example)
  --no-sheets        skip contact sheets
npm run doctor       check the setup
npm run discover -- <url> [--story <storyboard.json>]   masked screenshot + element list
```

The run stops at the first problem (exit code 2), names the scene and step, and assembles nothing. Each scene is a
separate segment: cards and screenshots are rendered as stills and timed exactly; browser scenes are recorded, and
each voice line is placed by a marker the recorder draws in a strip below the page (cropped out of the video). A
scene is reused until its storyboard entry, its narration or its voice changes. The app changing does not count, so
use `--scene` after a deploy.

## Top level

| Key | Required | What |
|---|---|---|
| `title` | no | Used in the talk track |
| `meta` | no | One line under the talk-track title |
| `narration` | yes | The lines, in any order |
| `scenes` | yes | What is shown, in order |
| `login` | for app scenes | How to sign in, or `"none"` |
| `privacy` | no | Extra redaction |
| `pronounce` | no | `{"Kubectl": "cube control"}`: word fixes for every line (shared ones: `pronunciations.json`) |

## Narration lines

| Key | Required | What |
|---|---|---|
| `id` | yes | Letters, digits, `-`, `_`; unique |
| `text` | yes | The subtitle, max 200 characters; also what is spoken |
| `tag` | no | Amber badge before the subtitle, e.g. a ticket ID. Not spoken |
| `speak` | no | Say this instead of `text` |

Voice clips are cached by their text, so only new or edited lines are generated again.

## Scenes

**`card`**: a title or summary slide.
`kicker`, `title`, `sub`, `bullets` (strings, or `[tag, text, status]`; a status of Ready, Done or Pass shows green),
`image` (PNG/JPG path relative to the storyboard; shown beside the bullets or alone), `say` (one id or a list),
`holdMs` (minimum length, default 2500), `compact`.

**`screenshot`**: a still of the app with captions over it.
`url`, `waitFor`, `waitMs`, `viewport`, `prepare` (steps run before the capture: click, type, highlight, spotlight,
zoom; no `say` or `hold`), `say` (one id or a list), `holdMs`.

**`browser`**: a live recording.
`url` (required; each scene starts from its own URL), `waitMs` (after load, default 2000), `viewport`
(`{"width", "height"}`, scaled to fit the video), `readOnly` (default true), `steps`.

Every scene can have an `id`, used by `--scene` and in messages.

## Browser steps

One step can combine several keys. They run in this order: `say`, `waitFor`, `click`, `hover`, `type`,
`highlight`, `spotlight`, `zoom`, `scroll`, `pause`, `hold`, `goto`, `eval`, `caption`, then the clean-ups
`clearHighlight`, `clearSpotlight`, `zoomOut`, `hideCaptions`. So `{"hold": 800, "zoomOut": true}` holds first.

| Key | Example | What |
|---|---|---|
| `say` | `"s1"` | Show the subtitle and play the line; the next `say` waits for it to finish |
| `waitFor` | `"#grid"` | Wait until visible (`timeout`, default 30000 ms); fails the run if it never appears |
| `click` | `"button:has-text('Filter')"` | Move the cursor there and click |
| `hover` | `".metric"` | Move the cursor there (hover effects show) |
| `type` | `"#search"` + `"text": "smith"` | Click the field and type one key at a time. `delay` ms per key (default 140), `clear` (default true), `enter` |
| `highlight` | `".widget"` | Outline every match. `color` (default `#ff2d55`) |
| `spotlight` | `"#filters"` | Dim everything except the match. `padding` (default 12), `dim` 0.2 to 0.9 (default 0.6) |
| `zoom` | `"#results"` | Zoom the page onto the first match. `scale` 1.1 to 4 (default 1.8; reduced so the target always fits), `ms` (default 800) |
| `scroll` | `"#footer"` | Scroll into view |
| `pause` | `500` | Wait this many ms |
| `hold` | `1500` | Wait until the current line finishes, and at least this many ms |
| `goto` | `"${APP_URL}/reports"` | Open another page (`waitMs` after load) |
| `eval` | `"window.scrollTo(0, 0)"` | Run JavaScript; only with `"readOnly": false` |
| `caption` | `{"text": "...", "tag": "", "ms": 3000}` | A subtitle with no voice |
| `clearHighlight`, `clearSpotlight`, `zoomOut`, `hideCaptions` | `true` | Undo the matching action (`zoomOut` takes `ms`) |

Selectors are Playwright selectors: CSS, `text="Save"`, `button:has-text("Filter")`, `role=button[name="Save"]`.
Highlights, spotlights and zooms follow the element as the page moves.

**Read-only.** In a read-only scene (the default), a click on anything whose text, label, id or name says save,
submit, delete, remove, update, confirm, send, post, publish, approve, pay, create, upload, import, archive,
finalize, void or e-sign, or on a form's submit button, stops the run. `eval` needs `"readOnly": false` too. This
is a guard, not a sandbox: an app that saves on an innocent-looking click will still save, so record on test data.

## Login

```json
"login": {
  "url": "${APP_URL}/login",
  "steps": [
    {"fill": "#username", "value": "${APP_USERNAME}"},
    {"fill": "#password", "value": "${APP_PASSWORD}", "secret": true},
    {"click": "button[type=submit]"}
  ],
  "success": "nav .user-menu"
}
```

Step keys: `fill` + `value` (+ `secret`), `click`, `press` (a key such as `Enter`), `waitFor`, `pause`, `goto`,
`timeout`. Login runs once, off camera, and must reach the `success` selector or the run stops. Password fields
must take their value from `.env`. Use `"login": "none"` for apps without login, or set `STATE_FILE` in `.env` for
SSO/MFA.

## Privacy

Every recorded frame has solid boxes over email addresses, phone numbers, SSNs, `APP_USERNAME` and any value in
`MASK_TEXT` (`.env`). Matching covers page text, form values, open shadow roots and frames, and tooltip text is
cleared. The page stays hidden until the first pass is done, and boxes are recomputed on every change, scroll and
animation frame.

```json
"privacy": {
  "maskDates": true,
  "maskSelectors": [".patient-name", "td.chart-number"],
  "maskText": ["Jane Example"],
  "maskPatterns": ["\\bMRN\\d{6}\\b"]
}
```

Closed shadow roots cannot be read, so cover them with `maskSelectors`. Always review the contact sheets.

Hosts: every page and frame navigation is checked against `ALLOWED_HOSTS`. A main-page navigation anywhere else
stops the run; a frame from another host is blocked and stays blank.
