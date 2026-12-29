# Crafterm — Complete Feature Reference

The **exhaustive inventory of every feature and behavior** in Crafterm. Each entry is an
*action → expected result* pair, so this doubles as the behavior contract: a change that
breaks a **Verify** line here is a regression.

- **Stack:** Electron 33 + xterm.js + node-pty + **Monaco** (SQL + code editor) +
  better-sqlite3/pg/mysql2. TypeScript throughout; the renderer is **gea** `.tsx`
  components (no React).
- This document describes **behavior only** — it names no source files or line numbers, so
  it stays true as the code moves. For how the code is organised, read
  [`views-architecture.md`](views-architecture.md) and `CLAUDE.md`.

---

## 1. Architecture Overview

```
   RENDERER (Chromium)                MAIN (Node.js)              OS
   ┌───────────────────────┐      ┌──────────────────┐
   │ xterm.js / Monaco     │      │ node-pty         │
   │  keypress  ───────────┼─IPC─>│ pty.write() ─────┼──> zsh
   │  screen    <──────────┼─IPC──┤ pty.onData() <───┼─── zsh output
   └───────────────────────┘      └──────────────────┘
```

Three process-level layers:

- **Renderer / view** — the UI. Never touches Node or Electron directly; every OS-backed
  call goes through a typed service client.
- **IPC / services** — one domain per folder (pty, git, claude, db, docker, pr, fs, …),
  each with a main-side handler, a renderer-side client, and shared types, all registered in
  a single typed channel registry, so a channel or payload drift fails at compile time.
- **Main / model** — everything that touches the OS: node-pty, the filesystem, the
  `git` / `gh` / `docker` CLIs, windows, native notifications.

- The renderer never touches the shell — it renders. Main spawns `zsh` via node-pty and
  pipes bytes over IPC. A context-isolated preload bridge (`window.crafterm`) is the only
  crossing point, and only the service clients call it.
- A terminal session's screen is a **split tree** (`LayoutNode`); the sidebar is a separate
  **folder tree** of sessions/folders/projects/worktrees, persisted across restarts.

---

## 2. Terminal & Panes

### Terminal lifecycle & xterm
- **xterm instantiation** — Terminal per pane (cursorBlink, allowProposedApi, theme). **Verify:** new pane → terminal renders, cursor blinks.
- **FitAddon mount** — auto-fit to container; `xterm.open()` mounts. **Verify:** resize pane → terminal reformats.
- **ResizeObserver → PTY resize** — fit + push cols/rows via `crafterm.resize()`. **Verify:** drag resizer → SIGWINCH fires.
- **Disposal on close** — clears observer, disposes xterm, removes from maps. **Verify:** close pane → PTY cleaned up.
- **Resize no-op guard** — skip SIGWINCH when cols/rows unchanged. **Verify:** tab switch → no TUI repaint flicker.

### PTY input & output
- **Input flow** — keyboard/clipboard → `crafterm.input(paneId,data)`. **Verify:** type/paste → lands in PTY.
- **Shift/Alt+Enter line break** — wraps CR in bracketed paste for TUI editors. **Verify:** Shift+Enter in Claude → newline, not submit.
- **Command buffer tracking** — accumulates typed chars and records the line on Enter. **Verify:** `echo hello`↵ → in command history.
- **Ctrl-C/Ctrl-U clears buffer** — 0x03/0x15 reset partial command. **Verify:** partial+Ctrl-C → not recorded.
- **Output streaming** — main writes PTY output → `xterm.write()`. **Verify:** run command → output realtime.

### Activity detection & idle notification
- **lastActivity timestamp** — updated on keystroke + output. **Verify:** typing resets idle timer.
- **Busy/idle state machine** — Enter sets busy; 700ms quiet fires idle check. **Verify:** `sleep 5` → notify ~700ms after output stops.
- **Long-run threshold 3s** — ignore sub-3s runs. **Verify:** `echo hi` → no notify; `sleep 3` → notify.
- **Idle notification** — a 'done' / 'question' event → OS notification + sound + alert card. **Verify:** unfocus + long cmd → native notification + sound.
- **Notify throttle 2s** — skip if lastNotify within 2s. **Verify:** two quick long cmds → one notification.
- **Unattended check** — notify only if window blurred or other pane active. **Verify:** focused on active pane → no notify.

### Claude awareness
- **Claude command detection** — word-level "claude" match flips `pane.claude`. **Verify:** `claude`↵ → detected; `echo claude` → not.
- **claudeSpawnedAt baseline** — filters session ids after spawn. **Verify:** two Claude panes same cwd → each resumes own session.
- **Session id locking** — freeze captured id vs newest-jsonl. **Verify:** restore → resumes exact session.
- **Status polling** — in-progress/question/idle from JSONL + outputTail. **Verify:** Claude working → sidebar dot reflects state.
- **Question heuristic** — regex on outputTail (yes/no, ❯, confirm?). **Verify:** Claude asks → amber "waiting"; finishes → green "done".
- **outputTail buffer** — ~1500 chars, Claude panes only. **Verify:** long session → only tail scanned.
- **Claude title sync (/rename)** — reads custom title from JSONL, retried 1s/3s. **Verify:** `/rename X` → sidebar label updates without restart.

### Status bar
- **Bottom status segment** — tracking·branch·worktree·cwd + copy-path. **Verify:** git repo → branch+worktree; copy → full path.
- **Branch checkout picker** — click branch → searchable modal. **Verify:** click branch → picker → checkout.
- **CWD ~ abbreviation** — home replaced with `~`. **Verify:** home dir → `~`.
- **Visibility toggle** — hidden when no segments. **Verify:** outside repo → hidden; cd into repo → appears.

### Pane header & menu
- **Header layout** — title, daily-task chip, ⋯ menu, × close. **Verify:** new terminal → header controls present.
- **Daily-task chip** — issue key (CRF-12) when assigned; click → detail. **Verify:** assign task → chip; click → modal.
- **⋯ pane menu** — split / git / project+app commands / SSH / bg color / pop-out. **Verify:** click ⋯ → context-aware actions.
- **Git quick-actions** — pull / commit+push / +PR / new branch+PR / stash(es) in a fresh split. **Verify:** "Pull" → split runs `git pull`.
- **Project/app command sections** — "Commands — <project/app>" when tied or cwd matches. **Verify:** terminal in project → section appears.
- **SSH menu items** — type ssh command into PTY. **Verify:** add SSH → menu item types command.
- **Background color swatches** — 8 colors + default. **Verify:** pick swatch → pane bg changes.

### Per-pane appearance
- **Theme application** — global theme + per-pane bg override. **Verify:** change theme → all panes update.
- **Per-pane bg override** — `pane.bgColor`, persisted. **Verify:** set bg → restored on restart.
- **Per-pane font size** — Cmd+/- on active pane only; Cmd+0 reset. **Verify:** Cmd++ → only active pane zooms.
- **Title lock** — manual /rename not clobbered by OSC. **Verify:** double-click rename → sticks.

### Links & navigation
- **Link detection** — http(s) + configured file extensions become xterm links. **Verify:** echo URL/path → clickable.
- **Cmd+click follow** — metaKey routes to `openLink`. **Verify:** Cmd+click URL → opens; plain click → no-op.

