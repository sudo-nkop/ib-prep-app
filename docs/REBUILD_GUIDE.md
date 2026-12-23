# IB Diploma Prep: Full Teardown and Rebuild Guide

> Written from the code on branch `claude/quirky-knuth-YHPyS` (commit `b21c466`, PR #3).
> Covers what the app does, how every part works, what is broken, and how to rebuild it properly.

---

## Contents

1. [What the app is](#1-what-the-app-is)
2. [Current state at a glance](#2-current-state-at-a-glance)
3. [Repository map](#3-repository-map)
4. [Architecture](#4-architecture)
5. [Data model](#5-data-model)
6. [Screens and user flows](#6-screens-and-user-flows)
7. [Quiz engine](#7-quiz-engine)
8. [Progress, mastery, streaks](#8-progress-mastery-streaks)
9. [Personalisation (profile and setup wizard)](#9-personalisation)
10. [Question import and export](#10-question-import-and-export)
11. [Design system](#11-design-system)
12. [PWA, offline and deployment](#12-pwa-offline-and-deployment)
13. [Content inventory](#13-content-inventory)
14. [Known bugs and defects](#14-known-bugs-and-defects)
15. [What the app is missing for real IB prep](#15-what-the-app-is-missing-for-real-ib-prep)
16. [Rebuild blueprint](#16-rebuild-blueprint)
17. [Migration checklist](#17-migration-checklist)
18. [Appendix: reference tables](#18-appendix-reference-tables)

---

## 1. What the app is

A mobile-first practice app for IB Diploma exams. A student picks their subjects and levels, then answers exam-style questions (multiple choice, short answer, essay prompts). MCQs are auto-marked. Written answers are self-marked against a mark scheme. The app tracks accuracy per question and per topic, counts a daily streak, and marks a question "mastered" after 3 correct answers.

Product direction agreed in this session:

- **Depth before breadth.** One excellent subject beats seven thin ones. Math AA and Physics SL are the pilot subjects. The other five stay visible as "Beta".
- **Fully client-side for now.** localStorage acts as the temporary database.
- **Later:** a home server will host a real database plus a small API (sync, accounts). The frontend stays a web app.
- **The question bank must be extendable** without editing code (JSON import today, server upload later).

---

## 2. Current state at a glance

| Area | State |
|---|---|
| Stack | Vanilla JS, one HTML file, one CSS file. No framework, no build step. |
| Size | `app.js` 2,200 lines, `styles.css` 1,461 lines, `index.html` 591 lines |
| Hosting | GitHub Pages via Actions (deploys `./www` on push to `main`) |
| Storage | `localStorage` only, 5 fixed keys plus one key per subject for imports |
| Subjects | 7 (2 "active", 5 "beta") |
| Questions | 228 total: Math AA 75, Physics SL 63, every other subject 15 |
| Math rendering | KaTeX 0.16.9 from jsDelivr, auto-render on `$…$` and `$$…$$` |
| Offline | Works at any base path (fixed, see §14.3). Shell, all question files and KaTeX are cached |
| Accounts / sync | None |
| Tests | None |
| Correctness | 4 wrong Math AA answer keys found and fixed (see §14.1); all 63 Physics questions checked, nine corrected, no wrong keys |

---

## 3. Repository map

```
ib-prep-app/
├── .github/workflows/deploy.yml   GitHub Pages deploy (uploads ./www)
├── .gitignore                     Leftover Next.js template; mostly irrelevant
├── architecture.svg               Architecture diagram (pre-rebuild)
├── logic-map.svg                  Logic/flow diagram (pre-rebuild)
├── run.sh                         `cd www && python3 -m http.server 8765`
├── data/                          ⚠ STALE. Not served. Different schema.
│   ├── subjects.json              Subject registry (Tailwind class colours, topics)
│   └── questions/*.json           Old per-subject files using options[] / correctOption
└── www/                           ← everything that is actually served
    ├── index.html                 All 8 screens as hidden <div class="screen">
    ├── app.js                     All logic
    ├── styles.css                 Design tokens + all component styles
    ├── sw.js                      Service worker
    ├── manifest.json              PWA manifest (start_url /ib-prep-app/)
    ├── icons/icon-192.png, icon-512.png
    └── data/
        ├── questions.json         Legacy monolithic bank (105 Qs). Fallback only.
        ├── index.json             ⚠ Stale duplicate manifest. Unused.
        └── questions/
            ├── index.json         Canonical manifest: subjectId → filename
            ├── maa.json
            ├── physics-sl.json
            ├── history-hl.json
            ├── history-sl.json
            ├── tok.json
            ├── english-b-hl.json
            └── spanish-a-lit.json
```

Cleanup for a rebuild: delete root `data/`, `www/data/index.json` and `www/data/questions.json`. Replace `.gitignore` with one for the real stack.

---

## 4. Architecture

### 4.1 Runtime model

```
index.html ──loads──▶ styles.css, KaTeX (CDN), app.js
                                   │
                         DOMContentLoaded → init()
                                   │
     ┌─────────────────────────────┼──────────────────────────────┐
     ▼                             ▼                              ▼
registerServiceWorker()      wireEvents()                 loadQuestions()
                                                              │
                                   fetch data/questions/index.json
                                     │ ok                     │ fail
                                     ▼                        ▼
                     fetch each ACTIVE subject file    fetch data/questions.json
                     in parallel → subjectQCache        (legacy, all subjects)
                                     │
                     merge imported (localStorage) + custom questions
                                     │
                     profile configured? ── no ──▶ setup wizard
                                     │ yes
                                     ▼
                                 home screen
```

Beta subjects are fetched lazily the first time their subject screen opens (`openSubjectScreen` → `loadSubjectQuestions`).

### 4.2 Global state (module-level `let`s in `app.js`)

| Variable | Type | Purpose |
|---|---|---|
| `allQuestions` | `Question[]` | Flat pool of every loaded question (bundled + imported + custom). Every filter runs over this. |
| `subjectQCache` | `{[subjectId]: Question[]}` | Bundled questions per subject. Presence of a key = "already loaded". |
| `questionIndex` | `{[subjectId]: filename} \| null` | Parsed manifest. `null` triggers legacy mode. |
| `screenStack` | `string[]` | Navigation history of screen ids. |
| `session` | object \| null | The running quiz (see §7). |
| `subjectState` | object | Subject screen selections: `subjectId`, `mode`, `selectedTopics: Set`, `paperFilter: null\|true\|false`. |
| `setupState` | object | Wizard: `step`, `totalSteps`, `isSettings`, `draft` profile. |
| `toastTimeout` | number | Toast auto-hide timer. |

Origin markers on question objects: `_custom: true` (single question added via form), `_imported: true` (batch import). Both are re-merged by filtering them out and concatenating again.

### 4.3 Navigation

There is no router and no URL state. Each screen is a `<div id="screen-NAME" class="screen">`. `showScreen(id)` removes `.active` from all and adds it to the target, then pushes onto `screenStack`. `goBack()` pops and re-renders `home` or `subject` if it lands there. `navigateHome()` resets the stack to `['home']`.

Consequences: browser back button does nothing useful, refresh always lands on home, nothing is deep-linkable.

### 4.4 Rendering

Imperative DOM building with `innerHTML` template strings plus `escHtml()` for user/content strings. Question prompts and mark schemes go through `textContent` and then KaTeX auto-render on the container. Workings go through `escHtml` then a regex that wraps `[M1]`-style tokens in `<span class="mark-token">`.

---

## 5. Data model

### 5.1 Subject registry (hardcoded `SUBJECTS` in `app.js`)

```js
{
  id: 'maa',                 // also the filename stem and question.subjectId
  name: 'Mathematics AA',
  group: 5,                  // IB group 0–6 (0 used for TOK)
  level: 'Both',             // 'SL' | 'HL' | 'Both'
  color: '#1d4ed8',          // tile accent, CSS var --subject-color
  status: 'active',          // 'active' | 'beta'
  topics: [ ... ]            // ⚠ declared but never read; chips come from the data
}
```

| id | name | group | level | status | colour |
|---|---|---|---|---|---|
| `maa` | Mathematics AA | 5 | Both | active | `#1d4ed8` |
| `physics-sl` | Physics SL | 4 | SL | active | `#7c3aed` |
| `history-hl` | History HL | 3 | HL | beta | `#b45309` |
| `history-sl` | History SL | 3 | SL | beta | `#d97706` |
| `tok` | Theory of Knowledge | 0 | Both | beta | `#059669` |
| `english-b-hl` | English B HL | 2 | HL | beta | `#dc2626` |
| `spanish-a-lit` | Literatura Española A | 1 | Both | beta | `#ea580c` |

Design smell: History SL and HL are separate subjects, while Math AA is one subject with a level switch. Pick one model (recommended: one subject, a `level` per question, and a level per student).

### 5.2 Question schema (as consumed by `app.js`)

```jsonc
{
  "id": "phys-sl-t2-006",            // REQUIRED, globally unique, never reuse
  "subjectId": "physics-sl",         // REQUIRED, matches SUBJECTS[].id
  "subject": "Physics SL",           // optional display copy (legacy files only)
  "topic": "Mechanics",              // REQUIRED, drives topic chips + breakdown
  "subtopic": "2.4 Momentum and impulse",   // optional (new)
  "syllabusRef": "SL 2.4",           // optional (new)
  "paper": 2,                        // 1 | 2 | 3
  "calculator": true,                // optional (new). Drives paper filter + indicator
  "level": "SL",                     // 'SL' | 'HL' | 'Both' — ⚠ never used for filtering
  "format": "ShortAnswer",           // REQUIRED: 'MCQ' | 'ShortAnswer' | 'Essay'
  "commandTerm": "determine",        // shown as a tag
  "marks": 6,                        // REQUIRED, shown as a tag
  "prompt": "A 2.0 kg trolley ...",  // REQUIRED, supports $LaTeX$
  "choices": { "A": "...", "B": "...", "C": "...", "D": "..." },  // MCQ only
  "answer": "B",                     // MCQ only, key into choices
  "markScheme": "(a) 1.0 m s^-1 [2] ...",   // shown on reveal
  "workings": "... [M1] ... [A1]"    // optional (new). Step-by-step with IB mark tokens
}
```

Notes:

- `choices` is an object keyed A–D. The stale root `data/` files use `options: [{label,text}]` + `correctOption` instead. Don't mix.
- Multi-part questions (a), (b), (c) are packed into one `prompt` string and one `markScheme` string. No structure.
- No `difficulty`, no `source`, no `version`, no `author`, no `createdAt` on bundled questions, no `tags`, no images.
- Physics uses both `"Atomic & Nuclear"` (legacy 15) and `"Atomic, Nuclear & Particle Physics"` (new 48) as topic names, so the topic chips show two near-duplicate topics.
- Math AA data uses `"Algebra & Number"`; the unused `SUBJECTS.topics` says `"Numbers & Algebra"`.

### 5.3 Manifest (`www/data/questions/index.json`)

```json
{ "maa": "maa.json", "physics-sl": "physics-sl.json", ... }
```

Paths are resolved as `data/questions/<filename>`.

### 5.4 localStorage keys

| Key | Shape | Written by |
|---|---|---|
| `ib_profile` | `{configured: bool, subjects: {[id]: {active, level, selectedWorkIds[]}}}` | setup wizard |
| `ib_progress` | `{[questionId]: {correct: n, attempts: n}}` | every answer |
| `ib_stats` | `{totalAnswered, totalCorrect, streak, lastDate: 'YYYY-MM-DD', sessionsCompleted}` | every answer / session end |
| `ib_flagged` | `string[]` of question ids | flag button |
| `ib_custom_qs` | `Question[]` (with `_custom`, `createdAt`) | "Add question" form |
| `ib_imported_<subjectId>` | `Question[]` | batch import |
| `ib_session_result` | declared, never used | — |

No schema version key, so there is no migration path when shapes change.

### 5.5 Hardcoded content tables in `app.js`

- `PRESCRIBED_TEXTS`: works list for `spanish-a-lit` (7: Lorca ×2, García Márquez ×2, Allende, Borges, Neruda) and `english-b-hl` (5: Orwell, Hosseini, Dickens, Atwood, Achebe). Each `{id, title, author}`.
- `LEVEL_SUBJECTS`: declared, never used.

### 5.6 Constants

| Constant | Value | Meaning |
|---|---|---|
| `MASTERY_THRESHOLD` | 3 | correct answers to master a question |
| `PRACTICE_LIMIT` | 15 | Qs in Practice and Mastery modes |
| `TIMED_LIMIT` | 10 | Qs in Timed mode |
| `TIMED_SECS_PER_Q` | 90 | seconds per question in Timed mode |
| Mixed practice | 20 | hardcoded in `startMixedPractice` |

---

## 6. Screens and user flows

Eight screens, all in `index.html`.

### 6.1 Setup (onboarding) — `screen-setup`

Shown on first launch (no `ib_profile` or `configured: false`). Three progress dots, Back/Next buttons.

1. **Subjects:** grid of cards, one per subject, toggle on/off. All on by default. Must keep at least one.
2. **Levels:** SL/HL chips for subjects with `level: 'Both'` (Math AA, TOK, Spanish A). Fixed-level subjects are skipped. If none apply, shows an explanatory message.
3. **Prescribed works:** only if a literature subject is active. Checklist of works per subject.

The step count is recomputed live (2 or 3) as subjects toggle. Final button says "Start!". Saves `configured: true`.

### 6.2 Settings — `screen-settings`

Same wizard rendered into a different container, opened from the ⚙️ button. Final button says "Save".

### 6.3 Home — `screen-home`

- Sticky blue top bar, title, ⚙️ settings.
- **Stats row:** total answered (`1.2k` format above 1000), overall accuracy %, day streak with 🔥.
- **Subjects grid:** one tile per active-in-profile subject. Tile shows level badge, "Beta" badge if beta (tile dimmed to 75% opacity), name, "Group N · X questions", "answered/total · accuracy%".
- **Quick actions:** "Practice All Subjects" (20 random Qs from loaded active-profile subjects), "Add Your Own Question" (→ admin), "Request Content" (→ request).

### 6.4 Subject — `screen-subject`

- Top bar: back, subject name, level badge. Coloured accent line. Meta row ("SL / HL · Group 5").
- For lit subjects: a strip listing selected works with an "Edit" link into settings.
- **Stats:** questions / attempted / accuracy.
- **Mode buttons:** Practice (≤15), Timed Paper (10 × 90 s), Endless (all), Mastery (non-mastered only, ≤15).
- **Paper filter** (only if any question in the subject has a `calculator` field): All Papers / 📵 Paper 1 (No Calc) / 🖩 Paper 2 (Calculator). For questions without `calculator`, falls back to `paper === 1` / `paper === 2`.
- **Topic chips:** "All Topics" plus one chip per distinct `topic` in the data (sorted alphabetically). Multi-select; selecting every topic collapses back to "All".
- **Start button:** label shows the count after mode limits ("Start 15 Questions"); disabled at 0.

### 6.5 Quiz — `screen-quiz`

- Header: back (confirms abort only if timed and answers exist), subject name, `n / total`, timer (Timed mode; turns amber ≤60 s, red ≤30 s), 🚩 flag.
- Progress bar.
- Calculator indicator banner (if question has `calculator`).
- Question card: tags (topic, format, command term, marks, "local" badge for custom), prompt.
- **MCQ:** A–D buttons. Click locks all, marks correct green and chosen-wrong red, reveals mark scheme, shows Next.
- **Short answer / essay:** textarea (taller for essays, optional), "Show Mark Scheme". Reveal shows mark scheme + workings, then "✓ Got it" / "✗ Missed it" self-mark. Then Next.
- Next becomes "Finish Session →" on the last question.

### 6.6 Results — `screen-results`

Subject name, mode label, duration, count of mastered questions in this session, animated conic-gradient score circle (% of answered), verdict text by band (≥90 Outstanding, ≥75 Excellent, ≥60 Good, ≥45 Needs practice, else Keep going), per-topic bars (green ≥70, amber ≥40, red below), "Practice Again" and "Back to Subjects".

### 6.7 Admin — `screen-admin`

- **Batch import panel:** file input (`.json`), result box (added / duplicates / errors, first 5 errors listed), "Export my questions" button.
- **Single question form:** subject, topic, format, marks, command term, prompt, MCQ options A–D + correct answer (shown only for MCQ), mark scheme. Saves to `ib_custom_qs` with id `custom-<timestamp>-<random>`.

### 6.8 Request — `screen-request`

Subject, request type (7 options), description. Opens a pre-filled GitHub issue URL in a new tab with label `content-request`. Requires a GitHub account.

### 6.9 Keyboard shortcuts

| Key | Where | Action |
|---|---|---|
| A / B / C / D | quiz, unanswered MCQ | choose option |
| Space / Enter | quiz, after answering | next question |
| F | quiz | toggle flag |
| Esc | any non-home screen | back (quiz back asks for confirm in timed mode) |

Ignored while focus is in an input, textarea or select.

---

## 7. Quiz engine

### 7.1 Session object

```js
session = {
  subjectId,              // or 'mixed'
  mode,                   // 'practice' | 'timed' | 'endless' | 'mastery'
  questions,              // shuffled, sliced array
  currentIdx,
  answers,                // {[qId]: {chosen: 'A'|null, correct: bool}}
  flags,                  // Set, seeded from ib_flagged
  timerSecs,              // null unless timed
  timerInterval,
  startTime,              // Date.now()
}
```

### 7.2 `startQuiz(subjectId, mode, topicFilter, paperFilter)`

1. `getQuestionsForSubject` applies, in order: subject → prescribed-works text match → topic set → paper/calculator.
2. Fisher–Yates `shuffle`.
3. Mode limits: timed = first 10 and `timerSecs = n × 90`; practice = first 15; mastery = non-mastered, first 15; endless = all.
4. Render first question; start timer if timed.

### 7.3 Marking

- MCQ: `chosen === q.answer`. One attempt per question per session.
- Written: binary self-mark. A 12-mark essay counts the same as a 1-mark MCQ in every statistic.
- Every answer writes `ib_progress[id]`, bumps `ib_stats`, and updates the streak.

### 7.4 Timer

`setInterval` every 1 s. At 0: toast "Time's up!", auto-finish after 1.2 s. Not paused when the tab is hidden; not persisted across refresh.

### 7.5 Prescribed-works filter

For lit subjects with selected works: keeps a question if its prompt + mark scheme + topic contains any selected title, or the **last word** of any selected author's name (e.g. "Lorca", "Márquez"). Falls back to all questions if nothing matches. This is fragile string matching; a rebuild should tag questions with `workIds` explicitly.

---

## 8. Progress, mastery, streaks

- **Per question:** `{correct, attempts}`. Mastered when `correct >= 3`. There is no decay: a question answered right three times in one week stays mastered forever.
- **Subject stats:** total, answered (attempts > 0), mastered count, accuracy = `sum(correct) / answered`. ⚠ This divides total correct answers by number of distinct questions attempted, so accuracy can exceed 100% once a question has been answered correctly more than once.
- **Streak:** if `lastDate` is yesterday → +1; if today → unchanged; else reset to 1. Uses `toISOString()`, which is UTC, so a student in UTC−5 studying at 9 pm local gets counted on the next UTC day.
- **Flags:** persisted, shown in quiz, but there is no "review flagged" mode anywhere. Flags are write-only.

---

## 9. Personalisation

- Profile drives which tiles show on home (`getActiveSubjects`). Unconfigured profile shows all subjects.
- ⚠ The chosen SL/HL level is stored but **never applied**. `getSubjectLevel()` exists and is never called. An SL Math student gets HL questions too.
- Prescribed works filter only applies to the two lit subjects (see §7.5).

---

## 10. Question import and export

### Import (`importQuestionsFromFile`)

1. `FileReader.readAsText` → `JSON.parse`. Must be an array.
2. Per item `validateImportQuestion`: requires `id`, `subjectId`, `topic`, `format`, `prompt`, `marks`; MCQ also needs `choices` object and `answer`.
3. Groups valid items by `subjectId`, dedupes by `id` against already-imported and bundled questions for that subject.
4. Appends to `ib_imported_<subjectId>`, re-merges into the pool, shows the summary.

Gaps: no check that `subjectId` exists in `SUBJECTS`, no check that `answer` is a key of `choices`, no check that `format` is one of the 3 allowed values, no size limit (localStorage caps at roughly 5 MB per origin), no way to delete or edit imported questions, no preview before committing.

### Export (`exportCustomQuestions`)

Concatenates every `ib_imported_*` list plus `ib_custom_qs`, downloads `ib-questions-export-YYYY-MM-DD.json`. Progress, stats, flags and profile are **not** exported, so a student cannot back up or move their actual history.

---

## 11. Design system

Dark, slate-based palette, system font stack, mobile-first, full-width.

### Tokens (`:root` in `styles.css`)

| Token | Value | Use |
|---|---|---|
| `--bg` | `#0f172a` | page |
| `--surface` | `#1e293b` | cards |
| `--surface-2` | `#243044` | raised / toast |
| `--border` / `--border-2` | `#334155` / `#475569` | lines |
| `--primary` / `--primary-dim` | `#3b82f6` / `#1d4ed8` | buttons, bars, top bar |
| `--correct` / `--wrong` / `--warn` | `#22c55e` / `#ef4444` / `#f59e0b` | feedback |
| `--text` / `--text-muted` / `--text-dim` | `#f1f5f9` / `#94a3b8` / `#64748b` | type |
| `--gap-xs…xl` | 4 / 8 / 16 / 24 / 32 px | spacing |
| `--radius-sm` / `--radius` / `--radius-lg` | 6 / 12 / 20 px | corners |
| `--transition` | `0.18s ease` | hovers |

Components: sticky top bar, stat cards (gold numbers), subject tiles with `--subject-color` accent, chips (topic/paper/level), mode buttons (icon + label + description), option buttons with correct/wrong states, mark-scheme box (hidden until `.visible`), self-mark buttons, conic-gradient score circle, topic bars, forms, toasts, beta badge, calculator banners, mark tokens (monospace blue pills), import panel.

Issues: no light theme, `color-mix()` in calc banners needs a recent browser, many inline `style=""` attributes in HTML and JS-built strings, emoji used as icons (render differently per OS), no focus-visible styling audit, no reduced-motion handling.

---

## 12. PWA, offline and deployment

- **Manifest:** standalone, portrait, `start_url: ./` and `scope: ./` (relative, so it works on Pages and a home server), theme `#3b82f6`, background `#0f172a`, two maskable icons.
- **Service worker (`sw.js`, cache `ib-prep-v2`):** resolves every URL against its own location. Install precaches the shell, every file listed in `data/questions/index.json`, and the 3 KaTeX files (data and KaTeX best-effort). Strategies: navigations network-first with cached `index.html` fallback; same-origin `.json` network-first; other same-origin files stale-while-revalidate; jsDelivr cache-first. Old `ib-prep-*` caches are deleted on activate.
- **Deploy:** `.github/workflows/deploy.yml` uploads `./www` to Pages on push to `main` or manual dispatch. Live URL pattern: `https://<user>.github.io/ib-prep-app/`.
- **Local dev:** `./run.sh` (Python on port 8765) or VS Code Live Server on `www/index.html`. Opening the HTML via `file://` fails because `fetch` of the JSON is blocked.

---

## 13. Content inventory

| Subject | Qs | MCQ / SA / Essay | Topics present in data | New fields |
|---|---|---|---|---|
| Physics SL | 63 | 37 / 21 / 5 | Measurements & Uncertainties 6, Mechanics 14, Thermal 9, Waves 9, E&M 10, Circular Motion & Gravitation 6, Atomic Nuclear & Particle 6, *Atomic & Nuclear 3 (legacy name)* | 48 of 63 have `subtopic`, `syllabusRef`, `calculator`, `workings` |
| Math AA | 75 | 28 / 35 / 12 | Functions 15, Calculus 16, Algebra & Number 15, Stats & Prob 15, Geometry & Trig 14 | 60 of 75 have `subtopic`, `syllabusRef`, `calculator`, `workings` |
| History HL | 15 | 6 / 5 / 4 | Rights and Protest 8, Move to Global War 7 | none |
| History SL | 15 | 6 / 5 / 4 | same two topics, different questions | none |
| TOK | 15 | 0 / 6 / 9 | 5 themes | none |
| English B HL | 15 | 5 / 7 / 3 | Text Analysis, Literary Works, Written Production, Visual Stimulus | none |
| Spanish A Lit | 15 | 4 / 8 / 3 | 6 topics | none |

Physics SL is organised on the **old (2016) syllabus** numbering (Topics 1–8). The current IB Physics guide (first assessment 2025) is organised into themes A–E (Space, time and motion; The particulate nature of matter; Wave behaviour; Fields; Nuclear and quantum physics). A rebuild should re-tag physics to the current guide. Verify the theme list and sub-topic codes against the official subject guide before re-tagging.

---

## 14. Known bugs and defects

Ordered by how much they hurt a student.

### 14.1 Wrong answer keys in Math AA (fixed)

The `answer` field disagreed with the mark scheme's own working, so students who answered correctly were marked wrong. Fixed in both `www/data/questions/maa.json` and the legacy `www/data/questions.json`, with the mark schemes rewritten. A scan of every MCQ found no other case where the mark scheme's leading letter disagrees with `answer`.

| id | Was | Now | Why |
|---|---|---|---|
| `maa-001` | B (10) | **A (9)** | g(2)=3, f(3)=9 |
| `maa-004` | A (2) | **B (3)** | 145 = 5(2+9d) → d = 3 |
| `maa-006` | C (−4) | **A (−8)** | 2 − 4 − 6 = −8 |
| `maa-008` | B (80) | **A (40)** | C(5,3)·2²=40 |

All 63 Physics questions were later solved independently: no wrong keys, nine other corrections (rounding, missing or contradictory data, one MCQ with two defensible answers). **Lesson for the rebuild:** an automated check that recomputes numeric MCQ answers, plus a human review step before any question goes live.

### 14.2 Logic bugs

| # | Bug | Where | Effect |
|---|---|---|---|
| 1 | SL/HL level never filters questions | `getSubjectLevel` unused; `getQuestionsForSubject` ignores `level` | SL students get HL content |
| 2 | Accuracy can exceed 100% | `getSubjectStats`: `correctTotal / answered` | misleading stats |
| 3 | "Practice Again" drops the paper filter | `app.js` ~line 1731 calls `startQuiz` with 3 args | repeat session ignores Paper 1/2 choice |
| 4 | Mixed practice ignores beta subjects not yet opened | beta files load lazily; `startMixedPractice` reads `allQuestions` | "Practice All" silently excludes subjects |
| 5 | Beta tiles show "0 questions" until opened | same lazy-load cause | looks empty/broken |
| 6 | Mastery mode label missing on results | `modeLabels` has no `mastery` key | shows raw "mastery" |
| 7 | Streak uses UTC dates | `todayISO()` uses `toISOString()` | streak breaks for non-UTC users |
| 8 | Written answers are binary | `handleSelfMark` | 12-mark essay = 1-mark MCQ |
| 9 | Timer keeps running while hidden, lost on refresh | `startSessionTimer` | unfair timing |
| 10 | Flags can be set but never reviewed | no flagged mode | dead feature |
| 11 | Duplicate physics topic chip | data uses two names | confusing filter |
| 12 | `SUBJECTS.topics` unused and out of sync with data | registry vs data | two sources of truth |

### 14.3 Offline / PWA bugs (fixed)

- Was: `sw.js` precached `/index.html` etc. with absolute paths. Under `/ib-prep-app/` those 404'd, `cache.addAll` rejected, and the worker never installed. Now: paths resolve against the worker's location.
- Was: per-subject question files were cache-first, so new questions never reached returning users. Now: all `.json` is network-first with cache fallback.
- Was: `app.js`/`styles.css` stuck behind cache-first with a never-bumped cache name. Now: stale-while-revalidate, so updates show on the next load. KaTeX fonts are cached at runtime the first time a page with maths loads online; bundling KaTeX locally (§16.6) would make that guaranteed.

### 14.4 Dead code and leftovers

`LEVEL_SUBJECTS`, `getSubjectLevel`, `getMasteryLevel`, `STORAGE_KEYS.SESSION_RESULT`, `SUBJECTS[].topics`, root `data/`, `www/data/index.json`, `www/data/questions.json` (only used if the manifest fetch fails), Next.js `.gitignore`.

### 14.5 Data-safety risks

- All progress lives in one browser's localStorage. Clearing site data, switching browser, or iOS evicting storage after weeks of non-use wipes everything. No backup/export of progress.
- No storage version → any shape change will break or silently reset old data.
- Imports can exhaust the ~5 MB quota; `saveStore` swallows the error with a console warning, so the user thinks the import worked.

---

## 15. What the app is missing for real IB prep

### 15.1 Exam-structure fidelity

IB papers are not "10 random questions at 90 s each". A good simulator mirrors real papers. Reference structures to model (confirm every figure against the current subject guide; they change between syllabus cycles):

**Math AA (current guide, first assessed 2021)**

| Paper | Level | Time | Marks | Calculator | Shape |
|---|---|---|---|---|---|
| 1 | SL | 90 min | 80 | No | Section A short + Section B long |
| 2 | SL | 90 min | 80 | Yes | Section A short + Section B long |
| 1 | HL | 120 min | 110 | No | Section A + B |
| 2 | HL | 120 min | 110 | Yes | Section A + B |
| 3 | HL | 60 min | 55 | Yes | 2 extended problem-solving questions |

**Physics (current guide, first assessed 2025)** — Paper 1 = 1A (MCQ) + 1B (data-based); Paper 2 = structured questions. SL and HL differ in MCQ count and duration. Check exact counts, durations and calculator rules in the guide before encoding them.

### 15.2 Missing features, ranked

1. **Structured multi-part questions** with per-part marks, so a student can score 4/7 instead of "got it / missed it".
2. **Partial-credit self-marking** against itemised mark-scheme points (tick each M1/A1 they earned).
3. **Real paper simulation**: build a paper to the right total marks and time, then report a predicted 1–7 grade using approximate grade boundaries.
4. **Spaced repetition** (SM-2 or FSRS) instead of "3 correct = mastered forever".
5. **Level filtering** (SL vs HL) that actually works.
6. **Syllabus coverage map**: every sub-topic coloured by mastered / weak / unseen.
7. **Review flagged / review mistakes** modes.
8. **Command-term glossary** (the 30-ish official IB command terms with definitions), tappable from the tag.
9. **Formula booklet** viewer per subject (Math AA and Physics both have official data booklets students use in the exam).
10. **Images and diagrams** in questions (graphs, circuits, force diagrams). Physics without diagrams is very limited.
11. **Progress backup**: export/import of the whole profile, then server sync.
12. **Search** across the bank, and **teacher/author tooling** to write, preview and review questions.
13. **Accounts** (later, with the home server).
14. **Analytics**: accuracy trend over time, time per question, weakest sub-topics, by command term.

---

## 16. Rebuild blueprint

### 16.1 Principles

- **Content is the product.** Treat the question bank like code: schema-validated, reviewed, versioned, tested.
- **One subject at a time to a quality bar** (for example: ≥ 150 reviewed questions covering every sub-topic, worked solutions on all of them, diagrams where needed) before it leaves Beta.
- **Local-first.** Work fully offline; sync when the server exists. Never lose a student's history.
- **Keep it boring.** A small, typed codebase with tests beats a clever one.

### 16.2 Recommended stack

| Concern | Choice | Why |
|---|---|---|
| Language | TypeScript | the schema and state shapes are already complex enough to need types |
| UI | Svelte/SvelteKit (static adapter) or React + Vite | components instead of 2,000-line imperative file; both output a static site |
| Routing | framework router with real URLs | back button, refresh, deep links (`/maa/topic/calculus`) |
| Styling | CSS variables kept from today + component-scoped CSS (or Tailwind) | keep the existing palette; add a light theme |
| Local DB | IndexedDB via **Dexie** | indexed queries, no 5 MB cap, versioned migrations built in |
| Math | KaTeX, bundled locally (not CDN) | works offline |
| Schema validation | **Zod** (or JSON Schema + Ajv) | one schema used by the app, the importer and CI |
| PWA | `vite-plugin-pwa` (Workbox) | correct base path, precache manifest with hashed files, auto update prompt |
| Tests | Vitest (logic) + Playwright (flows) | |
| Content CI | GitHub Action that validates every question file and re-checks numeric MCQs | stops §14.1 from recurring |
| Later backend | small API (Node/Fastify or Python/FastAPI) + **PostgreSQL** (or SQLite to start) on the home server | sync + accounts; frontend stays static |

If staying framework-free is a hard requirement, the same plan works with ES modules and no bundler, but still adopt IndexedDB, real URLs (hash routing), a schema file and tests.

### 16.3 Proposed folder layout

```
ib-prep/
├── content/                        ← question bank lives outside the app code
│   ├── schema/question.schema.json
│   ├── subjects/
│   │   ├── maa/
│   │   │   ├── subject.json        syllabus tree, papers, boundaries, booklet link
│   │   │   ├── questions/
│   │   │   │   ├── 1-number-algebra.json
│   │   │   │   ├── 2-functions.json
│   │   │   │   └── ...
│   │   │   └── assets/             diagrams (SVG preferred)
│   │   └── physics/ ...
│   └── command-terms.json
├── scripts/
│   ├── validate-content.ts         schema + cross-reference checks
│   ├── check-numeric-answers.ts    recompute answers where a formula is given
│   └── build-content.ts            emits per-subject bundles + manifest with hashes
├── src/
│   ├── lib/
│   │   ├── db/                     Dexie schema + migrations
│   │   ├── content/                loaders, manifest, caching
│   │   ├── engine/                 session builder, paper builder, marking
│   │   ├── srs/                    spaced-repetition scheduler
│   │   ├── stats/                  aggregations
│   │   └── sync/                   (later) push/pull with server
│   ├── routes/                     home, subject, topic, quiz, results, review, settings, admin
│   └── components/
├── tests/
└── .github/workflows/{ci,deploy}.yml
```

### 16.4 Data model v2

**Subject (`content/subjects/maa/subject.json`)**

```jsonc
{
  "id": "maa",
  "name": "Mathematics: Analysis and Approaches",
  "group": 5,
  "levels": ["SL", "HL"],
  "status": "active",                       // active | beta | hidden
  "guideVersion": "2019 guide, first assessment 2021",
  "syllabus": [
    { "code": "1", "title": "Number and algebra", "children": [
      { "code": "1.1", "title": "Scientific notation", "level": "SL" },
      { "code": "1.2", "title": "Arithmetic sequences and series", "level": "SL" }
    ]}
  ],
  "papers": [
    { "id": "P1", "level": "SL", "minutes": 90, "marks": 80, "calculator": false },
    { "id": "P2", "level": "SL", "minutes": 90, "marks": 80, "calculator": true }
  ],
  "gradeBoundaries": { "SL": [ /* approx % cut-offs for 1..7 */ ] },
  "dataBooklet": "assets/formula-booklet.pdf"
}
```

**Question**

```jsonc
{
  "id": "maa.1.2.0007",                     // stable, namespaced; never reused
  "version": 2,                             // bump on any content edit
  "status": "live",                         // draft | review | live | retired
  "subjectId": "maa",
  "syllabus": ["1.2"],                      // codes from subject.json (can be several)
  "level": "SL",                            // SL | HL (HL means HL-only)
  "paper": "P1",
  "calculator": false,
  "difficulty": 2,                          // 1–5
  "commandTerms": ["find"],
  "source": { "type": "original", "author": "…" },
  "stem": "An arithmetic sequence has $u_1 = 1$ …",   // shared context for all parts
  "assets": [{ "src": "assets/1-2-0007.svg", "alt": "…" }],
  "parts": [
    {
      "label": "a",
      "format": "mcq",                      // mcq | numeric | short | extended
      "prompt": "Find the common difference.",
      "marks": 1,
      "choices": [ {"key":"A","text":"2"}, {"key":"B","text":"3"}, … ],
      "answer": "B",
      "numeric": { "value": 3, "tolerance": 0 },        // for check scripts / auto-mark
      "markScheme": [
        { "code": "M1", "text": "uses $S_n = \\tfrac n2(2a+(n-1)d)$" },
        { "code": "A1", "text": "$d = 3$" }
      ],
      "solution": "Full worked solution in Markdown + LaTeX"
    }
  ],
  "tags": ["sequences"]
}
```

Why: per-part marks enable partial credit, `syllabus` codes drive the coverage map, `version` lets progress survive edits, `status` enables a review workflow, `numeric` lets CI recompute answers.

**Local DB (Dexie) tables**

```
profile      { id:'me', subjects:[{id, level, works[]}], settings, schemaVersion }
attempts     ++id, questionId, questionVersion, partLabel, startedAt, durationMs,
             marksAwarded, marksAvailable, mode, sessionId, synced
srs          questionId, due, stability, difficulty, reps, lapses, lastReview
sessions     id, subjectId, mode, paperId, startedAt, endedAt, questionIds[], score
flags        questionId, createdAt, note
customQs     id, ...Question            (user-authored)
outbox       ++id, type, payload, createdAt   (for later sync)
```

Store raw **attempts**, not just counters. Every statistic (accuracy, streak, trends, mastery) is then a query, and fixing a stats bug fixes history too.

### 16.5 Core logic to re-specify

- **Accuracy** = `sum(marksAwarded) / sum(marksAvailable)` over attempts.
- **Streak** computed from local calendar dates of attempts (`Intl.DateTimeFormat` with the user's time zone).
- **Mastery** from the SRS state (for example: stability above a threshold), not a fixed 3.
- **Session builder** inputs: subject, level, syllabus codes, paper, calculator, mode, size; always respects the student's level.
- **Paper builder:** pick questions until the paper's mark total is reached with a spread across syllabus areas; time limit from `subject.papers`. Report predicted grade from boundaries.
- **Self-marking UI:** list each mark-scheme point with a checkbox; score = ticked marks.
- **Timer:** store `deadline = startedAt + minutes`; derive remaining time from the clock so refresh/backgrounding can't cheat or break it. Persist the in-progress session to IndexedDB.

### 16.6 PWA done right

- Use the framework's base path config (`/ib-prep-app/` on Pages, `/` on the home server).
- Precache the hashed app shell; runtime-cache content bundles with **stale-while-revalidate** and a content version in the manifest so updates arrive.
- Show an "Update available — reload" prompt when a new service worker is waiting.
- Bundle KaTeX fonts locally.

### 16.7 Content pipeline

1. Author writes/edits JSON (or a small authoring UI that outputs JSON) with `status: "draft"`.
2. PR → CI runs schema validation, cross-reference checks (syllabus codes exist, `answer` ∈ choices, marks add up across parts and match mark-scheme points), numeric recomputation, duplicate-id check, LaTeX parse check (render each string with KaTeX in Node and fail on errors).
3. Human review → set `status: "live"`.
4. `build-content` emits `subjects/<id>.<hash>.json` + `manifest.json`.
5. In-app import keeps working for personal questions, validated with the **same** schema.

### 16.8 Backend (phase 2, home server)

Minimal API surface:

```
POST /auth/magic-link            or simple username + password
GET  /content/manifest           optional: serve content from server instead of static
POST /sync/push   { attempts[], srs[], flags[], customQs[], cursor }
GET  /sync/pull?since=cursor
POST /admin/questions            upload JSON batch (validated with shared schema)
```

Sync model: append-only attempts (idempotent by client-generated UUID), last-write-wins for profile/flags/SRS rows with `updatedAt`. Keep the outbox table from day one so turning on sync is additive.

Home-server hosting notes: put it behind a reverse proxy (Caddy gives automatic HTTPS), never expose the database port, back up the database nightly off the machine, and use a tunnel (e.g. Cloudflare Tunnel or Tailscale) instead of opening router ports.

### 16.9 Build order

| Phase | Deliverable | Done when |
|---|---|---|
| 0 | ~~Fix §14.1 answer keys in the current app~~ | done |
| 1 | New repo skeleton: TS, router, Dexie, Zod schema, CI, PWA with correct base path | empty app installs and works offline on Pages |
| 2 | Content pipeline + Math AA SL syllabus tree + migrate existing questions to v2 | CI green on all content |
| 3 | Practice flow: subject → filters → quiz → results with multi-part + partial credit | parity with today minus bugs |
| 4 | Stats from attempts, coverage map, review mistakes/flagged | |
| 5 | SRS scheduler + "Today's review" on home | |
| 6 | Paper simulation with real timings and predicted grade | |
| 7 | Grow Math AA to the quality bar; then Physics re-tagged to the current guide, with diagrams | Math AA leaves Beta |
| 8 | Backend + sync on home server | progress survives a new device |
| 9 | Next subject | |

---

## 17. Migration checklist

- [x] Fix `maa-001`, `maa-004`, `maa-006`, `maa-008` answer keys and clean their mark schemes.
- [ ] Audit the 15 legacy Physics questions the same way.
- [ ] Merge physics topic names (`Atomic & Nuclear` → one name).
- [ ] Write a one-off script converting v1 questions → v2 (`choices` object → array, `prompt` → `stem` + `parts`, `topic` → `syllabus` codes, keep `id` mapping table).
- [ ] Write a localStorage → IndexedDB migrator: `ib_progress` counters become synthetic attempts (mark them `legacy: true`), `ib_flagged` → `flags`, `ib_custom_qs` + `ib_imported_*` → `customQs`, `ib_profile` → `profile`.
- [ ] Ship the migrator in the new app so existing students keep history.
- [ ] Delete root `data/`, `www/data/index.json`, `www/data/questions.json`.
- [ ] Replace hand-written `sw.js` with Workbox config in the new stack (current `sw.js` is fixed and fine until then).
- [ ] Add a "Back up my progress" export before doing anything destructive.

---

## 18. Appendix: reference tables

### 18.1 Function index of the current `app.js`

| Group | Functions |
|---|---|
| Storage | `loadStore`, `saveStore` |
| Progress | `getProgress`, `saveProgress`, `getQuestionRecord`, `recordQuestionAnswer`, `isMastered`, `getMasteryLevel` (unused) |
| Stats / streak | `getStats`, `saveStats`, `recordGlobalAnswer`, `recordSessionCompleted`, `todayISO`, `yesterdayISO`, `updateStreak`, `ensureStreakUpdated` |
| Flags | `getFlagged`, `saveFlagged`, `toggleFlagged` |
| Custom / imported | `getCustomQuestions`, `saveCustomQuestions`, `addCustomQuestion`, `getImportedQuestions`, `saveImportedQuestions`, `mergeImportedIntoPool`, `mergeCustomIntoPool` |
| Loading | `loadQuestionIndex`, `loadSubjectQuestions`, `loadAllSubjectQuestions`, `loadQuestions`, `showDataLoadError` |
| Queries | `getSubjectById`, `getQuestionsForSubject`, `getTopicsForSubject`, `getSubjectStats` |
| Navigation | `showScreen`, `goBack`, `navigateHome` |
| Home | `renderHome`, `buildSubjectTile` |
| Subject | `openSubjectScreen`, `renderSubjectScreen`, `renderWorksInfo`, `renderPaperChips`, `renderTopicChips`, `updateStartButton` |
| Quiz | `startQuiz`, `startMixedPractice`, `renderQuizQuestion`, `renderCalcIndicator`, `renderQuestionMeta`, `renderMCQOptions`, `renderShortAnswerSection`, `handleMCQChoice`, `handleShowAnswer`, `handleSelfMark`, `revealMarkScheme`, `formatWorkings`, `showNextButton`, `restoreAnsweredState`, `nextQuestion`, `finishSession`, `abortSession` |
| Timer | `startSessionTimer`, `renderTimerDisplay` |
| Results | `renderResultsScreen`, `getVerdict`, `renderTopicBreakdown` |
| Admin | `renderAdminScreen`, `validateImportQuestion`, `importQuestionsFromFile`, `exportCustomQuestions`, `showImportResult`, `resetImportResult`, `updateAdminMCQVisibility`, `submitAdminForm`, `highlightInvalid`, `showAdminToast`, `hideAdminToast` |
| Request | `renderRequestScreen`, `openGithubIssue` |
| Utils | `renderMath`, `showToast`, `escHtml`, `escAttr`, `shuffle`, `formatNumber`, `formatDuration` |
| Wiring | `wireEvents`, `handleKeydown` |
| Profile | `loadProfile`, `saveProfile`, `getDefaultProfile`, `getActiveSubjects`, `getSubjectLevel` (unused), `getSelectedWorks` |
| Wizard | `openSetup`, `computeSetupSteps`, `setDots`, `renderSetupStep`, `renderSettingsStep`, `renderSubjectSelectionStep`, `renderLevelStep`, `renderWorksStep`, `setupNext`, `setupBack`, `finishSetup` |
| Boot | `registerServiceWorker`, `init` |

### 18.2 IB mark-scheme codes (used in `workings`)

| Code | Meaning |
|---|---|
| M | Method mark: correct method applied |
| A | Accuracy/answer mark: usually depends on the preceding M |
| R | Reasoning mark: clear justification |
| N | Marks for a correct answer with no working shown |
| AG | Answer given in the question: no marks for writing it |
| FT | Follow-through: credit for correct work using an earlier wrong value |

The current regex in `formatWorkings` matches `[` + 1–3 characters from `MARAGCFTNacmnftg0-9` + `]`. In v2, store mark points as structured `{code, text}` objects instead of parsing prose.

### 18.3 Where to verify syllabus facts

Paper timings, mark totals, calculator rules, syllabus codes, grade boundaries and command-term definitions all come from the official IB subject guides and the IB's published assessment information. They change between syllabus cycles, so the rebuild should store them in `subject.json` (data, not code) and cite the guide version there.
