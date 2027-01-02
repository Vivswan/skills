// The live-writer probe's command-line scan beside its cwd scan. A process running from outside
// the tree that named it, or a file under it, on its command line (uv run --project <tree>,
// git -C <tree>, <tree>/.venv/bin/python) held no cwd there, lsof saw nothing, and the tree was
// removed under it. Without these the scan, its boundary rule, and its exclusions drift silently.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  type CommandLine,
  listingFault,
  type PsListing,
  type PsReading,
  readControl,
  readPsRow,
  referenceIn,
  settledListing,
  untrustedRow,
} from "../../../skills/worktree-hygiene/scripts/retire/writers.mts";
import { park } from "../../helpers/scratch-repo";
import {
  clean,
  EXIT_OK,
  EXIT_REFUSED,
  holds,
  holdsWork,
  lines,
  normalize,
  type Outcome,
  reachable,
  registeredThroughSymlink,
  removed,
  removedTree,
  retire,
  retireHarness,
  SCRIPT,
  type Spawned,
  spawnText,
  topicInTree,
  treeFate,
  writerNaming,
} from "./harness";

const { scenario } = retireHarness();

describe("retire-branch.mts live-writer probe, where a command line references the tree", () => {
  const tree = Buffer.from("/repo/.worktrees/wt");
  // The offset the reference is found at, or null: a sibling's name going on past the path
  // (/wt-2, /wt.bak, /wtfoo, /wt followed by a multibyte character) is no reference.
  const rows: Array<{ id: string; line: string; at: number | null }> = [
    { id: "the path alone", line: "/repo/.worktrees/wt", at: 0 },
    { id: "a file under it", line: "/repo/.worktrees/wt/.venv/bin/python -m pytest", at: 0 },
    { id: "an option's value", line: "uv run --project /repo/.worktrees/wt pytest", at: 17 },
    { id: "an option's joined value", line: "uv run --project=/repo/.worktrees/wt pytest", at: 17 },
    { id: "a path list's entry", line: "PYTHONPATH=/repo/.worktrees/wt:/usr/lib", at: 11 },
    { id: "a quoted word of a script", line: `sh -c 'cd "/repo/.worktrees/wt" && make'`, at: 11 },
    {
      id: "a sibling's name going on with a dash",
      line: "git -C /repo/.worktrees/wt-2 status",
      at: null,
    },
    {
      id: "a sibling's name going on with a dot",
      line: "tar cf x /repo/.worktrees/wt.bak",
      at: null,
    },
    { id: "a sibling's name going on with a letter", line: "ls /repo/.worktrees/wtfoo", at: null },
    { id: "a sibling's name going on past ASCII", line: "ls /repo/.worktrees/wt\u00e9", at: null },
    {
      id: "the path after a sibling's",
      line: "diff /repo/.worktrees/wt-2 /repo/.worktrees/wt",
      at: 27,
    },
    { id: "nothing of it", line: "bun test", at: null },
  ];

  test("the path ends at the line's end, a slash, or a delimiter, never inside a sibling's name", () => {
    const found = rows.map((row) => ({
      id: row.id,
      at: referenceIn(Buffer.from(row.line, "utf-8"), [tree])?.at ?? null,
    }));
    expect(found).toEqual(rows.map(({ id, at }) => ({ id, at })));
  });

  test("a reference under the registered spelling or the physical one is found, at that spelling's length", () => {
    const spellings = [Buffer.from("/mnt/data/wt"), Buffer.from("/home/user/wt")];
    expect([
      referenceIn(Buffer.from("cat /home/user/wt/x"), spellings),
      referenceIn(Buffer.from("cat /mnt/data/wt"), spellings),
      referenceIn(Buffer.from("cat /mnt/data/wt-2 /home/user/wt-2"), spellings),
    ]).toEqual([{ at: 4, length: 13 }, { at: 4, length: 12 }, null]);
  });

  test("a ps pid, stat, args row reads as a command, a skipped row, an unreadable one, or a torn one, and the machine's ps lists this process in that shape", async () => {
    const show = (reading: PsReading) =>
      reading.kind === "command"
        ? { ...reading, entry: { ...reading.entry, line: reading.entry.line.toString("utf-8") } }
        : reading;
    // Apple's ps prints `(name)` for a live process whose arguments it could not read, the
    // executable's name as the kernel keeps it, spaces included; an exiting process (E) prints
    // the same and is gone. A torn row is text with no pid and a space before it, digits or
    // not; blank rows are nothing.
    const hand = [
      "  4242 S+   uv run --project /repo/wt",
      "    1 Ss   /sbin/init",
      "    9 Z    (sleep)",
      "   10 SE   (sleep)",
      "    0 Rs   (kernel_task)",
      "  512 S    (python3)",
      "  513 S    (Code Helper)",
      "   17 S    ",
      "M^@ /repo/wt/base.txt",
      "123/repo/wt/base.txt",
      "2026",
      "   ",
      "",
    ].map((row) => show(readPsRow(Buffer.from(row))));
    const listed = await spawnText(
      ["ps", "-A", "-ww", "-o", "pid=", "-o", "stat=", "-o", "args="],
      { timeoutMs: 30_000 },
    );
    const own = listed.stdout
      .split("\n")
      .map((row) => readPsRow(Buffer.from(row)))
      .find((row) => row.kind === "command" && row.entry.pid === String(process.pid));
    expect({
      hand,
      ownListed: own !== undefined,
      ownHasArguments: own?.kind === "command" && own.entry.line.length > 0,
    }).toEqual({
      hand: [
        {
          kind: "command",
          entry: { pid: "4242", command: "uv", line: "uv run --project /repo/wt" },
        },
        { kind: "command", entry: { pid: "1", command: "init", line: "/sbin/init" } },
        { kind: "skipped" },
        { kind: "skipped" },
        { kind: "skipped" },
        { kind: "unreadable", pid: "512" },
        { kind: "unreadable", pid: "513" },
        { kind: "command", entry: { pid: "17", command: "", line: "" } },
        { kind: "torn" },
        { kind: "torn" },
        { kind: "torn" },
        { kind: "skipped" },
        { kind: "skipped" },
      ],
      ownListed: true,
      ownHasArguments: true,
    });
  }, 60_000);

  const entry = (pid: string, text: string): CommandLine => ({
    pid,
    command: "cat",
    line: Buffer.from(text, "utf-8"),
  });

  test("of two ps listings the first is judged when it read every live process, else the second, whatever it read", () => {
    const clean: PsListing = { lines: [entry("1", "/sbin/init")], unreadable: [], torn: false };
    const partial: PsListing = { lines: [], unreadable: ["512"], torn: false };
    const stillPartial: PsListing = { lines: [], unreadable: ["513"], torn: false };
    const tornOnce: PsListing = { lines: [], unreadable: [], torn: true };
    let retaken = 0;
    const again = (listing: PsListing) => (): PsListing => {
      retaken += 1;
      return listing;
    };
    const first = settledListing(clean, again(partial));
    const untouched = retaken;
    expect({
      first,
      untouched,
      second: settledListing(partial, again(clean)),
      neither: settledListing(partial, again(stillPartial)),
      torn: settledListing(tornOnce, again(clean)),
      retaken,
    }).toEqual({
      first: clean,
      untouched: 0,
      second: clean,
      neither: stillPartial,
      torn: clean,
      retaken: 3,
    });
  });

  test("a settled ps listing is refused for a live process it could not read, named by pid, or for a command line it broke across lines, and passes when it read every process whole", () => {
    const whole: PsListing = { lines: [entry("1", "/sbin/init")], unreadable: [], torn: false };
    expect([
      listingFault(whole),
      listingFault({ ...whole, unreadable: ["512"] }),
      listingFault({ ...whole, torn: true }),
    ]).toEqual([
      null,
      "ps could not read the command line of pid 512, a partial scan is not an all-clear",
      "ps broke a command line across lines, a partial scan is not an all-clear",
    ]);
  });

  // The marks vis(3)'s byte fallback usually leaves: a byte that is not UTF-8, a raw control
  // byte, the M^X and M-X forms (U+4E2D decoded, then 0x80, prints as `N- M^@`), or the octal
  // form of a meta space. A plain row is trusted, and every row is when the spellings are ASCII.
  test("a ps row bearing the byte fallback's marks is distrusted only when a spelling has a byte past ASCII", () => {
    const plain = entry("7", "cat /repo/wt");
    const marked = [
      { pid: "8", command: "x", line: Buffer.from([0x78, 0x20, 0xe9]) },
      entry("9", "cmd /repo/N-/file M^@"),
      entry("10", "cmd /repo/N-/file M--"),
      { pid: "11", command: "x", line: Buffer.from([0x78, 0x01, 0x79]) },
      entry("12", "cmd /repo/N-/file \\240"),
    ];
    const accented = [Buffer.from("/repo/caf\u00e9")];
    expect({
      plain: untrustedRow([plain], accented),
      marked: marked.map((row) => untrustedRow([plain, row], accented)),
      ascii: marked.map((row) => untrustedRow([plain, row], [Buffer.from("/repo/wt")])),
    }).toEqual({
      plain: null,
      marked: ["8", "9", "10", "11", "12"],
      ascii: [null, null, null, null, null],
    });
  });

  test("the control's row is trusted only when it shows every spelling as spelled: an unlisted or still-empty row is missing, an altered one is respelled", () => {
    const spellings = [Buffer.from("/repo/wt"), Buffer.from("/mnt/wt")];
    expect([
      readControl([entry("7", "cat - /repo/wt /mnt/wt")], "7", spellings),
      readControl([entry("8", "cat - /repo/wt /mnt/wt")], "7", spellings),
      readControl([entry("7", "")], "7", spellings),
      readControl([entry("7", "cat - /repo/wt /mnt/wt-2")], "7", spellings),
    ]).toEqual([
      { kind: "trusted" },
      { kind: "missing" },
      { kind: "missing" },
      { kind: "respelled", spelling: "/mnt/wt", line: "cat - /repo/wt /mnt/wt-2" },
    ]);
  });
});

