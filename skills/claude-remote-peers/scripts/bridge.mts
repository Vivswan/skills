#!/usr/bin/env bun
// Bridge Claude Code cross-session messaging to a session on another machine over SSH.
// The command line is USAGE below; `--help` prints it.
//
// Run from a shell inside a Claude Code session (it sets CLAUDE_CODE_MESSAGING_SOCKET).
// Nothing is copied between the machines. Each session's inbox socket is forwarded to
// the other machine at the path it has at home, because a reply goes to the absolute
// socket path found in the message's `from` field.

import { lstatSync, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { $ } from "bun";

const SYNOPSIS = "bridge.mts <ssh-destination> [remote-pid] [-- <extra ssh options>]";
const USAGE = [
  `usage: ${SYNOPSIS}`,
  "  run from a shell inside a Claude Code session, which sets CLAUDE_CODE_MESSAGING_SOCKET",
  "  stays up until ssh exits or a signal arrives",
  "  <ssh-destination>       anything ssh accepts",
  "  [remote-pid]            a live session's pid there, else the newest live session",
  "  -- <extra ssh options>  for every ssh call the bridge makes",
  "  --help, -h              as the first argument",
  "prints: session   the remote session by name, host, and pid",
  "        bridge    this process's pid",
  "        send      the uds: address to give SendMessage, once both forwards are confirmed",
  "        reply     the uds: address they reply to, this session's inbox forwarded there",
  "        ok: bridge up, with kill <pid> as the next step",
  "        teardown  why the bridge stopped, once it stops",
  "        ok: bridge down, both socket paths clear, on a clean shutdown",
  "        broken: bridge down, both socket paths clear, on a tunnel failure",
  "        broken: bridge down, cleanup failed, naming any socket path to remove by hand",
  "        a failing block, at setup or teardown, goes to stderr with its next step",
  "        a warning on stderr for each registry record the lookup could not read or inspect",
  "exits:  0  clean shutdown: a signal, or ssh exited 0",
  "        1  a setup, tunnel, or cleanup failure",
].join("\n");
const LABEL_WIDTH = 10;
const PLAIN_SHELL_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/;
const FIX_THEN_RERUN = "fix what that reports, then rerun";
const CONNECTION_FLAGS = [
  "-o",
  "ControlPath=none", // a shared master would hold the forwards past teardown
  "-o",
  "BatchMode=yes",
  "-o",
  "ConnectTimeout=10", // bounds each handshake; ServerAliveInterval only covers an open session
];

type SessionRecord = {
  pid: number;
  name: string;
  startedAt: number;
  messagingSocketPath: string;
};

/** What a run ends on. */
type Verdict = {
  fact: string;
  detail?: string[];
  next?: string;
};

const args = parseArgs(process.argv.slice(2));
const localSocket = requireSessionSocket();
const ssh = [
  "ssh",
  ...CONNECTION_FLAGS,
  "-o",
  "ExitOnForwardFailure=yes",
  "-o",
  "ServerAliveInterval=30",
  ...args.sshOptions,
];
const sshCommand = [
  ...ssh,
  // The short commands (lookup, precheck, probe, cleanup) drop any forward the user's ssh
  // config adds for this host; a LocalForward there would collide with the tunnel's copy.
  "-o",
  "ClearAllForwardings=yes",
];

const remote = await pickRemoteSession(await listLiveRemoteSessions(), args.remotePid);
const remoteSocket = remote.messagingSocketPath;
let socketTaken: boolean;
try {
  socketTaken = socketPresent(remoteSocket);
} catch (error) {
  exitWith("broken", unreadableSocket(error));
}
if (socketTaken) {
  exitWith("refused", {
    fact: `${remoteSocket} already exists on this machine`,
    detail: [
      "a local session has the same pid as the remote one, or a stale forward was left behind",
    ],
    next: "restart one session, or remove the stale socket, then rerun",
  });
}
await prepareRemoteSocketPath();
mkdirSync(dirname(remoteSocket), { recursive: true, mode: 0o700 });

// From here on ssh may have bound a socket on either side, so every exit, a signal
// included, goes through shutdown().
let shuttingDown = false;
const tunnel = openTunnel();
process.on("SIGINT", () => shutdown({ fact: "stopped by SIGINT" }, 0));
process.on("SIGTERM", () => shutdown({ fact: "stopped by SIGTERM" }, 0));
await waitForForwards();
step("session", `${remote.name} on ${args.destination}, pid ${remote.pid}`);
step("bridge", `pid ${process.pid}`);
step("send", `SendMessage to uds:${remoteSocket}`);
step("reply", `they reply to uds:${localSocket}`);
console.log(
  closing("ok", {
    fact: "bridge up, both forwards confirmed",
    next: `kill ${process.pid} when done`,
  }),
);

const sshExit = await tunnel.exited;
await shutdown(sshExitVerdict(sshExit), sshExit === 0 ? 0 : 1);

// ---------------------------------------------------------------------------

function parseArgs(argv: string[]) {
  const dash = argv.indexOf("--");
  const own = dash === -1 ? argv : argv.slice(0, dash);
  const sshOptions = dash === -1 ? [] : argv.slice(dash + 1);
  const [destination, remotePid] = own;
  if (destination === "--help" || destination === "-h") {
    console.log(USAGE);
    process.exit(0);
  }
  if (!destination) {
    exitWith("usage", {
      fact: "<ssh-destination> is required",
      detail: [SYNOPSIS],
      next: "rerun with --help",
    });
  }
  return { destination, remotePid, sshOptions };
}

function requireSessionSocket(): string {
  const value = process.env.CLAUDE_CODE_MESSAGING_SOCKET;
  if (!value) {
    exitWith("broken", {
      fact: "CLAUDE_CODE_MESSAGING_SOCKET is not set",
      next: "run this from a Claude Code session's shell",
    });
  }
  return value;
}

// Whether anything sits at `path`, by lstat: a socket is never followed, and a dangling link there
// is in the way as a socket would be. ENOENT and ENOTDIR are the two absences. Any other error
// (EACCES, ELOOP) is thrown, never read as a free path: the setup reports it through exitWith,
// the wait through shutdown.
function socketPresent(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw error;
  }
}

