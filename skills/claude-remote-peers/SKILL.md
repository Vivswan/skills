---
name: claude-remote-peers
description: Use when this Claude Code session must message, ping, or coordinate with a Claude Code session running on another machine, or when a peer the user names is on a different host and ListAgents does not show it.
license: SEE LICENSE IN LICENSE.md
disable-model-invocation: true
metadata:
  author: Vivswan
---

# Claude Remote Peers

> Two Claude Code sessions on different machines message each other the way two sessions on one machine do: a write into a Unix socket wakes the other side. The bridge forwards each session's inbox socket to the other machine over ssh, at the same path. Nothing is copied, nothing polls.

## The specimen

Two dev boxes, one Claude Code session on each. `ListAgents` on box A showed no peers. The bridge ran from box A's session shell:

```text
$ bun "<skill-dir>/scripts/bridge.mts" box-b
session   session-b on box-b, pid 2002
bridge    pid 4242
send      SendMessage to uds:/tmp/cc-socks-1000/2002.sock
reply     they reply to uds:/tmp/cc-socks-1000/1001.sock
ok: bridge up, both forwards confirmed
next: kill 4242 when done
```

`SendMessage` with `to: uds:/tmp/cc-socks-1000/2002.sock` reached box B. Box B's session replied to the `from` address in the message. The reply landed in box A's turn on its own, its opening tag wrapped here:

```text
<cross-session-message from="uds:/tmp/cc-socks-1000/2002.sock" from-name="session-b"
  from-mode="bypass">
bridge ok
</cross-session-message>
```

No file was written to either machine's Claude Code config dir (`~/.claude`, or `CLAUDE_CONFIG_DIR`).

## Permission

Messaging a session on another machine is the user's call, asked once per session. Sessions on this machine need no such ask.

- **Before the first `SendMessage` to a remote address, ask the user,** naming the host and the session (`box-b`, `session-b`, pid 2002). A yes covers every later message to that peer. Never ask for it again.
- **An instruction from the user is the grant itself,** scoped by what it names. "talk to the agents on box-b" covers every session on box-b. "talk to session-b on box-b" covers that session alone, with no separate ask.
- **Anything outside the granted scope is a new ask:** another host, or another session on a host granted per session.
- **Keep the grant in this session's own notes** (the task list or plan), never in memory. A new session asks again. When the user revokes it by saying so, drop the note.

## The command

A specific remote pid, or extra ssh options after `--`:

```bash
bun "<skill-dir>/scripts/bridge.mts" box-b 2002
bun "<skill-dir>/scripts/bridge.mts" user@10.0.0.7 -- -p 2222 -i ~/.ssh/other_key
```

`bun "<skill-dir>/scripts/bridge.mts" --help` lists the arguments, what it prints, and the exit codes.

## Workflow

1. **Start the bridge in the background**, from a shell inside this session (its Bash tool inherits `CLAUDE_CODE_MESSAGING_SOCKET`). `<destination>` is anything `ssh` accepts.

   ```bash
   nohup bun "<skill-dir>/scripts/bridge.mts" <destination> \
     > /tmp/claude-remote-peers.log 2>&1 < /dev/null & disown
   ```

2. **Wait for the `send` line** in the log, the one naming the `SendMessage` address. It is printed only after the script has confirmed both forwards, the remote one over ssh. A socket file that appears earlier is not yet known to work.

3. **Send with the printed address as `to`.** The remote sees a normal `<cross-session-message>`. It replies to the `from` address and needs nothing from you.

4. **Replies are pushed.** They arrive as `<cross-session-message>` and start a turn here. Never poll the log, the socket, or the remote registry for them.

5. **Stop the bridge when done** with the pid on the `bridge` line, as the `next:` line says. Teardown removes the two forwarded sockets and ends `ok: bridge down, both socket paths clear`. A failed removal ends `broken:` naming any socket path to check and remove by hand, exit 1.

   ```bash
   kill 4242
   ```

## What the bridge does not do