describe("retire-branch.mts --worktree form, a writer named by its command line", () => {
  scenario(
    "REFUSE then REMOVE (--worktree): a process outside the tree naming a file in it is a writer, one naming a sibling path is not",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtnamed", "unlanded");
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      // All three stand in the workspace, outside the tree: only the command line tells them
      // apart. The file under the tree travels inside an inline JSON configuration, whose
      // other fields stay out of the refusal; the third process rewrote its title the way npm
      // does, one argument holding the whole invocation, and its command is the first word.
      const sibling = park(ws, join(`${tree}-2`, "base.txt"));
      const inside = park(
        ws,
        `{"args":["${join(tree, "base.txt")}"],"env":{"API_TOKEN":"EXAMPLE_ONLY"}}`,
      );
      const titled = Bun.spawn(
        ["bash", "-c", 'exec -a "$1" cat -', "bash", `npm run check ${tree} --token=EXAMPLE_ONLY`],
        { cwd: ws, stdin: "pipe", stdout: "pipe" },
      );
      // One byte echoed back proves cat runs under the rewritten name before the probe looks.
      titled.stdin.write("x");
      await titled.stdin.flush();
      await titled.stdout.getReader().read();
      let refused: Outcome;
      let allowed: Outcome;
      try {
        refused = await retire(ws, { repo, tree }, args);
        inside.kill("SIGKILL");
        titled.kill("SIGKILL");
        await Promise.all([inside.exited, titled.exited]);
        allowed = await retire(ws, { repo, tree }, args);
      } finally {
        inside.kill("SIGKILL");
        titled.kill("SIGKILL");
        sibling.kill("SIGKILL");
      }
      expect({ refused, allowed }).toEqual({
        refused: {
          status: EXIT_REFUSED,
          stdout: lines(holds("<ws>/wtnamed-tree"), reachable("refs/heads/topic")),
          stderr: holdsWork("<ws>/wtnamed-tree", [
            writerNaming("cat", "<ws>/wtnamed-tree/base.txt"),
            writerNaming("npm", "<ws>/wtnamed-tree"),
          ]),
          branch: "unchanged",
          tree: "present",
        },
        allowed: {
          status: EXIT_OK,
          stdout: lines(
            holds("<ws>/wtnamed-tree"),
            reachable("refs/heads/topic"),
            clean("<ws>/wtnamed-tree"),
            removed("<ws>/wtnamed-tree"),
            removedTree("<ws>/wtnamed-tree", "refs/heads/topic"),
          ),
          stderr: "",
          branch: "unchanged",
          tree: "absent",
        },
      });
    },
  );

  // An absolute registration is listed under its registered spelling; a relative one
  // (--relative-paths) is listed under its physical path, and its registered spelling lives in
  // the gitdir pointer alone. A tool given either spells it, and the probe must know both.
  const registrations: Array<{ id: string; name: string; relative: boolean; listedIn: string }> = [
    { id: "an absolute registration", name: "wtspelled", relative: false, listedIn: "before" },
    { id: "a relative registration", name: "wtrelative", relative: true, listedIn: "after" },
  ];
  for (const row of registrations) {
    scenario(
      `REFUSE (--worktree): a tree registered through a symlink is named under its registered spelling or its physical one, ${row.id}, an option's joined value included, and the refusal repeats no other argument`,
      async (ws) => {
        const { repo, registered, physical } = await registeredThroughSymlink(ws, row.name, {
          relative: row.relative,
        });
        // The token beside the path is a stranger's business and stays out of the refusal.
        const byRegistered = park(ws, "--", `--project=${registered}`, "--token=EXAMPLE_ONLY");
        const byPhysical = park(ws, join(physical, "base.txt"));
        let outcome: Outcome;
        try {
          outcome = await retire(ws, { repo, tree: physical }, [
            "--repo-root",
            repo,
            "--worktree",
            registered,
            "--execute",
          ]);
        } finally {
          byRegistered.kill("SIGKILL");
          byPhysical.kill("SIGKILL");
        }
        const listed = `<ws>/${row.listedIn}/${row.name}-tree`;
        expect(outcome).toEqual({
          status: EXIT_REFUSED,
          stdout: lines(
            holds(listed),
            reachable("refs/heads/main, refs/heads/topic, refs/remotes/origin/main"),
          ),
          stderr: holdsWork(listed, [
            writerNaming("cat", `<ws>/before/${row.name}-tree`),
            writerNaming("cat", `<ws>/after/${row.name}-tree/base.txt`),
          ]),
          branch: "unchanged",
          tree: "present",
        });
      },
    );
  }

  scenario(
    "REFUSE then REMOVE (--worktree): the run's own command line and its ancestors' name the tree and are no writers, a stranger's is",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtinvoked", "unlanded");
      // The invocation a session types: a shell outside the tree whose arguments name it, as
      // the run's own do. The paths travel as positional parameters, never spliced into the
      // -c string, and the trailing exit keeps the shell from replacing itself with the run
      // (bash and zsh exec a lone command), so an ancestor is there to exclude. The stranger,
      // then killed, proves the scan live meanwhile.
      const invoke = (): Promise<Spawned> =>
        spawnText(
          [
            "sh",
            "-c",
            '"$1" "$2" --repo-root "$3" --worktree "$4" --execute; exit $?',
            "sh",
            process.execPath,
            SCRIPT,
            repo,
            tree,
          ],
          { cwd: ws, timeoutMs: 120_000 },
        );
      // The tree's fate is read from disk after each run, as retire() reads it.
      const outcome = async (): Promise<Spawned & { tree: "present" | "absent" | "none" }> => {
        const run = await invoke();
        return {
          status: run.status,
          stdout: normalize(run.stdout, ws),
          stderr: normalize(run.stderr, ws),
          tree: treeFate(tree),
        };
      };
      const stranger = park(ws, tree);
      let refused: Awaited<ReturnType<typeof outcome>>;
      try {
        refused = await outcome();
      } finally {
        stranger.kill("SIGKILL");
      }
      await stranger.exited;
      const allowed = await outcome();
      expect({ refused, allowed }).toEqual({
        refused: {
          status: EXIT_REFUSED,
          stdout: lines(holds("<ws>/wtinvoked-tree"), reachable("refs/heads/topic")),
          stderr: holdsWork("<ws>/wtinvoked-tree", [writerNaming("cat", "<ws>/wtinvoked-tree")]),
          tree: "present",
        },
        allowed: {
          status: EXIT_OK,
          stdout: lines(
            holds("<ws>/wtinvoked-tree"),
            reachable("refs/heads/topic"),
            clean("<ws>/wtinvoked-tree"),
            removed("<ws>/wtinvoked-tree"),
            removedTree("<ws>/wtinvoked-tree", "refs/heads/topic"),
          ),
          stderr: "",
          tree: "absent",
        },
      });
    },
  );
});