// The lookup runs as a python program fed on stdin, so the remote account's login shell
// (bash, zsh, fish) plays no part in parsing. A registry record can outlive its session,
// so a session counts as live only when its pid answers a signal-0 and its inbox socket
// still exists. A record that cannot be parsed or inspected is reported, never silently dropped.
async function listLiveRemoteSessions(): Promise<SessionRecord[]> {
  const program = `
import json, os, stat, sys
config_dir = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~/.claude")
sessions = os.path.join(config_dir, "sessions")
try:
    names = sorted(n for n in os.listdir(sessions) if n.endswith(".json"))
except FileNotFoundError:
    names = []  # Claude Code never ran here: an empty registry, not a failed read
except OSError as e:
    print(f"cannot read {sessions}: {e}", file=sys.stderr)
    sys.exit(2)
for path in (os.path.join(sessions, n) for n in names):
    try:
        with open(path) as f:
            record = json.load(f)
        pid, sock = record["pid"], record["messagingSocketPath"]
        if not (isinstance(pid, int) and isinstance(sock, str)):
            raise ValueError("pid or messagingSocketPath has the wrong type")
    except Exception as e:
        print(f"warning: the registry record {path} could not be read, {e}", file=sys.stderr)
        continue
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        continue
    except PermissionError:
        pass  # another account's process: alive, which is all the probe asks
    try:
        if not stat.S_ISSOCK(os.stat(sock).st_mode):
            continue
    except FileNotFoundError:
        continue
    except OSError as e:
        print(f"warning: the socket {sock} named by {path} could not be inspected, {e}", file=sys.stderr)
        continue
    print(json.dumps(record))
`;
  const result = await $`${sshCommand} ${args.destination} python3 - < ${new Response(program)}`
    .quiet()
    .nothrow();
  const warnings = stderrLines(result.stderr);
  if (result.exitCode !== 0) {
    exitWith("broken", {
      fact: `could not read the session registry on ${args.destination}, exit ${result.exitCode}`,
      detail: [...warnings, "to check ssh and python3 there:", `  ${sshHint("python3 --version")}`],
      next: "fix what is reported above, then rerun",
    });
  }
  if (warnings.length > 0) console.error(warnings.join("\n"));
  return result.stdout
    .toString()
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function pickRemoteSession(
  live: SessionRecord[],
  wantedPid?: string,
): Promise<SessionRecord> {
  const newest = live.sort((a, b) => b.startedAt - a.startedAt)[0];
  if (newest === undefined) {
    exitWith("broken", {
      fact: `no live Claude Code session with a messaging socket on ${args.destination}`,
      next: "start or check the remote session, then rerun",
    });
  }
  if (wantedPid === undefined) return newest;

  const match = live.find((r) => String(r.pid) === wantedPid);
  if (!match) {
    exitWith("broken", {
      fact: `pid ${wantedPid} is not a live session on ${args.destination}`,
      detail: live.map((r) => `live: ${r.pid} ${r.name}`),
      next: "pass one of the live pids, or none for the newest session",
    });
  }
  return match;
}

// Our inbox is forwarded to the remote at its home path. With different uids the socket
// directories differ (/tmp/cc-socks-<uid>), so the directory is created there; and the
// path must be free, or teardown would later delete a socket that belongs to a remote session.
async function prepareRemoteSocketPath() {
  // One string, so the remote shell sees the whole conditional; interpolated as separate
  // words, Bun's shell would run the `&&` and the `test` on this machine. Distinct exit
  // codes keep "occupied" apart from "no writable directory" and ssh failures. `mkdir -p`
  // accepts a directory that already exists, so writability is checked as well: a leftover
  // owned by another account would otherwise surface later as a failed reverse forward.
  const dir = shellQuote(dirname(localSocket));
  const remoteCommand = `mkdir -p -m 700 ${dir} && test -w ${dir} || exit 3; test ! -e ${shellQuote(localSocket)} || exit 4`;
  const result = await $`${sshCommand} ${args.destination} ${remoteCommand}`.quiet().nothrow();
  if (result.exitCode === 0) return;
  if (result.exitCode === 4) {
    exitWith("refused", {
      fact: `${localSocket} already exists on ${args.destination}`,
      detail: ["a session there has this pid, or a stale forward was left behind"],
      next: "restart one session, or remove the stale socket there, then rerun",
    });
  }
  const detail = stderrLines(result.stderr);
  if (result.exitCode === 3) {
    if (detail.length === 0) detail.push("it exists but is not writable by that account");
    detail.push("its owner:", `  ${directoryListing()}`);
    exitWith("broken", {
      fact: `could not create a writable ${dirname(localSocket)} on ${args.destination}`,
      detail,
      next: "chown it, or start both sessions with CLAUDE_CODE_TMPDIR elsewhere",
    });
  }
  exitWith("broken", {
    fact: `ssh to ${args.destination} failed, exit ${result.exitCode}`,
    detail: [...detail, ...connectionCheck()],
    next: FIX_THEN_RERUN,
  });
}

function openTunnel() {
  const forwardTheirInboxHere = ["-L", `${remoteSocket}:${remoteSocket}`];
  const forwardOurInboxThere = ["-R", `${localSocket}:${localSocket}`];
  return Bun.spawn(
    [...ssh, "-N", ...forwardTheirInboxHere, ...forwardOurInboxThere, args.destination],
    {
      stdout: "inherit",
      stderr: "inherit",
    },
  );
}

// Exit 1 is `test` saying the socket is not there yet; anything else is the probe's own ssh failing.
async function reverseForwardUp(): Promise<boolean> {
  const reverse = await $`${sshCommand} ${args.destination} ${`test -S ${shellQuote(localSocket)}`}`
    .quiet()
    .nothrow();
  if (reverse.exitCode === 0) return true;
  if (reverse.exitCode === 1) return false;
  return shutdown(
    {
      fact: `could not verify the reverse forward on ${args.destination}, ssh exit ${reverse.exitCode}`,
      detail: [...stderrLines(reverse.stderr), ...connectionCheck()],
      next: FIX_THEN_RERUN,
    },
    1,
  );
}

function forwardsTimeout(localBound: boolean): Verdict {
  if (localBound) {
    return {
      fact: "the reverse forward was not seen within 60 s",
      detail: [
        "ssh is up",
        `${localSocket} is not visible to the probe at that path on ${args.destination}`,
        "a different /tmp view, or a bind still pending",
        "the remote shell's view of its directory:",
        `  ${directoryListing()}`,
      ],
      next: "start both sessions with CLAUDE_CODE_TMPDIR at a directory both machines see",
    };
  }
  return {
    fact: "the forwarded socket never appeared within 60 s",
    detail: [
      "ssh is up",
      `${remoteSocket} is not here`,
      "socket forwards need OpenSSH 6.7 or newer, the client here and the server there",
    ],
    next: `check the OpenSSH versions here and on ${args.destination}, then rerun`,
  };
}

// One reading of the -L socket per tick, so the timeout reason names what the tick saw. A path
// that cannot be read ends the bridge with the reason, as a failed probe of the -R side does.
async function localSocketBound(): Promise<boolean> {
  try {
    return socketPresent(remoteSocket);
  } catch (error) {
    return shutdown(unreadableSocket(error), 1);
  }
}

// ssh creates the -L socket before it learns whether the server accepted the -R, so the
// local socket alone is not proof. Ready means all three at once: ssh still running, the
// -L socket here, the -R socket on the remote. Until the deadline a missing one is "not yet".
async function waitForForwards() {
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (shuttingDown) await new Promise(() => {}); // a signal began teardown; it ends the process
    if (tunnelDown()) await shutdown(startupEndVerdict(), 1);
    const localBound = await localSocketBound();
    const reverseBound = localBound && (await reverseForwardUp());
    if (tunnelDown()) continue; // ssh died during the probe: the next pass reports it
    if (reverseBound) return;
    if (Date.now() > deadline) await shutdown(forwardsTimeout(localBound), 1);
    await Bun.sleep(500);
  }
}