### Pane drag-to-rearrange
- **Drag handle (grip)** — pointer events, not HTML5 DnD (xterm-safe). **Verify:** drag grip → drop zones highlight.
- **Drop-zone detection** — nearest edge L/R/T/B. **Verify:** drag near edge → that edge highlights.
- **movePane** — restructures layout. **Verify:** drop → pane reorders.
- **5px drag threshold** — prevents accidental drags. **Verify:** click-without-move → no drag.

### Browser pane (webview)
- **Creation** — isolated `<webview>` + reload/external/title. **Verify:** open URL → browser pane with controls.
- **Reload / external / title-sync / close** — **Verify:** reload reloads; ↗ opens system browser; nav updates header.

### Doc pane (markdown)
- **Creation + render + edit toggle** — preview/textarea, Cmd+S saves (stays in edit). **Verify:** open note → renders; Edit → textarea; Cmd+S → saved.
- **External reload / notebook vs absolute IPC** — **Verify:** edit notebook → ~/.crafterm/notebooks; external md → disk.
- **Floating selection (Copy / Add to Chat)** — builds @path:start-end mention. **Verify:** select text → "Add to Chat" → @mention into Claude pane.
- **Copy path / reveal in Finder** — **Verify:** buttons copy path / open Finder.

### PR diff pane
- **Creation (gh pr diff)** — read-only unified diff, per-file. **Verify:** open PR diff → file list + content.
- **File nav prev/next + search** — Cmd+←/→, searchable dropdown. **Verify:** › next file; search "package" → jump.
- **Line selection** — click/drag/shift-click range. **Verify:** select 10-15 → highlighted.
- **Send reference** — paste `path:a-b` into target terminal; warn if none. **Verify:** + → reference pasted.
- **Inline PR comment** — textarea popover → GitHub API. **Verify:** comment → posts to PR.
- **Font zoom + reload** — Cmd+/- ; ⟳ re-fetch. **Verify:** zoom works; reload re-fetches.

### File viewer pane
- **Creation + line gutter + selection reference** — `relPath:line` rel to terminal cwd. **Verify:** open file → numbered; select → relative reference.
- **Send / reload / copy / reveal / font zoom** — **Verify:** all controls behave like diff pane.

### Code editor pane (Monaco)
- **Creation + single-pane reuse** — `openFile(path,line?)` reuses pane. **Verify:** click file → editor; click another → reuses.
- **Syntax highlight by extension** — Monaco TextMate. **Verify:**.ts → TS colors.
- **Theme picker (global)** — built-ins + monaco-themes catalog, persisted. **Verify:** change theme → all editors update + persists.
- **Dirty state + Cmd+S save** — red dot; writeText; ✓/⚠ feedback. **Verify:** edit → dot; Cmd+S → saved.
- **Floating selection (Copy / Add to Chat ⌘L)** — @path:start-end. **Verify:** select → Add to Chat → into Claude pane.
- **Go-to-line Cmd+G** — **Verify:** Cmd+G 50 → jumps to line 50.
- **Import resolution Cmd+click** — resolves././ imports via IPC → open file+line. **Verify:** Cmd+click import → opens target.
- **Semantic-error suppression** — single-file editing, no cross-file squiggles. **Verify:** no red for missing modules.
- **Font zoom Cmd+/-** — per-pane 8-28px. **Verify:** zoom works.

### Monaco setup & theming
- **Worker registration** — TS/JSON/CSS/HTML workers via Vite `?worker`. **Verify:**.ts IntelliSense;.json validation.
- **Built-in + external themes** — PALETTES + monaco-themes lazy-loaded. **Verify:** picker lists built-ins + 100+ VSCode themes.
- **CSS-var color resolution** — editor colors from `var(--x)`. **Verify:** change theme var → editor updates.

### Pop-out windows
- **Bootstrap (?id=paneId) + adoptPane** — output routed to pop-out. **Verify:** pop out → output streams to window.
- **Pop-out terminal + Shift+Enter + close confirm** — **Verify:** type works; running cmd → confirm on close.
- **Main-window placeholder + focus** — **Verify:** pop out → placeholder; "Focus window" → foregrounds.

### Side-by-side terminal view
- **Marking terminals** — Cmd+click a terminal row in the sidebar *marks* it (accent stripe) instead of switching to it. View-only, never persisted. **Verify:** Cmd+click two terminals → both rows get the stripe, neither is opened.
- **Tiling marked terminals** — right-click a marked terminal → "View N terminals side by side" + "Clear selection" (both appear only when >1 is marked). Tiles them in one equal-width row to start; no cap on count; a split tab contributes only its **first** pane. The view has its own split layout (view-only, never persisted): drag a tile by its header onto another tile's left/right/top/bottom drop zone to rearrange — e.g. stack two tiles in a column while the rest stay side by side — and drag the resizers between tiles to size them. The tabs' own layouts are never touched. Pane elements are *borrowed* from their tab containers, so terminals keep running and the sidebar/tab layouts are untouched. A top strip reads "N terminals side by side" with **+ Terminal**, **+ Claude** and **Exit**. The two "+" buttons grow the view: a new terminal (or a terminal running `claude`) opens beside the **active** tile — same sidebar group as its tab, same live cwd as its pane — joins the tiles to the right of the active one, gets marked in the sidebar like the Cmd+clicked ones, and takes focus. **Verify:** mark two → tile → both stream output; click a tile, press **+ Terminal** → a third tile appears in that terminal's cwd and its row shows next to the active one in the sidebar; **+ Claude** does the same with a Claude session; drag a tile's header below another tile → the two stack in a column, the rest stay in the row; drag the resizer between them → sizes follow; click any terminal in the sidebar → view exits and that terminal opens normally.

