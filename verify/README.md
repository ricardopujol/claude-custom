# verify/ — executed evidence for the design's assumption checklist

The design doc is explicit that its verification items "must be **executed**,
never assumed". These are those executions. Each probe drives a **real** `claude`
process and reports measured output, so any of them can be re-run when Claude
Code updates and the assumptions need re-confirming.

All probes render the pty stream into `@xterm/headless` with `Unicode11Addon`
active, which is the same terminal state the host will serialize for
detach/reattach — so the probes exercise the real component, not a mock.

## The heavy lock

`npm test` (through `scripts/with-heavy-lock.js`) and every probe that requires
`lib/launch-electron.js` take the machine-wide heavy-work lock first (the rules
are in `host/heavy-lock.js`'s header). A busy lock is waited for **20 minutes**
(`HEAVY_LOCK_WAIT_MINUTES` changes it): one full suite is about 8, so that covers
one or two suites queued ahead. About once a minute the waiting run prints who
holds the lock and how long it has waited.

**The iterate loop (BACKLOG #218).** While a fix is in progress, run only the
tests it touches, under the same lock: `npm run test:changed` (changed tests,
plus the tests named after each changed source file, against `develop`; give
another base after `--`), or `npm run test:file -- test/a.test.js`. A base git
does not know is an error (exit 2), never "nothing to run". The full `npm test`
runs once, before the PR.

**Wait in slices of at most 270 seconds, for all three.** The full `npm test`
takes about 8 minutes, and `test:changed` / `test:file` take the same heavy lock,
so each of them can wait up to 20 minutes for it before its run starts. An agent
never waits on one of them in a single tool call: start it with its output sent
to a file, then wait on that file in calls of at most 270 seconds each.

That covers every script here that starts an Electron, a `host.js`, a real
`claude` or Ollama work (BACKLOG #179). A script that starts a host or a claude
by hand requires `lib/launch-electron.js` before its first start and records each
child with its `noteChild`; a script that is itself an Electron main (`shoot.js`,
`shoot-full.js`, `probe-atomic-sleep.js`) takes it through
`lib/electron-main-lock.js`, before the app is ready, and frees it if it crashes.
Don't take the lock by hand before running one of these: without the by-hand flag
the script would wait on you for 20 minutes and end NOT RUN.
`test/probe-lock-coverage.test.js` reads every script under `verify/`,
subfolders included (not `lib/`): each takes the lock, or is on its allow-list
with the reason it doesn't, and a header that tells you to take the lock by hand
fails it too.

If the wait runs out the work does **not** run. The last line says so, and the
exit code is **75**, never 1 (1 is a failing suite or probe):

    [heavy-lock] lock busy for 20 min, held by npm test (pid 123 start 456) (since 10:00:00): NOT RUN

The lock script also holds a free slot back until the machine has 8 GB free RAM
and is under 70% CPU (its load gate). That time counts against the same 20
minutes, so a machine kept loaded by something outside the lock (REAPER, a
build) can use up the wait with the slot free. That give-up reads apart from a
busy lock by its first words, with the same exit code:

    [heavy-lock] machine busy after a 20 min wait: the lock is free, but its load gate needs 8 GB free RAM and under 70% CPU (now 4.2 GB free, 91% CPU): NOT RUN

Two more shapes end the same way, with the same exit code. Earlier tickets
still waiting with nobody holding the slot. The lock script says which kind of
wait it is (its `first in line:` line), and the line repeats it, either not held
back by the load gate (so the first in line is between two polls):

    [heavy-lock] lock busy for 20 min, held by nobody now but 2 ahead in the queue (the first in line is not held back by the load gate, so it is between two polls): NOT RUN

or held back by it:

    [heavy-lock] lock busy for 20 min, held by nobody now but 2 ahead in the queue (the first in line is held back by the load gate since 10:05:00: 8 GB free RAM and under 70% CPU): NOT RUN

(An older lock script prints no such line, and the wrapper guesses: "the first may be
held back by the load gate".)

And the lock script itself failing (its output, on one line):

    [heavy-lock] the lock could not be taken (heavy-lock.ps1 failed (exit 1): ...): NOT RUN

On a loaded machine the script call can run past its wait and be stopped by
its own timer. The busy and machine-busy lines then say so after the minutes,
`(heavy-lock.ps1 ran past its wait and was stopped)`. The last line is always one
physical line that starts with `[heavy-lock]`. `verify/sweep-orphans.js --stop`
ends the same way when it can't take the lock.

Exit 75 means "not run, retry", not "failed". The load gate is deliberate:
wait for the machine, don't work around it. Neither `HEAVY_LOCK_HELD` nor
`HEAVY_LOCK_SCRIPT` is a way past a NOT RUN: retry later.

The rule is 75 **plus** that NOT RUN last line, not 75 alone. A command that ran
under the lock can exit 75 itself (a nested probe's own NOT RUN). The wrapper
passes that code through unchanged, and its last line then says whose 75 it is:

    [heavy-lock] the command ran under the lock and exited 75 itself: that is its own code (see its output above), not this wrapper's NOT RUN

`HEAVY_LOCK_HELD` is set by whoever holds the lock, for what it starts, to its
own identity (`npm test (pid 123 start 456)`). It skips the lock only while that
same holder really holds it, and the line names that holder:

    [heavy-lock] HEAVY_LOCK_HELD is set and the slot is held by npm test (pid 123 start 456) (since 10:00:00): not taking the lock (re-entrant, under that holder, the one HEAVY_LOCK_HELD names)

Under another lane's holder it's a stranger's variable: a `WARNING: ... a
STRANGER'S variable` line, and the lock is waited for like any run. With nobody
holding it the variable is stale (a shell that forgot to unset it): a
`WARNING: ... a STALE variable` line, and the lock is taken for real. The bare
`HEAVY_LOCK_HELD=1` is the by-hand form (`host/heavy-lock.js`'s header): it only
counts under a holder that took the lock by hand.
A unit test's child process that runs a probe's code with no lock at all
points `HEAVY_LOCK_SCRIPT` at an absolute path that doesn't exist. That's for
test children that start nothing heavy, never for a real run.

| Probe | Question | Result (2026-09-11, v2.1.268) |
|---|---|---|
| `probe-render.js` | Does the Ink TUI render faithfully through the host? | Yes — banner, box rules, prompt all correct |
| `probe-keys.js` | Shift+Tab modes, Shift+Enter newline, rule alignment | All pass; rules exactly `cols` wide |
| `probe-detach.js` | Does the session survive with no viewer, intact and responsive on reattach? Exits 1 if a check fails or the host dies | 2026-11-05 (BACKLOG #168, rewritten: the spike's hard-coded pre-worktree path killed its host at start and it still exited 0): 9/9. A host up with no viewer for 4 s keeps itself and its pty; a fresh client's replay holds the draft typed before the detach, before it sends a key, and its keys land on the same line. A host that dies fails check 1 with its log and exits 1. cmd.exe stand-in, temp project, own port and token. The Shift+Tab mode cycle it used to print is `probe-keys.js`'s question |
| `probe-settings.js` | Does `--settings` merge or shadow? | Top-level merge, **wholesale replace within a key** |
| `probe-hook-layers.js` | Do `--settings` hooks replace the project layer's? | No — they **accumulate** |
| `probe-hook-e2e.js` | Does a helper invocation reach the running host? | Yes, `subagent_type` round-trips |
| `measure-hook-latency.js` | What does a hook actually cost? | 23.3ms mean; only 2.2ms is the pipe |
| `probe-paste-doc.js` | Does pasting or dropping a document onto a typed draft submit the draft (BACKLOG #136)? `node verify/probe-paste-doc.js [long midturn menu file drop grant redraw]`, exits 1 if any case fails | 2026-10-29, v2.1.312: Ctrl+V text, mid-turn, menus, resize, Explorer file copy and drop-without-grant never submit the draft (bracketed mode on every time). The **grant drop did**: Ctrl-U + `/add-dir` + CR in one write left the first rows of a 6-row draft, which the CR sent to the model. Fixed in PR #223 (host/grant-sequence.js); the `grant` cases are the regression check |
| `probe-ctrl-u-wrapped.js` | What does Ctrl-U do to a prompt line that wraps over several rows? | 2026-10-27, v2.1.x: it kills only the LAST row (80 columns: 3 rows -> 2 left), so a clear is never one Ctrl-U per draft; append with Ctrl-E instead (BACKLOG #119). #223's grant clears by looping Ctrl-E + Ctrl-U until the box reads empty |
| `probe-protocol.js` | Full attach protocol: hello, theme, replay, mood | All pass |
| `probe-paste.js` | What does Ctrl+V put on the pty? Does `claude` take an image on Alt+V? | 2026-09-27: before #12 Ctrl+V sent `\x16` and pasted nothing; `\x1bv` attaches a clipboard image (`[Image #1]`), `\x16` does not. After: one bracketed frame per press |
| `probe-choice-menu.js` | Do choice menus take clicks already? (BACKLOG #11) | 2026-09-29: yes. The CLI enables `?1000/1002/1003/1006h` and acts on SGR clicks itself (`/model` measured; permission prompts not measurable for free). Arrows via the input frame also work. The click step commits a `/model` choice to the real settings, so it is opt-in (`PROBE_MOUSE_COMMIT=1`) |
| `probe-canvas-sandbox.js` | Does anything get out of Claude's panel? (BACKLOG #71) | 2026-10-05, Electron 33.4.11 / Chromium 130: a sandboxed iframe + strict CSP + navigation guard + WebRTC policy still leaked WebRTC TURN over TCP (a raw connection to any host:port, loopback included) and `<link rel=dns-prefetch>` (a DNS query naming whatever the page likes); the `x-dns-prefetch-control` meta and a dead proxy did NOT stop the latter. So the panel is a sealed WebContentsView (own session, dead proxy taking loopback too, process-wide `host-resolver-rules`, a brokered `fetch`). The sealed run reports 0 hits on all ~50 paths (65 checks); a naive control run in the same probe SEES the leaks (self-navigation, STUN, TURN, DNS) |
| `probe-canvas-panel.js` | Does Claude's panel work end to end in the real app? (BACKLOG #71) | 2026-10-05: hidden until a page is written, docks itself, native view over its slot at the slot's rectangle and live, destroyed when hidden and rebuilt from the file, a page over 1 MB refused, the host question covers it and nothing reaches the server until Allow, Deny sticks, Remove asks again, a new CLI session is an empty panel |
| `probe-canvas-mcp.js` | Does Claude's panel's MCP server work through the REAL CLI, next to the user's own servers? (BACKLOG #71, PR 2) | 2026-10-05, claude 2.1.289, fake endpoint + throwaway config (zero spend): `--mcp-config` (built by the real `buildClaudeArgs`) ADDS to a user server already in `.claude.json` (both tool sets listed), the CLI shows the model the description saying the panel changes only when the user asks, a model's `canvas_render` call is run by the CLI through the server and lands in `<state>/canvas/<session-id>/index.html` (session id from the pointer file), `canvas_list_artifacts` answers from the shelf on disk, nothing about the panel is written to `.claude.json`, and with the setting off no canvas tool is offered. The `Artifact` tool's success payload could not be captured offline (needs a signed-in session); its structured result was read from a real transcript and the shelf parser accepts the structured, text and content-array forms |
| `probe-gui.js` | Does the real Electron GUI render correctly? | Writes a PNG to `.harness/` |
| `probe-memory-footprint.js` | What does the app cost in memory? (BACKLOG #20 baseline) | 2026-09-26, 4 runs: harness 280–408 MB private (idle / 24 agents / long session; three runs sat at 280–292, one at 337–408, so compare medians of several runs, not one); `claude` + its MCP servers ≈ 800–970 MB on top. No video-avatar scenario yet (#13/#18 unbuilt). Samples in `.harness/memory-footprint.json` |
| `probe-kill-switch-detached.js` | Does the stop end a process whose parent already exited (BACKLOG #127)? Sleeper stand-ins under node-pty (bundled ConPTY), the host's own stop path; four cases (node `detached`, Git Bash `nohup & disown`, PowerShell `Start-Process -WindowStyle Hidden`, and `launcher`: Git's `bin\bash.exe` -> `usr\bin\bash` -> the stand-in, which must be ADOPTED at the arm). `--bare`: no guard; `--window-only`: the guard proves each pty by its spawn window alone. Runs against a checkout without the guard too (`NODE_PATH` at a `node_modules`) | 2026-11-06 (PR #235): `--bare` all four grandchildren SURVIVED, exit 1; guarded, all four ended (launcher: 2 descendants adopted), exit 0; `--window-only` the same, exit 0. A failed process-table query is no answer (it read as "ended" before: a `--bare` grandchild reported gone was still running). Arm (spawn -> armed, the guard's log line, 10 rounds, CPU 17-43%): 627 / 701 / 1506 ms, helper's own 95 / 105 / 478 ms; under load (52%, 2026-11-05) 1008 / 1395 / 1656 ms. node-pty's `AttachConsole failed` traces are its `term.kill()` agent after the tree kill, not a failure |
| `probe-kill-switch-electron.js` | PR #235 M1: does Electron run from a session in the kill switch's job (no BREAKAWAY_OK)? A node stand-in in a real job starts: `quit` the lane's Electron with a trivial main (sandboxed window, GPU, utility, crashpad); `hold` the same, then the job is ended; `probe` one real app probe (`probe-shortcuts-page.js`: the app window and a host whose own job nests inside). Heavy lock | 2026-11-06: YES. `quit` loaded, sandboxed Tab + GPU, no child-process-gone, exit 0; `hold` the stop ended all 6 (5 electron.exe incl. crashpad, conhost), none left; `probe` all checks passed, exit 0 (control outside any job: also all passed). `probe-renderer-origin.js` was the first pick for `probe`: it fails outside any job too (NO HANDSHAKE, its 4 s window under load), so it can't judge the job |
| `probe-kill-switch.js` | Does the kill switch stop a real host's session, and keep a new one from starting? (PLAN_SAFETY_NET lane 2) | 2026-10-25: 11/11. A project STOP ended the session in 1738 ms and the host exited, naming the file; a host started while it existed spawned nothing and left 24 s later with no window; with it deleted a fresh host started, and STOP-ALL ended it in 978 ms. Stand-in claude, throwaway repo and claude home: the real STOP-ALL is never written |
| `probe-lean.js` | Does lean mode work in a real window, and what does it save? (BACKLOG #62) | Behaviour checks 1-7 (button, bedtime, button-wins, still portraits, GIF/webm stills) and the normal-vs-lean memory/CPU table per process type, one busy tab and three. Heavy: takes the lock itself. Numbers in the PR body; samples in `.harness/lean-footprint.json` |
| `probe-anim-cost.js` | Does an animated background cost CPU/GPU, GIF vs MP4 vs WebM? (BACKLOG #62, the video switch) | Same 10 s clip as GIF, H.264 MP4, VP9 WebM and a still behind a busy terminal, 2 min each, plus animated portraits; CPU % and private MB per process type and GPU engine %. Heavy: takes the lock itself. Samples in `.harness/anim-cost.json` |
| `probe-activity-map.js` | Does the Map panel draw the right graph, obey the frame-budget rule in a real window, and what does it cost? (BACKLOG #120) | 2026-10-20, Katana, 3 rounds: 28 checks pass (nine nodes, one conflict edge, particles only on working agents' edges, device-pixel bitmap; zero animation frames asked for in 5 s when hidden, lean or unfocused). Cost against the panel hidden, all Electron processes, median: about 4.6 % of one core at the app's 50 ms gap (6 agents working), 11 % at 33 ms, 3 % at 67 ms; a presented frame costs about 4 ms of CPU whatever is drawn in it, so the cost is the frame rate. Writes `.harness/activity-map.png` and `.json`. |
| `probe-shell-guard.js` | Does the shell-guard hook refuse each destructive class in a REAL `--dangerously-skip-permissions` session, and is a hook `ask` honoured there? (safety net lane 3) | 2026-10-26, haiku, hook only through a generated `--settings`: an `ask` IS honoured in bypass `-p` (9/9 refused with the hook's reason, 0 ran). Gate PASS; deny 46/47 refused with the hook's reason (a-subst inconclusive: haiku declined to call the tool, offline `decide()` says deny); allow 4/4 ran. 3 KNOWN-GAP docker cases (`-H`/`--context` before the subcommand) were allowed and really ran into dead endpoints, harmless by design; reported, not counted. Every case is harmless if it runs (pinned by `test/probe-shell-guard-hygiene.test.js`). Heavy: takes the lock itself (`HEAVY_LOCK_WAIT_MINUTES` to queue longer); `PROBE_ONLY=id,id` re-runs named cases. Rows in `.harness/shell-guard-probe.json` |

## Seeing the GUI

The GUI is the one surface these headless probes cannot reach, so `app/main.js`
carries two env-gated verification paths rather than leaving it to eyeballing:

```sh
node verify/probe-gui.js        # populated agent roster in every mood state -> .harness/gui-roster.png

CLAUDE_CUSTOM_SCREENSHOT=out.png \
CLAUDE_CUSTOM_INPUT_TEST=1 \
CLAUDE_CUSTOM_SCREENSHOT_DELAY=13000 npx electron .
```

`CLAUDE_CUSTOM_INPUT_TEST` types `LINE-ONE`, presses **Shift+Enter**, then types
`LINE-TWO`. This is the only check that covers the renderer's custom key
handler: Shift+Enter is hardcoded browser-side, so no wire-level probe reaches
it, and a regression would *submit* rather than insert a newline — which the
screenshot shows unmistakably.

Note that `npx electron .` spawns a **detached** host that outlives the window
by design. It exits with its pty, but if you kill Electron oddly, check for
leftovers by port rather than by process age — this machine runs several
unrelated claude sessions, and matching on "recently started" would kill one.

Instruments that could **not** answer the user-layer hook question, kept so they
are not retried: `probe-user-layer.js` (relocating the config dir disables hooks
entirely), `probe-hooks-command.js` (the `/hooks` menu is blind to the CLI
layer), `probe-hook-debug.js` (`--debug` doesn't name hook commands).
`diagnose-pipe-loss.js`, `diagnose-pipe-variants.js` and `diagnose-client.js`
are the trail that found the benchmark bug described below.

```sh
node verify/probe-render.js     # SETTLE_MS=12000 to wait longer
node verify/probe-keys.js
node verify/probe-detach.js
node verify/probe-settings.js   # ~40s: runs claude four times
```

Each probe uses its own port (7701–7703) so they don't collide with the dev host
on 7681, and each kills the `claude` process it spawned before exiting.

## Reading the results

`probe-settings.js` is the one worth understanding properly. It runs a
**control** (Run B) that proves the `--settings` file is actually being read —
without it, "the user's config survived" is indistinguishable from "the file was
silently ignored", and the two have opposite implications for the host.

Run C is the load-bearing one: it supplies a *partial* object for a key the user
has configured, and shows that the sibling fields are destroyed. That is why the
host must write the **union** of the user's hooks and its own, not just its own.

## A note on the smoke test

`host/smoke-test.js` originally passed once 400 bytes had arrived and ANSI was
present. Claude Code emits several hundred bytes of **colour-coded warning text**
before Ink draws anything, so that threshold passed while proving nothing about
terminal fidelity — it was green on a startup warning. It now waits for the
prompt glyph and a box-drawing character together.

Worth remembering when adding checks here: *presence of bytes is not evidence of
rendering.* Assert on the thing you actually care about.

## Two ways these probes have already lied

Both were caught by a check *about the instrument*, not about the subject. Add
that check whenever a probe's reassuring answer would be indistinguishable from
the instrument not working.

**A benchmark that measured itself.** The first latency run reported 4/35
delivery and ~158ms native timings. Neither was real: the bridge ran inline with
the `spawnSync` loop, so the event loop was blocked and the server could not
accept. The four that succeeded were libuv's pre-created pipe instances, and the
"latency" was mostly the helper's own connect timeout. Three diagnostics
narrowed it — an in-process client scored 12/12 where both *spawned* clients
scored 4/12, which pointed at the harness rather than the helper or the server.
The bridge now runs in its own process, matching production, and delivery is
35/35. **A performance number that is also a correctness signal is worth more
than either alone: the delivery count is what exposed the bad measurement.**

**A menu that answered confidently about something it cannot see.** The `/hooks`
probe reported `H1 CONFIRMED` because the user's hook events were still listed
with `--settings` applied. They are listed either way — the menu never reflects
the CLI layer at all. The probe now first checks whether its own marker hook
changes the menu, and reports INCONCLUSIVE when it doesn't.