// The tunnel ended before the forwards came up: an exit has ssh's own words to act on, a signal
// has none.
function startupEndVerdict(): Verdict {
  const fact = `${tunnelEnd()} before the forwards came up`;
  if (tunnel.signalCode !== null) {
    return { fact, next: "check why ssh was killed, then rerun" };
  }
  return {
    fact,
    detail: [
      "ssh's own error, when it printed one, is above",
      ...connectionCheck("to check the connection alone:"),
    ],
    next: "fix what ssh reported, then rerun",
  };
}

function sshExitVerdict(code: number): Verdict {
  if (code === 0) return { fact: "ssh exited 0" };
  return { fact: tunnelEnd(), next: "rerun the bridge once the remote is reachable" };
}

function tunnelDown(): boolean {
  return tunnel.exitCode !== null || tunnel.signalCode !== null;
}

function tunnelEnd(): string {
  if (tunnel.signalCode !== null) return `ssh was killed by ${tunnel.signalCode}`;
  return `ssh exited ${tunnel.exitCode}`;
}

// Cleanup clears the two socket paths with rm -f on each side. It never learns whether a socket
// stood there, so the verdict says the paths are clear, or which one may still hold something.
// The whole block prints once cleanup has run, on one stream: stdout for a clean stop, stderr
// for a failure, so a reader of either stream sees the reason beside the verdict.
async function shutdown(reason: Verdict, exitCode: number): Promise<never> {
  if (shuttingDown) return new Promise(() => {}); // the first caller's teardown ends the process
  shuttingDown = true;
  tunnel.kill();
  // Both halves run whatever the other did: a local socket that cannot be removed (its directory
  // lost its permission) must not leave the remote one behind.
  const localCleanup = removeLocalSocket();
  const remoteCleanup =
    await $`${sshCommand} ${args.destination} ${`rm -f ${shellQuote(localSocket)}`}`
      .quiet()
      .nothrow();

  const failures: { reason: string[]; path: string }[] = [];
  if (remoteCleanup.exitCode !== 0) {
    const reason = `remote cleanup failed, ssh exit ${remoteCleanup.exitCode}`;
    failures.push({
      reason: [reason, ...stderrLines(remoteCleanup.stderr)],
      path: `${localSocket} on ${args.destination}`,
    });
  }
  if (localCleanup !== null) {
    failures.push({
      reason: [`local cleanup failed: ${localCleanup}`],
      path: `${remoteSocket} here`,
    });
  }

  const lines = ["", stepLine("teardown", reason.fact)];
  for (const line of reason.detail ?? []) lines.push(`  ${line}`);

  if (failures.length > 0) {
    const detail = failures.flatMap((f) => [...f.reason, `${f.path} may still be there`]);
    if (reason.next !== undefined) detail.push(`after that: ${reason.next}`);
    const next =
      failures.length === 1
        ? "check that path, and remove it by hand"
        : "check both paths, and remove them by hand";
    lines.push(closing("broken", { fact: "bridge down, cleanup failed", detail, next }));
    console.error(lines.join("\n"));
    process.exit(1);
  }

  if (exitCode === 0) {
    lines.push(closing("ok", { fact: "bridge down, both socket paths clear" }));
    console.log(lines.join("\n"));
    process.exit(0);
  }

  lines.push(
    closing("broken", { fact: "bridge down, both socket paths clear", next: reason.next }),
  );
  console.error(lines.join("\n"));
  process.exit(1);
}

