---
name: session-events
description: Use when a session needs events from any polled system delivered as messages instead of polls, or when writing the source that polls it, so one daemon the session owns carries each poll's alerts in the peer envelope, keeps its notes in the log, and quotes nothing from the polled system.
license: SEE LICENSE IN LICENSE.md
metadata:
  author: Vivswan
---

# Session Events

One daemon per Claude Code session and source, started by the session as a background task, polls a system for the targets that session watches. Each poll's alerts arrive as one message, and every event is a log line any agent can read. What it polls is a source: a script of a few lines that says what a target is, how it is read, and what its events say.

Three sources ship in this catalog, and a session writes its own source for anything else that must be polled:

- **The `/watch-github` skill** polls GitHub for PRs and branch tips.
- **The `/orchestrator-mode` skill's `fleet-events`** polls a fleet's agent transcripts and worktrees.
- **`scripts/examples/log-source.mts`** watches a file's size.

Operating envelope: one Claude Code session, one user, the daemon started once by that session, the polled system reachable.

## The Specimen

An agent is waiting on a build that writes `/var/log/build.log`. It starts the daemon on the file source, once per session, as a background task, and one line subscribes the file:

```bash
# once per session, as a BACKGROUND task
bun "<skill-dir>/scripts/examples/log-source.mts" daemon --interval 5
bun "<skill-dir>/scripts/examples/log-source.mts" watch /var/log/build.log
```

The session goes back to work. The build appends a line, and the next poll delivers this frame to the session's inbox, which renders it as a message from `log-events`. The opening tag is one line there, wrapped here:

```text
<cross-session-message from="uds:/run/user/1000/session-events/4242.log-events.sock"
  from-name="log-events" from-mode="bypass">
/var/log/build.log: 0 to 1097 bytes
file:///var/log/build.log
automated notice from log-events; no reply needed
</cross-session-message>
```

No turn was spent on "nothing changed yet". The source wrote the kind, the text, and the URL. The daemon wrote the rest: the envelope naming the sender, the closing line, the log line, and the saved state the next poll resumes from.

The whole source is [`scripts/examples/log-source.mts`](./scripts/examples/log-source.mts):