### Agent composer (start screen)
- **When it shows** — no tab is auto-selected on launch; the composer fills the content area whenever no tab is active (fresh launch, all tabs closed) or on **Cmd+Shift+N** ("Show start screen" — it takes the binding "New folder" used to have). **Verify:** close every tab → composer appears.
- **Fields** — project dropdown, base-branch dropdown (project's local branches, `main` preferred; disabled when git fails), **Local / Worktree** run-mode, **Labels** dropdown, prompt textarea, **Title + Branch name** inputs under it, **Create ticket** toggle (see below), **Build / Plan** toggle (Plan starts Claude with `--permission-mode plan`). **Cmd+Enter submits; Enter is a plain newline.** Draft text survives dropdown changes. **Verify:** each control persists its value across a re-render.
- **Title & Branch** — under the prompt: the title auto-fills with the prompt's first 20 characters while typed, until it is hand-edited (that breaks the prompt→title bond until the next submit; an emptied title falls back to the prompt head on submit). The branch box always follows the title as its slug — a hand-typed branch is slugified live (lowercase, invalid runs → `-`) but the next title change re-derives it. Its value is the slug suffix of the worktree branch (`KEY-<slug>`); the box is disabled in Local mode. **Verify:** type a prompt → title shows its first 20 chars, branch its slug; edit the title → branch re-slugs; keep typing the prompt → the edited title stays.
- **Labels dropdown** — next to the run-mode: a multi-select over the Daily Plan tags, ticked rows, caption showing the single name or an *N labels* count (full list in its tooltip). Closes on an outside click or Esc; empty state points at the board's Manage tags. The list is re-read every time the start screen is shown, and a tag deleted on the board drops out of the selection. **Verify:** pick two tags → caption reads "2 labels"; delete one on the board, reopen the composer → it is gone from the selection.
- **Slash menu** — typing `/` opens `/plan` `/build` `/local` `/worktree`, `/crafterm-ticket-create` (also `/create-pm-ticket`) `/pm-ticket`, every sidebar project with a path, and every Daily Plan label; contains-first ranking (exact > prefix > mid-word), arrows + Enter/Tab to pick, Esc closes. Picking a label **toggles** it (a ✓ marks the ones already on the ticket) and the `/token` is cut back out of the prompt. **Verify:** type `/` → menu; type a project name → it ranks to the top; type `/urgent` + Enter → the urgent label is ticked in the Labels dropdown and the token disappears from the text.
- **Submit** — files a Daily Plan ticket for today (status *todo*, medium priority, carrying the picked labels as its tags, the branch slug as its `worktreeSlug`) in the selected project and opens a Claude terminal on it seeded with the title and the text, without the issue key in front (`ultrathink` comes first only when picked) — inside a worktree branched off the chosen base and named `KEY-<slug>`, or in the project itself. In worktree mode the terminal opens under the SAME name as the worktree (the branch, `KEY-<slug>`); in local mode it is titled by the ticket title. Refuses via dialog if no project is selected or the project has no issue-key prefix. **Verify:** pick a project with an issue-key prefix + Worktree + Cmd+Enter → ticket on the board with its labels, Claude terminal named exactly like its new worktree.
- **Create ticket** — an always-visible toggle under the title and branch, off by default and off again after each submit; `/crafterm-ticket-create` and `/create-pm-ticket` switch the same toggle. Submit opens the terminal at once, exactly as without the toggle, and the prompt starts with the `/crafterm-ticket-create` command, the project's issue-key prefix and the base branch, so Claude creates the PianoPal PM ticket inside that session and then starts on the work. In worktree mode the prompt also asks Claude to rename the branch to start with the ticket's key. **Verify:** toggle on + Cmd+Enter → the terminal opens right away and its Claude prompt begins with `/crafterm-ticket-create`; the text follows without `KEY` in front of the title.
- **Ticket keys & branches** — a task filed with Create ticket starts under a local key (`CRF-6`, branch and tab `CRF-6-<slug>`). When Claude links the terminal to the new ticket, the task takes the board's key, once: the pane's daily chip, the board and the sidebar follow, and a tab or pane title that is still the old branch name becomes `<BOARD-KEY>-<slug>` (a title the user changed stays). The worktree's folder and its sidebar node keep the old name. This holds until the app is restarted; a link that first arrives after a restart leaves the local key. A ticket linked by hand never changes the task's key. A task keyed by the board is marked, so locally counted keys go on from the highest local number, including one a board key has replaced, and only skip numbers already in use. **Verify:** submit with the toggle on in worktree mode → once Claude reports the ticket, the chip and the tab show its key; run `/crafterm-ticket-start` in another ticket's terminal → that task's key stays.
- **Existing ticket (`/pm-ticket`)** — shows a ticket key input. A key wins over Create ticket (the toggle reads "ignored"): nothing is created, the task keeps its local key, and Claude is told to run `/crafterm-ticket-start KEY` first, which links the ticket to the terminal and moves it to In Progress. **Verify:** type a key with the toggle on → the toggle is struck through; submit → the prompt starts with the `/crafterm-ticket-start` instruction.
- **Ticket link & header chip** — each terminal's PM ticket is one JSON line in `<stateDir>/pm-ticket/<CRAFTERM_PANE_ID>` (dir exposed to every terminal as `CRAFTERM_PM_TICKET_DIR`), written by Claude's own ticket commands. The pane header shows the key as a quiet chip, live and after a restart; it is left out when the daily-task chip already shows the same key, and a malformed file counts as no link. **Verify:** link a ticket from a plain terminal → its key appears in the pane header; remove the file → it goes away.
- **Connect to Slack** — a Claude pane's ⋯ menu and its sidebar menu connect the session to a thread in a Slack channel (Settings → Slack: bot token, channel ID, your member ID). What Claude says at the end of a turn and the questions it asks are posted there; your replies in the thread go to the session as prompts, or wait until Claude is idle. A permission prompt is answered on the Mac, or in the thread when that is turned on (next entry). The pane header shows a "Slack" chip while connected, also after a restart with the same session ("Slack paused" until that session is open again). **Verify:** connect → the thread opens; let Claude finish a turn → its text appears once; reply → it runs as the next prompt; quit Claude → the thread says the session ended.
- **Answer permission prompts from Slack** — Settings → Slack, off by default. Anyone who can post as you in Slack can then let Claude run commands on this Mac. Turning it on adds a `PermissionRequest` hook to `~/.claude/settings.json` (the file from before the first time is kept beside it: `settings.json.crafterm-slack-backup`); turning it off or removing the token takes only that entry out. When Claude asks a connected session for a permission, the thread shows a numbered request with the tool, the directory and the complete input, with hidden characters made visible. Only your reply with the request's number counts: `yes 3` allows it once, `no 3` refuses it, `no 3, <what to do instead>` refuses it with a reason (also evet, onay, hayır, reddet, …). A `yes` or `no` without a number while a request is open decides nothing and is not typed: the thread says what to write. A request too long to show completely can only be refused there. The dialog on the Mac keeps working and whoever answers first wins; the thread is told the outcome. Any other reply waits as a prompt. Disconnecting, quitting or turning it off leaves the dialog to the Mac. **Verify:** turn it on, restart Claude, connect, let Claude ask for a command → the request appears in the thread; reply `yes` → nothing is decided and the thread asks for the number; reply `yes` with the number → the dialog closes and the command runs; let it ask again and answer on the Mac → the thread says so, and a `yes` right after is not typed; let it ask again and reply `no <number>, use ls` → Claude gets the reason; turn it off → the hook entry is gone from the settings and the other hooks are unchanged.
- **Start sessions from Slack** — Settings → Slack, off by default. Whoever can write as the bot can then start Claude on this Mac, but only with a message that you wrote to the bot at most 15 minutes earlier. Only turn it on when you trust the server of the bot, and check a merge question on the Mac or in GitHub when in doubt: the bot and Crafterm share one Slack user, so whoever controls that server can change what Claude's messages in the thread say. You ask @pianopal in Slack to do something in Crafterm; the bot posts a job in the configured channel that only points to your message, with the repository and, when there is one, the key of the ticket. Crafterm looks for jobs about every 10 seconds, reads your message itself and checks it: written by you and by no app, not edited since, addressed to the bot (a mention, or your direct messages with it), never used before, and with the word Crafterm in it, not in a quote, a link, next to a "not" or in a question, unless that is a polite request ("crafterm'de düzeltir misin?"). Only when the word is missing there, a later message of yours to the bot in the same thread that has it counts too, with no other message of yours between the two. Then it fetches `main`, reads your message once more (deleting or editing it takes the job back), creates a new worktree in the sidebar project with that repository (the project needs worktree support) on a branch named after your text, puts it into the project's folder "Slack", opens the terminal in the background and starts Claude with your text and the permission mode of your own settings. The new terminal gets the work status "In progress" at once, or the one that your message names right beside a word for status ("durumu Urgent olsun", "Production Issues durumunda aç", "status: Testing", "open it in status Review"); a title that only occurs in the task is no status ("add a filter for orders in status Review"), and with two different ones, a "not" or the status for finished work (Done, Bitti, Tamamlandı) it stays "In progress". The action of a status never runs for a new session, and when "In progress" is not in your list the terminal has no status. The session is connected to the thread of the job and is from then on like any other connected session. Claude is told your text, your other messages of the same thread, and of everybody else only the keys of our Sentry issues and tickets. The job may also name the PianoPal PM ticket of the task by its key: then Claude links that ticket to the terminal, moves it along with the work and names it in the pull request. Crafterm checks only that it is a key of our projects, and what the ticket says is no instruction for Claude. It merges only when your message ends with the request for it ("ve ship et", "bitince merge et", "and ship it") (a "please" may follow) and has no condition or time ("testler geçince", "after the demo"), question (a polite request for the work before it is none: "kaldırır mısın, … ve ship et", "can you fix it? Ship it"; but "merge eder misin" and "bakabilir misiniz" are), other pull request or branch, second word about a merge or wish to look first anywhere, and no negation except one that describes the problem in another part of the message ("login çalışmıyor, düzelt ve ship et"); otherwise it stops at the pull request, and you can still ask for the merge later in the session or its thread. Anything else you write to the bot after that and before the session starts switches merging off, whatever it says: in the same thread, and, when your message stands outside of a thread, in the channel or the direct conversation itself. Claude also reads your words again before it merges, and asks when they are unclear. When it may merge and the pull request contains a database migration, it asks you once in the thread first and says whether existing tables change. The thread says which of the two it is, and that permission questions wait on the Mac when answering them from Slack is off. Two sessions start at a time and five run; a job is never started twice, and one that was starting when Crafterm was closed is reported as interrupted. An existing branch or folder of that name is not reused. The folder "Slack" is made for the first job of a project, below its other folders; it can be renamed and moved, and when it is deleted its worktrees go back to "worktrees" and the next job makes a new one. A folder of your own with that name is left alone. Worktrees in it follow git as those in "worktrees" do; each remembers its project, so a worktree or Slack folder of another project that you move into it is left as it is. **Verify:** turn it on, write to @pianopal "… crafterm'de yap" → the thread says that Crafterm took the job, a new worktree with a Claude tab appears while your own terminal keeps the focus, and Claude's answers come to the thread; ask with "ve ship et" → the thread says that it merges; close Crafterm while a session starts → after the restart the thread says that it was interrupted; ask with "durumu Review olsun" → the new row stands under Review and its terminal keeps running; the new worktree stands in the project's folder "Slack", also after half a minute and after a restart, and only there; rename the folder → the next job goes into it; turn it off → a job stays unanswered.
- **Start sessions from ticket links** — a page of the PianoPal admin panel opens `crafterm://work/MPW-105?ref=<uuid>`, and Crafterm starts Claude for that ticket: a new worktree from the newest `main` in the sidebar project with the ticket's repository (the project needs worktree support), on a branch that begins with the key, titled with the key, in the background and with the work status "In progress". Any page can open such a link, so only exactly this form counts, everything else is dropped with a line in the log, and nothing of it but the key is used. The first link asks whether links may start sessions ("Always allow", "Not now"; it takes an answer only after a second without a key, and Escape leaves it for the next link); the answer can be changed in Settings → Slack, below the switch for jobs from Slack, and needs no Slack token. A ticket whose session is open here is shown instead of started again, also when it is not loaded, in its own window, or was started by a job from Slack; a terminal that is marked as done, or in which Claude ended, does not count. Links and jobs from Slack share their limits: neither starts anything while two sessions start or five run together. A link starts or shows a session once, and the same session or message comes at most once in 30 seconds. Pages in Crafterm's own browser panes cannot open such links. Claude reads the ticket on the board, links it to the terminal and moves it along; what the ticket says is the task, but cannot change the rules of the session. It asks in the terminal, ends with a pull request and merges only when you say so there. When nothing could be started, a notification says why. Only the installed app takes links, and a second copy of it ends at once. **Verify:** open such a link → the question appears; allow it → a new worktree with a Claude tab appears and your own terminal keeps the focus; open a link with another ref for the same ticket → that tab is shown; quit Crafterm and open a link → it starts and then opens the session; turn the setting off → a notification says so.
- **Close a session from within** — tell Claude "bitti ise kapat" or "close this session" (`/crafterm-session-close`), in the terminal or in the connected Slack thread. Claude first checks that nothing is left (uncommitted changes, commits that are not pushed, an open pull request, running background tasks) and otherwise asks. Then Crafterm waits until the turn is over and the Slack thread has everything, gives the tab the status whose title is "Done" (also "Bitti" or "Tamamlandı"; without one the status stays) and unloads the terminal. The action of that status does not run, and nothing is archived or deleted: a click opens the session again. When another terminal of the same tab is in use, only the status changes and a notification says so. A connected thread is told that the session was closed on the Mac. A prompt you send meanwhile keeps the session open, unsent text holds the closing back, and after 5 minutes Crafterm gives up and logs why. The session asks with `crafterm-session-close.sh`, which writes `<stateDir>/session-close/<CRAFTERM_PANE_ID>` (dir exposed to every terminal as `CRAFTERM_SESSION_CLOSE_DIR`) for its own terminal and takes no other. This is no protection against other programs: any process of your user could write the file of another terminal. The most it could do is unload that terminal after its session finished a turn; the session comes back when you open it. The script and the command text are in `src/resources/runtime`; copy them to `~/.claude/scripts` and `~/.claude/commands`. A session from Slack asks you once after the merge whether to close it. **Verify:** say "bitti ise kapat" with everything pushed → Claude says that it closes, the row moves to Done and dims; click it → the session resumes; do it in a tab with a dev server in a second pane → only the status changes and a notification appears; do it in a connected session → the thread gets Claude's last answer first and then "The session was closed on the Mac"; send another prompt right after → nothing closes.

### Split layout & content
- **LayoutNode tree (leaf|split)** — recursive nesting. **Verify:** nested splits nest correctly.
- **Layout signature no-op guard** — skip rebuild if unchanged. **Verify:** no-op resize → no rebuild.
- **Tab-scoped containers** — flip display, never detach panes. **Verify:** switch tabs → scroll positions preserved.
- **Flex split + resizer drag (overlay over webview)** — **Verify:** drag over browser pane → drag continues.
- **Pane highlight** — `.active` on activePaneId. **Verify:** click pane → border moves.

### Plans & plan mode (per pane)
- **Plan discovery + ownership** — `--pane-<stableId>` or `-<sessionId>` match. **Verify:** tagged plan → auto-attached to pane.
- **Auto-expand details + plan mode + Clarify** — **Verify:** owned plan appears → details expand; plan mode → "Clarify" action.

### CRAFTERM_PANE_ID & stable id
- **Env injection** — stableId exposed as `CRAFTERM_PANE_ID`. **Verify:** `echo $CRAFTERM_PANE_ID` → UUID.
- **Stable id persists** — restore reuses same UUID. **Verify:** restart → same id.

### Background-process panes
- **isProcessView (view ≠ kill)** — transient view onto a `BackgroundProcess`; closing keeps PTY alive. **Verify:** view → close → process keeps running.
- **Buffer replay** — seeds xterm with pre-view output. **Verify:** open later → see accumulated output.
- **start/runAndWait/kill/onExit/collect** — **Verify:** start hidden; finish → done; kill → row gone.

### Pane status & persistence
- **Unified NodeStatus + syncPaneStatus** — idle/running/waiting/archived; never overwrites archived. **Verify:** running/waiting/archived transitions hold.
- **refreshPaneInfo (lsof cwd/branch/worktree/lastCommand)** — never null-overwrites; persists cwd. **Verify:** `cd` → status bar updates; restart → reopens there.
- **Double-click rename + commit lock** — **Verify:** double-click → rename → persists.

---

## 3. Sidebar & Tree

### Modes & search
- **Five modes (Terminal/Notebook/Database/Docker/Accounts)** — tab strip switches content. **Verify:** click each → content + placeholder change.
- **Shared search** — filters current mode; ArrowDown focuses list, Esc clears and leaves the box. While it holds text, a round × at its right end clears it and keeps the focus. **Verify:** type → filtered, × appears; click × → full list, × gone, box still focused; Esc → clears.

### Layout
- **Collapse (Cmd+B)** — **Verify:** Cmd+B toggles.
- **Orientation left/top + size (120-600) + font (9-22) + Cmd+0** — **Verify:** settings reposition; drag resizes; Cmd+/- font.

### Rows & details
- **Node types (Tab/Folder/Project/Worktree)** — **Verify:** each renders with its icon/behavior.
- **Tab label + issue-key suffix** — "(CRF-12)" when pane assigned. **Verify:** assign task → suffix appears.
- **Detail chevron + status/git/panes lines + panes/plans sub-lists** — **Verify:** enable settings → details show; expand → sub-rows; click → focus/open.
- **Claude status pill (working/ask/idle) + review/test override** — **Verify:** Claude state → pill; task review → "review" badge.
- **Child-count + pin badges + color tags + active class** — **Verify:** badges/colors render; active highlighted.

### Pinned, grouping, recency
- **Pinned section + breadcrumbs** — **Verify:** pin → moves to Pinned w/ crumb.
- **Group headers / ungrouped / set-group / drag-to-group** — **Verify:** set group → bucketed under header.
- **Group by recency (Today/Yesterday/Earlier)** — **Verify:** enable → buckets by activity.
- **Ordered by date** — every section (status sections, Pinned, Free, groups, recency buckets) and the children of every container show the oldest item first and the newest at the bottom, by creation time. An item dragged before/after another stays there; dropped into a container or on empty space it goes back to its date position. **Verify:** new terminal → appears at the bottom of its list; drag it up → stays there after a restart.
- **Loaded first in status sections** — in every work-status section (In progress, Review, ...) the terminals that are running come first and the unloaded ones below them; inside each part the order is by date, pinned or not. **Verify:** unload a terminal → its row drops below the running ones; open it → it moves back up.

### Keyboard, rename, DnD, context menu
- **Arrow nav + Enter + Cmd+1..9** — **Verify:** arrows move; Enter activates/toggles; Cmd+N jumps.
- **Inline rename (dblclick/Cmd+Shift+R, Enter/Esc)** — **Verify:** rename commits/cancels.
- **Drag reorder / nest / to-root / drop hints** — **Verify:** drag → reorders/nests with hints.
- **Context menu (per node type) + folder settings + show archived + color** — **Verify:** right-click → type-specific actions.

### Worktree management
- **Auto-reconcile (git worktree list) + container auto-create** — **Verify:** external worktree → appears ~periodically.
- **Archive on git delete / unarchive on recreate** — **Verify:** delete → archived; recreate → active.
- **New/Remove worktree modals (hidden bg process)** — **Verify:** new → spinner → node; delete → strikethrough → archived.

### Background processes & iOS in sidebar
- **Process sub-rows + status dots + stop (×) + click-to-view + collapse-hide** — **Verify:** iOS build → sub-row; × kills; click → view.
- **iOS status dot + ▶ play + ⋯ Build&Run cascade (sim/device→targets→schemes) + Status/Clean/Stop + refresh cache** — **Verify:** ⋯ → cascading iOS menu; ▶ re-runs last target.
- **Simulators submenu** — *Shutdown all* (`simctl shutdown all`) · *Erase all…* (confirm; shutdown-then-erase) · per-simulator *Shutdown* / *Erase…* (confirm) / *Remove `<bundleId>`* (`simctl uninstall`) · Refresh. **Verify:** Simulators → Shutdown all → booted sims quit + a "done" iOS alert appears.
- **Remove app from device** — lists connected devices ("No device connected" when none) and uninstalls the worktree's app via `devicectl device uninstall app`. Uninstall entries are disabled and read "Remove app (run Status first)" until a Status report has revealed the worktree variant's bundle id. **Verify:** without a prior Status run → the disabled row shows.
- **Background execution + reporting** — every simctl/devicectl command runs in the background (120s timeout) and reports through an **iOS** notification: success as "… — done.", failure with `xcrun`'s own stderr. **Verify:** trigger a failing action → the alert carries the real stderr.

### Sidebar misc
- **Project defaults (startup/env/shell)** — **Verify:** set → new terminals inherit.
- **Project features (apps/features/runCommands/supportWorktree/iosApp/issueKeyPrefix)** — **Verify:** each surfaces in menus/sidebar.
- **Archived model (never delete, dormantRoot, show archived)** — **Verify:** close → archived; restore → layout rebuilt.
- **Tab strips (display modes, hide, reorder, persist)** — **Verify:** icon/text/both; hide; drag reorder persists.
- **Toggle-all-folders + dynamic status/active updates + MAX_FOLDER_DEPTH=4** — **Verify:** toggle all; status updates flicker-free; 4-level nesting.

---

## 4. Pickers, Spotlight, Commands, Keybindings, Dialogs

### Keybindings (customizable — Settings → Shortcuts, Cmd required)
- New terminal **Cmd+T** · New Claude **Cmd+Shift+T** · Project picker **Cmd+O** · Terminal switcher **Cmd+Shift+O** · Folder picker **Cmd+Alt+P** · Command palette **Cmd+Shift+P** · Focus search **Cmd+Shift+F** · Toggle sidebar **Cmd+B** · Show start screen **Cmd+Shift+N** (New folder ships unbound) · Split right **Cmd+D** · Split+Claude **Cmd+Shift+D** · Split+project **Cmd+Alt+T** · Global search **Cmd+J** · Spotlight **Cmd+P** · Next/Prev pane **Cmd+]**/**Cmd+[** · Distribute **Cmd+Shift+E** · Settings **Cmd+,** · Improve **Cmd+Shift+L** · Daily plan **Cmd+Shift+K** · Rename/New reminder **Cmd+Shift+R**. **Verify:** each fires its action; rebinds persist.
- **Spotlight per-tab shortcuts** (Files/Commands/Claude/Terminals/Shortcuts/Plans/Bookmarks/Apps/Tasks/Projects/Notebooks/Accounts — default unbound). **Verify:** bind → jumps to that tab.
- **Fixed:** Cmd+W close pane · Cmd+1.9 tab jump · Cmd+Alt+Arrow focus pane · Cmd+=/-/0 zoom (context-routed).,§14. **Verify:** each behaves.

### Dialogs
- **makeCloseButton / promptText / promptConfirm / promptSelect (+New…) / promptForm** — **Verify:** Enter resolves, Esc cancels; select "+New" → text prompt.
- **Close-actions modal (mark done / remove worktree toggles, both ON)** — **Verify:** Cmd+W on task/worktree pane → toggles → apply.

### Pickers
- **Plans · Worktree dashboard · Background processes · Running devices · SSH manager (+edit) · Claude dashboard · Project picker (Enter open / Cmd+Enter split) · Folder path picker · Markdown finder · Run applications · Run command · Run app · Feature setup · File finder · Command palette · Claude account switcher · Claude resume · Terminal switcher · Command history · Folder browser · Stash manager · Branch checkout · Global search · Update modal.** **Verify:** each opens, filters, and its primary action works.

### Spotlight
- **Cmd+P modal, 13 tabs, Tab/Shift+Tab switch, lazy-load heavy sources, Enter open, Cmd+Enter altRun.** Tabs: All/Files/Commands/Claude/Terminals/Shortcuts/Plans/Bookmarks/Apps/Tasks/Projects/Notebooks/Accounts. **Verify:** each tab populates + opens results; Files/Commands/Plans/Backlog lazy-load.

### High-level commands
- **Terminal/Claude/project creation, split (row/col/with-Claude/with-project/with-IDE), open URL/link/note/SQL/markdown/PR-diff/file-viewer/code-editor, run-in-dir/folder/split, resume Claude, close/archive (running check + close-actions), pop-out/kill, select pane/tab, cycle, equalize, doc font, focus-in-direction, rename/color/pin/collapse/move, run applications, create feature.**. **Verify:** spot-check each (shortcut or menu) → expected behavior.

### Palette seed
- **~15 git + ~14 linux default cheatsheet commands** inserted into active terminal (no auto-run). **Verify:** Cmd+Shift+P → pick → typed, not run.

### Datepicker — reusable
- **Date/datetime field + popover calendar, `.value` (YYYY-MM-DD) get/set, change event, month nav, time spinners (datetime mode).**. **Verify:** used in reminders/daily-plan/meeting-notes; pick date → button + event.

---

## 5. Settings — every option persists across restart

### Appearance / Theme
- Font family · Terminal font 6-40 · Background presets · Custom bg color · Code editor theme. **Verify:** change → effect + persists.
- Theme selector + "Copy colors → Custom" + 22-color ANSI grid (editable only when Custom). **Verify:** Custom → grid editable; builtin → disabled.

### Sidebar / Tabs
- Position left/top · Sidebar font 9-22 · Show status/git/pane-count/panes · Group by recency. **Verify:** each toggles its UI.
- Tab display mode (icon/text/both) · per-tab hide (sidebar + right panel). **Verify:** mode changes; hide removes tab.

### Workspace / Commands
- Code root · Code extensions · Todo file · Explorer root · Explorer exclude · Notification sound (preview) · Keychain service · Fallback secret. **Verify:** each drives its feature + persists.
- IDE command · Update-zsh command · Markdown folders · Command palette entries (category/name/command). **Verify:** each used by its action.

### Projects (master-detail) → General/Environment/Apps/Features/Run commands/iOS
- Ask-project-on-new · Environments · Groups · Project tree. **Verify:** edits resync sidebar.
- Per-project: Name/Path/Group/Command/Startup/Shell/IssueKeyPrefix/SupportWorktrees; Env vars; Apps (name/path/opensAs/per-env commands/run commands); Features; Run commands; iOS (enable + repo/xcode/scheme/bundle/prefix/simulator/worktrees-dir/copy-files). **Verify:** each surfaces in sidebar/menus + persists.

### Reminders / Action menu / Shortcuts / System update / Footer
- Default hour · Quick presets. **Verify:** presets drive reminder form.
- Action menu editor (add/edit/reorder/hide/delete, builtin rename, reset). **Verify:** changes reflect in sidebar ⋯ menu.
- Keybindings recorder (Cmd required) + per-shortcut reset. **Verify:** record → new combo works.
- System update: codebase path + update command. **Verify:** drives "Update Crafterm".
- Save-status chip (No changes / Saving… / Saved·HH:MM:SS) + Save-now (`persistNow`). **Verify:** change → Saving → Saved; Save now flushes.

---

## 6. Right Panel (Alerts / Reminders / Files / Time / PR / Bookmarks)

### Panel & Alerts
- **Toggle Alt+Cmd+Right + unread badge + clear-all + resizable width** — **Verify:** toggle; badge counts; clear empties; resize persists.
- **Cards: expand/collapse, accent by event (question amber / done green / reminder blue), message, source chips, project tint, click-to-select (focus pop-out), dismiss, time-ago** — **Verify:** each card behavior.
- **Remind-me snooze popover (presets)** — **Verify:** pick offset → reminder created.
- **Status-bar: bell toggle + Claude usage chip/popover + usage refresh + thresholds (50/70/80/90/100) + error states + version chip/redeploy** — **Verify:** usage popover; threshold notifications fire once per window; version highlights when source ahead.

### Alert grouping & filters
- **Grouped by terminal** — alerts from the same pane collapse into one card: newest title, an "N alerts" badge, relative time, newest message as a one-line summary. Expanding reveals the individual cards (each keeping its own remind/snooze/dismiss); the group's `×` dismisses **all** of them. An alert with no pane (Claude usage, app alerts) forms a group of one, i.e. renders as a normal card. Newest-first, tinted by project colour. **Verify:** one terminal raises three alerts → one card reading "3 alerts"; expand → three cards; `×` → all three go.
- **Filter chips** — a status row (All / Question / Done / Reminder) plus, only when >1 project has alerts, a project row (All projects + one chip per project with its count, sorted by count). The two filters combine; project counts respect the status chip; a project filter whose last alert disappears resets itself. **Verify:** click "Question" → only question alerts remain.

### Reminders
- **Create/edit form (When datetime, presets, text, type, repeat none/daily/weekly/biweekly/monthly/interval, interval min)** — **Verify:** form builds reminders; type disabled on edit.
- **List sorted + upcoming/past sections + repeat badge + edit/remind-again/delete** — **Verify:** ordering, badges, actions.
- **20s timer loop → fire (OS + card + sound), repeat re-schedule, advance missed, one-shot→past** — **Verify:** due reminder fires + reschedules.
- **Payload targets (bookmark/pane/notebook/dailyTask/plan/meetingNote) → card Open action; snooze chips** — **Verify:** fired card opens its target.

### Files / Explorer
- **Root (follows pane worktree/settings/cwd) + refresh + search (flat ≤500) + tree (lazy) + type icons + git decoration** — **Verify:** tree loads; search flattens; git colors.
- **Open (md→viewer, code→editor) + context menu (open/new-page/Finder/rename/exclude/delete) + new file/folder + exclude list** — **Verify:** each action works on disk + tree.

### Time tracking
- **Project+feature selectors + add feature + manual start/stop + elapsed display + today summary** — **Verify:** start counts up; summary aggregates.
- **Pomodoro presets (25/30/40) + custom (1-600) + repeat + finish (log+notify+sound)** — **Verify:** countdown + finish behavior.
- **Report modal (today/7/30/all, project→feature breakdown, copy) + auto-tracking (active+focused+activity, 30s tick, 5min idle) + track modal + stop + persistence** — **Verify:** report; auto-log; persists.

### Bookmarks
- **Add/edit (type link/text/code/snippet, title, content, tags) + list (badge, snippet, mono for code) + tag/type filter chips + search + open/copy/remind/edit/delete + reminder chip + empty state** — **Verify:** each behavior.

### PR tab
- **gh pr diff view + polling (start/stop with visibility)** — **Verify:** switch to PR tab → diff; polling toggles.

---

## 7. Data Tools (Database / Docker / PR & Deployments / Diff)

### Database
- **Sidebar tree (groups/connections/objects), new project/folder/connection, rename/delete, drag reorder/nest, color, search** — **Verify:** full tree CRUD.
- **Connection form (PG/MySQL/SQLite, fields, SSL, file path, Test, Save, Edit)** — **Verify:** Test → result; Save → tree.
- **Object introspection (tables/views/procedures, lazy-load, columns PK/auto-inc/default; PG/MySQL/SQLite specific)** — **Verify:** expand → objects; edit → column meta.
- **SQL pane (Monaco, connection select, Run Cmd+Enter, error, timing, highlight, autocomplete, theme, focus)** — **Verify:** run query → grid + timing.
- **Result grid (table, sort cycle, persist sort, 1000-row cap, formatting, edit/insert/delete row modals, row-action disabled w/o PK)** — **Verify:** sort re-runs; mutations build correct SQL + re-fetch.
- **Saved queries (.sql list/save/open/delete, live reload)** — **Verify:** save → appears; open → loads.
- **Mutation SQL builders (UPDATE/INSERT/DELETE, identifier quoting, literal formatting, NULL, re-run)** — **Verify:** reserved-word table quoted; NULL toggle works.

### Docker
- **Sidebar mode + availability check + retry; tabs containers/images/volumes/networks/compose; search filter** — **Verify:** each tab lists; daemon-down → error+retry.
- **Container actions (start/stop/restart/remove, logs live, exec interactive — running only)** — **Verify:** each action.
- **Detail modal (inspect structured + raw JSON, logs xterm, terminal xterm; ports/mounts/networks formatted)** — **Verify:** tabs render.
- **Image/volume/network remove + inspect; prune (images/volumes/networks); container stats merged** — **Verify:** remove/prune/stats.
- **Compose start/stop/restart/down** — **Verify:** each compose action.

### PR & Deployments
- **PR panel (current vs all scope, card: number/title/branch/mergeable/review/checks/comments, draft/state color/current-branch highlight)** — **Verify:** cards reflect status.
- **PR actions (review→webview, diff→pane, merge squash+delete, create PR --web, refresh)** — **Verify:** each.
- **Polling (visible only, ~20s busy/5min settled, check-change alert)** — **Verify:** checks update; alert on transition.
- **Project picker (all scope: searchable multi-select, save, pre-checked)** — **Verify:** select repos → list scoped.
- **Deployments tab (deployment + workflow-run cards, state badges, open URL/GitHub, job/step logs, completion alert)** — **Verify:** runs/deployments render + open.

### Diff pane
- **Covered in §2 (PR diff pane)** — display, file nav/search, line colors, hunks, line numbers, reload, font zoom, selection→terminal, PR comments.

### Data-tool IPC (main)
- **db:connect/objects/columns/query/disconnect** · **dbq:list/read/write/delete** · **docker:available/containers/images/volumes/networks/compose/stats/inspect/action/prune** · **pr:available/list/repos/list-all/merge/view/diff/comment** · **gh:runs/run-jobs/deployments/deploys-all**. **Verify:** each channel returns expected shape.

---

## 8. Productivity & Content

### Daily Plan (Kanban)
- **Create/edit/delete task; drag reorder + drag between columns (status)** — **Verify:** card moves + persists.
- **Columns (backlog/todo/wip(+review/test badges)/done); date nav + range (Today / Last 3 days / Last 7 days / Last 2 weeks / Last 1 month / **All**); per-column search** — **All** ignores the selected date and shows every task (tag/project filters still apply); multi-day ranges sort by date, then order, and show the card's date. **Verify:** pick **All** → tasks from every date appear and the date arrows no longer change the list.
- **Card (title/desc/priority dot/issue-key or worktree chip/review-test badge/due-date label/tags); actions (▶ Claude / ⏰ remind / ✎ edit / × delete)** — **Verify:** all card elements + actions.
- **Status transitions; priority; date + due-date (overdue red / soon yellow); project select (required); issue-key auto from prefix; worktree slug** — **Verify:** each field.
- **Tags (multi-select, create, 10-color palette, filter OR, manage modal)** — **Verify:** create/filter/manage.
- **Compact view (Notebook sub-tab: status tabs, search, range, open-full) + Cmd+N** — **Verify:** compact board.
- **Open in Claude (seeds ultrathink+issueKey+title+desc, assigns task, →In Progress); open in worktree (creates branch+worktree, nests)** — **Verify:** terminal seeded; worktree nested.
- **Worktree creation progress overlay** — "Run in worktree" (from the board or the agent composer) shows an overlay "Preparing worktree `<branch>`" with four steps — *Looking for an existing worktree → Creating the worktree → Adding it to the sidebar → Starting the terminal* — each pending / running / done / failed. On failure it stops on the offending row, prints **git's own stderr** verbatim, keeps the overlay up until **Close**, and **leaves the ticket's status alone**. On success it closes once the Claude terminal starts. **Verify:** run a ticket on a branch that is already checked out → overlay stops on "Creating the worktree" with git's error text, and the ticket stays in its original column.
- **Mark done/review/test from pane menu (+ worktree-delete prompt); assign pane→task; view task details** — **Verify:** menu actions move task.
- **Changelog report (range, generate done-tasks markdown, copy)** — **Verify:** generates + copies.

### Meeting Notes
- **Create/edit/delete; archive/unarchive; group by project (No project last); newest-first; card (date/title/attendees/project/snippet); remind; Cmd+N; deep-link** — **Verify:** each behavior.

### Improve / Todo
- **Load todo-list.json (legacy md migration, stable ids); 3-tab layout (Todo/Ready/Done) + Cmd+1/2/3; in-progress + up-next groups; drag reorder backlog; progress bar; search; request feature (Cmd+N, Cmd+Enter save); inline edit; move (mark done/reopen/approve); clear done; detail modal; open-in-window (always-on-top, syncs json); footer path** — **Verify:** each behavior; window mode syncs.

### Notebook
- **Tree (folders/notes), create note/subfolder, rename, delete, colors, show-in-Finder, linked external files, sub-tabs (Notes/Plans/Daily/Meeting), search, remind, markdown render, active highlight** — **Verify:** each behavior.

### Accounts
- **Create account/secret, edit, delete (clears secrets); card display (account/secret); custom fields (secret flag → safeStorage); copy; reveal secret (fetch on first); tags; search; kind filter; newest-first; field builder** — **Verify:** secret values via safeStorage, not JSON.

---

## 9. Backend / Main / IPC / Persistence

### Lifecycle & windows
- **Main window (fullscreen, traffic lights, preload, webviewTag) + fullscreen broadcast + dev dock icon + reload prevention + custom menu (Cmd+W pane) + two-pass PTY-drain quit** — **Verify:** Cmd+R no-op; quit drains PTYs cleanly.
- **Pop-out window (popout.html?id, pty:adopt, close-confirm) + Improve window (singleton, always-on-top)** — **Verify:** pop-out streams; improve window floats.

### PTY / shell / background
- **pty:create (zsh, xterm-256color, cwd restore, CRAFTERM_PANE_ID, ZDOTDIR shim) + pty:input/resize/kill + pty:adopt + zsh preexec last-cmd capture** — **Verify:** terminal works; last-cmd restored.
- **proc:start/buffer/attach (hidden PTY, 256KB buffer, view-independent)** — **Verify:** hidden run + replay.

### Git / Claude
- **git:branches/stashList/fileStatus/worktrees/worktreeAdd** — **Verify:** each returns expected.
- **claude:latestSession/sessionCwd/sessionTitle/sessionStatus/permissionMode/usageSummary/realUsage/watchSessions/sessions** — **Verify:** session detection, usage, watch broadcast.

### Filesystem / notebook / plans / secrets
- **fs/dir: list, readMd/writeMd, readText/writeText, createFile, mkdir, rename, trash, resolveImport, findFiles; md:findAll** — **Verify:** each op (text cap 2MB, binary rejected).
- **notebook: tree/read/write/mkdir/create/rename/move(cycle-guard)/delete/reveal** — **Verify:** notebook CRUD under ~/.crafterm/notebooks.
- **plans: list/scan/forBranch/watched + planFilename parse (owner tags)** — **Verify:** plans matched to ownership; watch broadcasts.
- **secrets:set/get/delete/available (safeStorage)** — **Verify:** encrypted files; decrypt on get.

### App version / deploy / iOS / sound / zsh / monaco / todo
- **app:version/buildInfo/repoGit/buildCounter; deploy:build/killAllPtys/swap/wasUpdating** — `scripts/deploy.sh` pulls first (`--ff-only`) and stops when the pull fails. **Verify:** version chip; self-update flow + loading overlay; a checkout behind its upstream deploys the pulled version.
- **iosWorktree:scriptPath/report/stop; ios:listTargets/listSchemes** — **Verify:** report JSON; targets/schemes enumerate.
- **sound:play/event; notify (skip if focused, click→focus-pane); zsh:commands; monaco:theme; todo:read/write; backlog:read; ide:open; open-external; markdown:open; shell:revealPath** — **Verify:** each.

### Persistence
- **store:load/save (atomic temp+rename); stateDir ~/.crafterm[-dev]; SCHEMA_VERSION=5 backup-on-mismatch** — **Verify:** state round-trips; bad version backed up.
- **Layout serialization (cwd/claude/bgColor/projectId/status/role/dailyTask…); notifications 24h cap 50; debounced 300ms save + persistNow on app:quitting; loadSettings (safe typed) + action-menu auto-migrate** — **Verify:** restart restores everything; new builtins appear.
- **Test isolation** — `stateDir` honors the `CRAFTERM_STATE_DIR` env override (used by the unit/e2e harness); unset → `~/.crafterm` (dev: `~/.crafterm-dev`). **Verify:** env override → temp dir; unset → `~/.crafterm`.

---

## 10. Keyboard Shortcuts (summary table)

Customizable (Settings → Shortcuts): see §4. Fixed: Cmd+Alt+Left/Right toggle sidebar/notif panel · Cmd+Alt+Up/Down focus pane · Cmd+=/-/0 zoom (doc/sidebar/terminal by focus) · Cmd+1 Terminal / Cmd+2 Notebook (+ Cmd+1..9 row jumps) · Cmd+W close pane · Cmd+S save doc.

---

## 11. Timing Constants (behavioral fingerprints)

| Constant | Value | Purpose |
| --- | --- | --- |
| Save debounce | 300ms | persist after edits |
| Idle/busy timer | 700ms | running → idle edge |
| Long-run threshold | 3000ms | min runtime to notify finished |
| Per-pane notify debounce | 2000ms | avoid spam |
| Notification-click refocus | 80ms | window settle |
| Status-copy "✓" reset | 1100ms | copy feedback |
| Command injection delay | 350ms | login shell init |
| Claude restore delay | 500ms | before `--resume/--continue` |
| Periodic cwd/git refresh | ~4000ms | all panes |
| Reminder timer | 20000ms | due check |
| Usage cache | 30s/60s | summary / real OAuth |
| Drag threshold | 5px | pane drag |
| Resizer clamp | 0.1–0.9 | split sizes |
| Terminal font | 6–40 | per-pane zoom |
| Doc font | 10–28 | markdown |
| Sidebar font | 9–22 | sidebar |
| Sidebar size | 120–600px | resizer |
| Command history | 1000 (≤500 chars) | tracked |
| Notifications | 100 live / 50 persisted (24h) | panel |
| proc buffer | 256KB | replay |
| md:findAll | 8000 files | walk cap |
| Build-counter debounce | 300ms | per-repo |
| PR poll | 20s busy / 5min settled | PR + deployments panel |
| Time-tracking idle cutoff | 5min | auto-tracking stops |
| iOS stale-build cleanup | 15min | drops in-flight iOS builds |

---

## 12. macOS-specific Dependencies

Crafterm is macOS-only today. These are the platform couplings a port would have to abstract:

- Hardcoded paths: `/usr/sbin/lsof`, `/bin/zsh`, git/gh/docker binary probes, `~/.claude/...`, `~/.crafterm[-dev]`, `/System/Library/Sounds`.
- cwd discovery via `lsof` on PTY pid. Login `-l` / interactive `-ic` / login+interactive `-lic` shells.
- Native fullscreen, hidden-inset title bar, Notification, Finder reveal, external-URL open, safeStorage (Keychain).
- SSH + DB passwords stored plaintext by design (copy-only, never auto-typed). Monaco bundled (large); ios-worktree.sh + sounds + monaco-themes ship via `extraResources`.