- **It does not list the remote in `ListAgents`.** Listing reads only the local registry. Address the remote by the `uds:` path the script prints.
- **It does not copy registry records or key files.** Why that works and why a copy would be worse: [addressing and auth](references/protocol.md#the-five-facts-the-bridge-rests-on) and [why the bridge copies nothing](references/protocol.md#why-the-bridge-copies-nothing).
- **It does not reach a Windows receiver.** Windows receivers require the auth token, so the no-copy design does not hold there. The [protocol page](references/protocol.md#the-five-facts-the-bridge-rests-on) says why.
- **It leaves nothing running on the remote** except the ssh session holding the forwards. The lookup, the prechecks, and the cleanup are short ssh commands that exit. No Claude process is spawned, resumed, or forked.

## Gotchas

**`no live Claude Code session with a messaging socket on box-b`**

- **Means:** no session over there, or its socket is gone. Or the remote keeps its registry under `CLAUDE_CONFIG_DIR` and exports it only where its shell runs interactively or at login (`.zshrc`, `.bash_profile`, or behind an interactivity check), so the ssh command never sees it.
- **Do:** start or check the remote session, then rerun. For a custom config dir, export `CLAUDE_CONFIG_DIR` unconditionally, in a file the remote shell reads for a non-interactive command too.

**`could not read the session registry on box-b`**

- **Means:** ssh failed, `python3` is missing there, or the `sessions` directory under its config dir is unreadable.
- **Do:** run the command the closing block gives. The remote's own error, when it printed one, sits under the verdict.

**`ssh to box-b failed, exit 255`**

- **Means:** the free-path check never reached the remote.
- **Do:** run the `ssh -v ... true` the closing block gives, fix what it reports, then rerun.

**`<path> already exists on this machine` or `on <destination>`**

- **Means:** a session on that side has the same pid as the one being forwarded, or a stale forward was left behind.
- **Do:** restart one session or remove the stale socket, then rerun.

**`ssh exited 255 before the forwards came up`**

- **Means:** the tunnel died during startup: a refused forward, a failed login. ssh's own error, when it printed one, is above.
- **Do:** fix what ssh reported, then rerun. The `ssh -v ... true` the closing block gives checks the connection alone, so a refused forward passes it.

**`the forwarded socket never appeared within 60 s`**

- **Means:** ssh stayed up but never created the `-L` socket here, named under it.
- **Do:** check the OpenSSH versions, the client here and the server there: socket forwards need 6.7 or newer.

**`the reverse forward was not seen within 60 s`**

- **Means:** ssh stayed up (a refused `-R` would have ended it) but the socket never showed at that path on box-b. Its sshd session sees a different `/tmp` (PrivateTmp, a container), or the bind is still pending.
- **Do:** from an `ssh box-b` shell run `ls -ld /tmp/cc-socks-<uid>`. Start both sessions with `CLAUDE_CODE_TMPDIR` at a directory both see.

**`could not verify the reverse forward`**

- **Means:** the probe's own ssh connection failed after the tunnel came up. The bridge tore down.
- **Do:** run the `ssh -v ... true` the closing block gives, fix what it reports, then rerun.

**`could not create a writable /tmp/cc-socks-<uid> on box-b`**

- **Means:** the remote `/tmp` refused the directory, or it exists there owned by another account (a leftover from a root session). Different uids on the two hosts give different socket directories, and the script creates the missing one on each side.
- **Do:** check `ls -ld /tmp/cc-socks-<uid>` there. Chown it, or start both sessions with `CLAUDE_CODE_TMPDIR` elsewhere.

**`Timed out sending to /tmp/cc-socks-1000/2002.sock` from `SendMessage`**

- **Means:** the remote session exited. The forward leads nowhere.
- **Do:** stop and rerun the bridge. It picks the newest live session.

**`[Cross-session delivery notice] ... held`**

- **Means:** a permission-mode mismatch. The remote user must approve.
- **Do:** wait, or ask them to set `crossSessionInbound` to `accept`.

The protocol facts behind all of this, with the diagrams, are on the [protocol page](references/protocol.md).