```ts
import { statSync } from "node:fs";
import { runEvents, UsageError } from "../session-events.mts";

/**
 * The cursor: the size at the last poll, null before the file has been seen or while it is gone.
 */
type File = { path: string; size: number | null };

runEvents<File>({
  name: "log-events",
  interval: 5,
  usage: ["targets: the absolute path of a file; an event when its size changes or it disappears"],
  parseTarget([path, ...rest]) {
    if (path === undefined || !path.startsWith("/"))
      throw new UsageError("watch needs an absolute path");
    if (rest.length > 0) throw new UsageError(`unknown option: ${rest[0]}`);
    return { path, size: null };
  },
  async poll(targets) {
    const events = [];
    for (const file of Object.values(targets)) {
      const size = statSync(file.path, { throwIfNoEntry: false })?.size ?? null;
      const url = `file://${file.path}`;
      if (size === null && file.size !== null) {
        events.push({ kind: "gone", text: `${file.path}: gone`, url });
      } else if (size !== null && file.size !== null && size !== file.size) {
        events.push({ kind: "changed", text: `${file.path}: ${file.size} to ${size} bytes`, url });
      }
      file.size = size;
    }
    return { events, busy: events.length > 0 };
  },
});
```

## When to Apply

- A session is waiting on something outside it that has to be polled: a build log, a queue, a deployment, a ticket. One daemon polls while the session keeps working and reads the messages.
- PRs, branch tips, and CI: the `/watch-github` skill, a source of this daemon with its own page. Start there, not here.
- Writing a source: the contract below, with the file source as the worked example.

## The Source Contract

A source script imports `runEvents` from `scripts/session-events.mts` and calls it at top level with one object. `runEvents` reads the process's arguments and runs the whole CLI for that source. Four fields are required, and each bullet says what the daemon uses the field for, then what the file source says:

- **`name`:** the file stems, the envelope's `from-name`, the `msg_id` prefix, the closing line. The file source says `"log-events"`, and the pattern is `[a-z0-9-]{1,40}`.
- **`interval`:** seconds between polls while busy, and the default of `--interval`. Floor 1, cap 86400. The file source says `5`.
- **`parseTarget(args)`:** `watch <target> [flags]` hands it the arguments after `watch`, the target text first. It throws `UsageError` for exit 2. The file source takes the path, refused unless absolute.
- **`poll(targets, io)`:** every poll: the events, and whether anything is still moving. The file source stats each file and compares with its saved size.

Six fields are optional:

- **`idleInterval`:** the longest wait between polls. A quiet poll doubles the wait from `interval` up to it. The file source leaves it unset, so `5`.
- **`usage`:** the lines `--help` ends with: the target's forms and the source's own flags. The file source gives one line: the target is an absolute file path.
- **`entry`:** the script the usage line and the start command name. A source run as a bundle names the script it was built from. The file source leaves it unset, so the running file.
- **`wrapperPid`:** the process that runs the source as a bundle and waits on it. A `--pid` naming it is refused as the daemon's own. The file source leaves it unset: it runs as itself.
- **`summary(target)`:** the lines `status` prints under each target: what stands right now, a standing alert each. The file source leaves it unset, so the target line stands alone.
- **`unwatchPart(targets, text)`:** `unwatch <text>` calls it when the text is no target's key: the source's own narrower removal (one member of a watched set), applied in place to whatever the text matches, true when it matched. The file source leaves it unset: a file is one thing.

The daemon keeps `targets`, a map from the text the user typed to the object `parseTarget` returned, and saves it after every poll. A source writes its cursor onto each target object, or puts a new object under the same key: the file source keeps the last size there. The daemon adds nothing else to the state but the event counter.

An event is `{ kind, text, url }` plus any field the source adds. The daemon prepends `id` and `at`. The log line, pretty-printed here (the log holds it on one line):

```json
{
  "id": 17,
  "at": "2026-10-12T14:03:20Z",
  "kind": "changed",
  "text": "/var/log/build.log: 0 to 1097 bytes",
  "url": "file:///var/log/build.log"
}
```

One added field the daemon reads is `level`, so a source says what is wrong as alerts and keeps the rest readable as notes:

- **`alert`**, the default: delivered as a message.
- **`note`:** numbered, logged, counted, shown by `wait` and `status`, never delivered.

Rules a poll keeps:

- **It returns, it does not stream.** The events come back in one array. The daemon numbers and stamps them, appends them to the log, saves the state, then delivers.
- **It writes cursors on the way to returning.** A poll that throws is a failed poll: the daemon logs the reason and saves nothing the poll wrote, a cursor it moved before throwing included.
- **`busy` says which interval comes next.** True while something is pending or an event just happened, and the next poll comes after `interval`. False doubles the wait, up to `idleInterval`.
- **Text is the source's own words.** Identifiers, counts, states, URLs: never a line quoted from the polled system (below).

## Commands

Every source runs the same commands. The file source's `--help` (`<source.mts>` elsewhere on this page is your own source script):

```text usage=skills/session-events/scripts/examples/log-source.mts
usage: log-source.mts <command> [options]
  daemon [--interval <s>] [--mode bypass|prompting] [--id <name> [--pid <pid>]]
  watch <target> [the source's flags] [--id <name>]
  unwatch <target> | --all [--id <name>]
  wait [--since <id>] [--timeout <s>] [--id <name>]
  poll | status | stop [--id <name>]
the daemon serves the Claude Code session named by CLAUDE_CODE_MESSAGING_SOCKET and exits with it;
--id <name> names a file-sink daemon for a non-Claude agent instead, --pid <pid> ends it with that process;
--mode is the session's permission mode, carried in the envelope: bypass (the default) or prompting;
--interval is 5 s by default, 1 to 86400
targets: the absolute path of a file; an event when its size changes or it disappears
files: <dir>/<pid>-<start>.log-events.{state.json,events.jsonl,log} and <dir>/<pid>.log-events.sock for a session; <id>.log-events.* for a file sink;
  <dir> is $SESSION_EVENTS_DIR, else $XDG_RUNTIME_DIR/session-events, else $CLAUDE_CODE_TMPDIR/session-events-<uid>, else <os tmpdir>/session-events-<uid>, else /tmp/session-events-<uid>
prints: one message per poll with alerts, wrapped in <cross-session-message from="uds:<socket>" from-name="log-events" from-mode="<mode>"> and ending "automated notice from log-events; no reply needed";
  wait prints the new events as JSON lines, then cursor: <id>
exits: 0 ok (stop with no daemon running, and a second daemon start, are ok too); 2 usage, a state file that is not JSON, or no runtime directory;
       3 no daemon answers for this session: stderr names the socket and the background command that starts one; 4 wait only: the timeout passed with no newer line
```

What the fence does not spell out:

- **`watch`** saves the target and polls at once, so it returns after that poll. A second `watch` of the same text replaces the target, cursor included.
- **`unwatch`** of a text that is no target's key goes to the source's `unwatchPart`, after any poll in flight. A source without one answers `<text> is not watched`.
- **`poll`** runs one poll now, for tests and debugging.
- **`--interval`** moves the busy interval. The idle one never drops below it.
- **`--mode`:** The Envelope and the Text, below, says what the mode does and what a mismatch costs.
- **Usage, for exit 2:** `CLAUDE_CODE_MESSAGING_SOCKET` unset and no `--id`, a bad `--id`, `--pid` without `--id`, `--interval` off the scale, a target the source refuses.
- **Exit 3:** whichever command exits 3, the background command stderr names is the exact one that starts the daemon.

## The Envelope and the Text

A frame to a session's inbox is user-role text: the same channel the owner types in, with no data channel. Three rules follow.

- **The envelope names the sender and its mode.** The daemon wraps every message in the frame the specimen shows (`from`, `from-name`, `from-mode`), with `from_mode` on the frame too, the one shape the client renders as a named sender when measured against the other frame shapes. The attribute values escape `&`, `"`, `<`, and `>`.
- **The mode is the session's permission mode.** A session that bypasses permission prompts is `bypass`, the default, and one that asks is `prompting`. The receiver holds a frame whose mode does not match its own, so start the daemon with the mode of the session it serves.
- **Nothing in the text is quoted from the polled system.** A comment body or a log line in a message would read as something the owner wrote, so a source never puts one there: it says what moved and where (an identifier, a count, a state, a URL). An identifier that spells the closing tag gets a space before its bracket, and nothing else in the body is rewritten.

The daemon is the session's own child, so its frames are delivered with no permission hold, and it exits on its own when the session does. Started detached (`nohup`, `setsid`, `disown`, a shell that exits), it is a cross-session sender and every message is held (Gotchas below).

One poll's alerts are one message, at least 1.1 s after the one before, since the receiver drops a second frame from one sender within a second, and its notes stay in the log. The alerts are separated by a blank line, each its text and its URL, and the message ends `automated notice from <name>; no reply needed`.

## Lifecycle

- **Start:** the session runs `daemon` as a background task. The owner is the session whose inbox `CLAUDE_CODE_MESSAGING_SOCKET` names.
- **One only:** binding `<runtime-dir>/<pid>.<source>.sock` is the rule, and two sources of one session are two daemons. A second start finds the first answering, says so, and exits 0. A socket file nobody answers on was left by a crash and is removed once.
- **Poll:** every `interval` seconds while busy, and each quiet poll doubles the wait, up to `idleInterval`. At once on `watch`, and on a restart with saved targets. Each poll that returns is a log line with its event count and the next wait.
- **Trouble:** a failed poll is a log line. Three in a row are one event (Gotchas), with the log's path as its URL, and nothing more until a poll succeeds and three fail again.
- **Cap:** Claude Code ends a background task after two hours, the most it allows, so the daemon gets SIGTERM with the session still running. A restart keeps the event numbering (Gotchas).
- **Crash:** the log is appended before the state is saved, so a daemon killed between the two restarts from cursors a poll behind and reads that poll again: at most one poll is delivered twice, and none is lost. A daemon killed before delivering leaves the events in the log, where `status` and `wait` read them (Gotchas).
- **Stop:** the owner's pid gone (checked every second and before each poll) means finish the poll in flight, save, unlink the socket, exit. `stop`, SIGTERM, and SIGINT do the same at once.

### Subagents, Teammates, and Fleets

- **A local subagent** spawned with the Agent tool shares its session's inbox socket and pid (`CLAUDE_CODE_MESSAGING_SOCKET` and `CLAUDE_PID` are the session's, with `CLAUDE_CODE_CHILD_SESSION=1`). A `watch` run inside it reaches the session's daemon, and the events land with the session.
- **A teammate** from agent teams is a separate process with its own socket and runs its own daemon.
- **A fleet:** the lead's session runs the daemon and watches on behalf of everyone, and a builder never runs `watch` there. The `/orchestrator-mode` skill's page owns who runs the daemon and who watches. The lead forwards a line to a builder by one message when it wants that builder to act.