// `force` forgives a socket that is already gone, nothing else; what else went wrong is returned.
function removeLocalSocket(): string | null {
  try {
    rmSync(remoteSocket, { force: true });
    return null;
  } catch (error) {
    return String(error);
  }
}

// Paths inside a command string are parsed again by the remote login shell, so they are
// single-quoted there (a space in CLAUDE_CODE_TMPDIR is otherwise split into two words).
function shellQuote(path: string): string {
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

// A command the reader can paste into their own shell. It opens the bridge's own connection, and
// the caller's ssh options ride along, so a port or a key given after `--` reaches the diagnostic
// too. Each word is quoted where that shell would split it, and the remote command whole, since
// ssh joins its words with spaces before the remote shell parses them again.
function sshHint(remoteCommand: string, flags: string[] = []): string {
  const own = [...args.sshOptions, args.destination].map(shellWord);
  const plain = remoteCommand.split(" ").every((word) => PLAIN_SHELL_WORD.test(word));
  const command = plain ? remoteCommand : `"${remoteCommand.replace(/(["$`\\])/g, "\\$1")}"`;
  return ["ssh", ...flags, ...CONNECTION_FLAGS, ...own, command].join(" ");
}

// lstat failed on the remote socket's path: a parent directory the bridge may not search, or a
// symlink loop. The error names which.
function unreadableSocket(error: unknown): Verdict {
  return {
    fact: `cannot read ${remoteSocket}`,
    detail: [String(error)],
    next: "fix what the error names, then rerun",
  };
}

function shellWord(word: string): string {
  return PLAIN_SHELL_WORD.test(word) ? word : shellQuote(word);
}

function connectionCheck(label = "to check the connection:"): string[] {
  return [label, `  ${sshHint("true", ["-v"])}`];
}

function directoryListing(): string {
  return sshHint(`ls -ld ${shellWord(dirname(localSocket))}`);
}

function stderrLines(stderr: Buffer): string[] {
  const text = stderr.toString().trim();
  return text === "" ? [] : text.split("\n");
}

function stepLine(label: string, fact: string): string {
  return `${label.padEnd(LABEL_WIDTH)}${fact}`;
}

function step(label: string, fact: string): void {
  console.log(stepLine(label, fact));
}

function closing(word: "ok" | "refused" | "broken" | "usage", verdict: Verdict): string {
  const lines = [`${word}: ${verdict.fact}`];
  for (const line of verdict.detail ?? []) lines.push(`  ${line}`);
  if (verdict.next !== undefined) lines.push(`next: ${verdict.next}`);
  return lines.join("\n");
}

function exitWith(word: "refused" | "broken" | "usage", verdict: Verdict): never {
  console.error(closing(word, verdict));
  process.exit(1);
}