## Files

The runtime directory is the first candidate of the `<dir>` chain in the `--help` above, in that order, that the daemon can create as a private directory (mode 0700, owned by the user).

`SESSION_EVENTS_DIR` counts when set as an absolute path, `XDG_RUNTIME_DIR` and `CLAUDE_CODE_TMPDIR` when set, the OS temp dir honours `TMPDIR`, and `/tmp` is the last resort. None at all exits 2 asking for `SESSION_EVENTS_DIR`.

The files of a session's daemon (a file-sink daemon, below, names its files `<id>.<source>.` instead):

- **`<pid>.<source>.sock`:** the control socket, also the daemon's `from` address.
- **`<pid>-<start>.<source>.events.jsonl`:** the events log, one line per event, appended before the state is saved.
- **`<pid>-<start>.<source>.state.json`:** the targets with their cursors and the event counter, written tmp-then-rename.
- **`<pid>-<start>.<source>.log`:** the daemon's log, the first place to read when something is off.

`<start>` is the session's start token (its process start time from `/proc`, or its inbox socket's inode where there is no `/proc`). A later session that happens to get the same pid opens other files and starts from an empty state. Nothing compares owners.

## Without a Claude Code Inbox

Codex, the Copilot CLI, a shell, or a Claude Code session with no `CLAUDE_CODE_MESSAGING_SOCKET` names a file-sink daemon with `--id` and reads the log instead of receiving messages. The file sink is for non-Claude agents, and for a session whose inbox is gone (Gotchas). Start the daemon as that agent's own background job, then block on `wait`:

```bash
bun "<source.mts>" daemon --id codex-12
bun "<source.mts>" watch <target> --id codex-12
bun "<source.mts>" wait --id codex-12 --since 0 --timeout 540
```

A file-sink daemon runs until `stop`. `--pid <pid>` ends it with that process instead: pass the agent's own pid, never `$$` from a one-shot shell, which becomes the daemon's own pid when the shell execs it (the daemon refuses its own pid).

`wait` blocks in the foreground with a timeout under the tool's own cap. What its exit says to do next:

- **Exit 0:** it printed the new lines and `cursor: <id>`. Pass that cursor as the next `--since`.
- **Exit 4:** the timeout passed with nothing new. Re-arm.
- **Exit 3:** the daemon is gone. Start it again, then re-arm.

## Gotchas

**Held delivery notices in the session instead of the event text**

- **Means:** the daemon runs detached (`nohup`, `setsid`, a shell that exited), so it is a cross-session sender.
- **Do:** `stop`, then start it again as a background task of this session.

**`watch` exits 3 naming a socket and a command**

- **Means:** no daemon for this session and source.
- **Do:** run the printed command as a background task, then `watch` again.

**Exit 2: `CLAUDE_CODE_MESSAGING_SOCKET` is unset**

- **Means:** not a Claude Code session, or one without an inbox.
- **Do:** start a file-sink daemon with `--id`, and read it with `wait` (above).

**A `trouble` event naming the daemon log**

```text
<name>: the last 3 polls failed; read the daemon log for the reason
```

- **Means:** three polls in a row failed. The daemon keeps polling.
- **Do:** read the log. Fix what it names (the polled system, credentials, the network).

**The log ends `daemon <pid> stopped: SIGTERM` about two hours after the start, with the session still running**

- **Means:** the harness's two-hour cap on a background task.
- **Do:** start the daemon again with the same command. The saved targets carry on.

**The daemon stops on its own and its output says the inbox `is gone`, or `daemon` exits 2 saying so**

- **Means:** the session's inbox socket file was removed while the session ran (a temp sweep), so no message can reach it.
- **Do:** run the commands it prints: a file sink that ends with the session, `watch` of each target again under it, and `wait` as a background task from the last cursor. A restarted session gets messages again.

**A message arrives twice**

- **Means:** the daemon was killed between appending the log and saving the state, and the restart read that poll again.
- **Do:** nothing. At most one poll repeats.
