import { describe, expect } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { park } from "../../helpers/scratch-repo";
import {
  block,
  buildRepo,
  clean,
  commitOnBranch,
  detachedAt,
  EXIT_BROKEN,
  EXIT_OK,
  EXIT_REFUSED,
  git,
  gitBytes,
  gitStatus,
  holds,
  holdsWork,
  lines,
  listIgnored,
  type Outcome,
  onPath,
  probeBroken,
  reachable,
  rehearsedTree,
  removed,
  removedTree,
  retire,
  retireHarness,
  rev,
  sh,
  shimDir,
  spawnText,
  topicInTree,
  wouldRemove,
  writerAt,
} from "./harness";

const { scenario, rootless } = retireHarness();

describe("retire-branch.mts --worktree form, what the tree holds", () => {
  scenario("REFUSE (--worktree): a DIRTY tree blocks the removal", async (ws) => {
    const { repo, tree } = await topicInTree(ws, "wtdirty", "unlanded");
    writeFileSync(join(tree, "scratch.txt"), "unsaved work\n");
    const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
    expect(await retire(ws, { repo, tree }, args)).toEqual({
      status: EXIT_REFUSED,
      stdout: lines(holds("<ws>/wtdirty-tree"), reachable("refs/heads/topic")),
      stderr: holdsWork("<ws>/wtdirty-tree", ["1 uncommitted change:", "  ?? scratch.txt"]),
      branch: "unchanged",
      tree: "present",
    });
  });

  scenario(
    "REFUSE (--worktree): a cherry-pick between picks is in progress though status reads clean",
    async (ws) => {
      const { repo } = await buildRepo(ws, "wtsequencer");
      await commitOnBranch(repo, "topic", "a.txt", "A\n");
      await commitOnBranch(repo, "topic", "a.txt", "AB\n");
      const tree = join(ws, "wtsequencer-tree");
      await git(repo, "worktree", "add", "-q", "-b", "other", tree);
      writeFileSync(join(tree, "a.txt"), "other\n");
      await git(tree, "add", "-A");
      await git(tree, "commit", "-qm", "other");
      // The first pick conflicts; a resolution committed BY HAND (not --continue) clears
      // CHERRY_PICK_HEAD and leaves only the sequencer holding the second pick.
      await gitStatus(tree, "cherry-pick", "topic~1", "topic");
      writeFileSync(join(tree, "a.txt"), "resolved\n");
      await git(tree, "add", "-A");
      await git(tree, "commit", "-qm", "resolved by hand");
      const cleanTree = (await git(tree, "status", "--porcelain", "-uall")).trim() === "";
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect({ cleanTree, ...(await retire(ws, { repo, tree, branch: "other" }, args)) }).toEqual({
        cleanTree: true,
        status: EXIT_REFUSED,
        stdout: lines(
          "worktree  <ws>/wtsequencer-tree holds refs/heads/other at <sha1>, the branch stays",
          reachable("refs/heads/other"),
        ),
        stderr: holdsWork("<ws>/wtsequencer-tree", [
          "an operation is in progress, sequencer is present",
        ]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a writer is found behind lsof's hex escapes, and a control character in the path is refused before lsof runs",
    async (ws) => {
      const { repo } = await buildRepo(ws, "wtescaped");
      const newline = join(ws, "wt\nline-tree");
      const accented = join(ws, "wtcaf\u00e9-tree");
      await git(repo, "worktree", "add", "-q", newline, "topic");
      await git(repo, "worktree", "add", "-q", "--detach", accented, "topic");
      const anchors = "refs/heads/main, refs/heads/topic, refs/remotes/origin/main";
      const inNewline = park(newline);
      const inAccented = park(accented);
      let escaped: Outcome;
      let accentedUnderC: Outcome;
      try {
        escaped = await retire(ws, { repo, tree: newline }, [
          "--repo-root",
          repo,
          "--worktree",
          newline,
        ]);
        // lsof prints the bytes of a non-ASCII path as \xHH under the C locale.
        accentedUnderC = await retire(
          ws,
          { repo, tree: accented },
          ["--repo-root", repo, "--worktree", accented],
          { env: { LC_ALL: "C" } },
        );
      } finally {
        inNewline.kill("SIGKILL");
        inAccented.kill("SIGKILL");
      }
      expect({ escaped, accentedUnderC }).toEqual({
        escaped: {
          status: EXIT_BROKEN,
          stdout: lines(
            "worktree  <ws>/wt\nline-tree holds refs/heads/topic at <sha1>, the branch stays",
            reachable(anchors),
          ),
          stderr: probeBroken(
            "<ws>/wt\nline-tree",
            "the path holds a control character, which lsof prints ambiguously",
          ),
          branch: "unchanged",
          tree: "present",
        },
        accentedUnderC: {
          status: EXIT_REFUSED,
          stdout: lines(detachedAt("<ws>/wtcaf\u00e9-tree"), reachable(anchors)),
          stderr: holdsWork("<ws>/wtcaf\u00e9-tree", [writerAt("<ws>/wtcaf\u00e9-tree")]),
          branch: "unchanged",
          tree: "present",
        },
      });
    },
  );

  scenario(
    "REFUSE (--worktree): edits hidden by assume-unchanged or skip-worktree count as work",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wthidden", "unlanded");
      await git(tree, "update-index", "--assume-unchanged", "base.txt");
      await git(tree, "update-index", "--skip-worktree", "t.txt");
      writeFileSync(join(tree, "base.txt"), "hidden edit\n");
      writeFileSync(join(tree, "t.txt"), "hidden edit\n");
      const cleanTree = (await git(tree, "status", "--porcelain", "-uall")).trim() === "";
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect({ cleanTree, ...(await retire(ws, { repo, tree }, args)) }).toEqual({
        cleanTree: true,
        status: EXIT_REFUSED,
        stdout: lines(holds("<ws>/wthidden-tree"), reachable("refs/heads/topic")),
        stderr: holdsWork("<ws>/wthidden-tree", [
          "2 changes hidden from status:",
          "  base.txt, assume-unchanged, edited",
          "  t.txt, skip-worktree, edited",
        ]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  rootless(
    "BROKEN (--worktree): a status that warned about an unreadable directory is no reading",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtsealed", "unlanded");
      const sealed = join(tree, "sealed");
      mkdirSync(sealed);
      writeFileSync(join(sealed, "work.txt"), "unsaved\n");
      chmodSync(sealed, 0o000);
      try {
        const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
        expect(await retire(ws, { repo, tree }, args)).toEqual({
          status: EXIT_BROKEN,
          stdout: lines(holds("<ws>/wtsealed-tree"), reachable("refs/heads/topic")),
          stderr:
            "broken: git status warned, so its reading is incomplete\n  warning: could not open directory 'sealed/': Permission denied\nnext: fix what is named, then rerun",
          branch: "unchanged",
          tree: "present",
        });
      } finally {
        chmodSync(sealed, 0o755);
      }
    },
  );

  scenario(
    "BROKEN (--worktree): a ps that succeeds with no output leaves the ancestry unknown",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtpsempty", "unlanded");
      // Control: the real ps passes in every removal scenario of this file.
      const env = onPath(shimDir(ws, "wtpsempty", "ps", "exit 0"));
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args, { env })).toEqual({
        status: EXIT_BROKEN,
        stdout: lines(holds("<ws>/wtpsempty-tree"), reachable("refs/heads/topic")),
        stderr:
          "broken: ps -A listed no processes\n  the ancestry of this run is unknown\nnext: fix what is named, then rerun",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario("BROKEN (--worktree): a failing ps leaves the run's ancestry unknown", async (ws) => {
    const { repo, tree } = await topicInTree(ws, "wtps", "unlanded");
    const env = onPath(shimDir(ws, "wtps", "ps", "echo 'shim: ps failed' >&2; exit 1"));
    const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
    expect(await retire(ws, { repo, tree }, args, { env })).toEqual({
      status: EXIT_BROKEN,
      stdout: lines(holds("<ws>/wtps-tree"), reachable("refs/heads/topic")),
      stderr: "broken: ps -A exited 1\n  shim: ps failed\nnext: fix what is named, then rerun",
      branch: "unchanged",
      tree: "present",
    });
  });

  // Each marker git leaves for an unfinished operation, planted in the tree's private git dir.
  const markers: Array<{ marker: string; kind: "dir" | "file" }> = [
    { marker: "rebase-merge", kind: "dir" },
    { marker: "rebase-apply", kind: "dir" },
    { marker: "CHERRY_PICK_HEAD", kind: "file" },
    { marker: "REVERT_HEAD", kind: "file" },
    { marker: "BISECT_LOG", kind: "file" },
  ];
  for (const row of markers) {
    scenario(`REFUSE (--worktree): ${row.marker} marks an operation in progress`, async (ws) => {
      const { repo, tree } = await topicInTree(ws, `wt${row.marker.toLowerCase()}`, "unlanded");
      const gitDir = (await git(tree, "rev-parse", "--absolute-git-dir")).trim();
      if (row.kind === "dir") mkdirSync(join(gitDir, row.marker));
      else writeFileSync(join(gitDir, row.marker), `${await rev(tree, "HEAD")}\n`);
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      const outcome = await retire(ws, { repo, tree }, args);
      expect({ status: outcome.status, stderr: outcome.stderr, tree: outcome.tree }).toEqual({
        status: EXIT_REFUSED,
        stderr: holdsWork(`<ws>/wt${row.marker.toLowerCase()}-tree`, [
          `an operation is in progress, ${row.marker} is present`,
        ]),
        tree: "present",
      });
    });
  }

  scenario(
    "REFUSE (--worktree): a checked-out submodule is surfaced at rehearsal, since git refuses the removal",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtsubmodule", "unlanded");
      await git(tree, "-c", "protocol.file.allow=always", "submodule", "add", "-q", repo, "sub");
      await git(tree, "commit", "-qm", "add a submodule");
      const args = ["--repo-root", repo, "--worktree", tree];
      const checkedOut = await retire(ws, { repo, tree }, args);
      // A deinit empties the directory and leaves the module store; git still refuses.
      await git(tree, "submodule", "deinit", "-q", "-f", "sub");
      const deinitialized = await retire(ws, { repo, tree }, args);
      const STORE =
        "the tree's git dir holds a submodule store at modules/, which git refuses to remove with the tree";
      const refusing = (reasons: string[]): Outcome => ({
        status: EXIT_REFUSED,
        stdout: lines(holds("<ws>/wtsubmodule-tree"), reachable("refs/heads/topic")),
        stderr: holdsWork("<ws>/wtsubmodule-tree", reasons),
        branch: "unchanged",
        tree: "present",
      });
      expect({ checkedOut, deinitialized }).toEqual({
        checkedOut: refusing([
          STORE,
          "a submodule is checked out at sub, which git refuses to remove with the tree",
        ]),
        deinitialized: refusing([STORE]),
      });
    },
  );

  scenario(
    "REFUSE (--worktree): hidden edits are found behind a tab in the name, a mode change, a replaced file, and an undecodable name, while an unchanged symlink and a sparse absence pass",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wthiddenmore", "unlanded");
      writeFileSync(join(tree, "a\tb.txt"), "tab\n");
      writeFileSync(join(tree, "mode.txt"), "m\n");
      writeFileSync(join(tree, "gone.txt"), "g\n");
      writeFileSync(join(tree, "sparse.txt"), "s\n");
      writeFileSync(join(tree, "oddbits.txt"), "o\n");
      writeFileSync(join(tree, "exe.txt"), "e\n");
      chmodSync(join(tree, "exe.txt"), 0o755);
      symlinkSync("base.txt", join(tree, "lnk"));
      const shell = (script: string) => sh(script, tree);
      await shell('cd "$1" && printf x > "bad$(printf \'\\377\').txt"');
      await git(tree, "add", "-A");
      await git(tree, "commit", "-qm", "more files");
      await git(tree, "update-index", "--skip-worktree", "a\tb.txt", "base.txt");
      await git(
        tree,
        "update-index",
        "--assume-unchanged",
        "mode.txt",
        "gone.txt",
        "lnk",
        "oddbits.txt",
        "exe.txt",
      );
      await git(tree, "update-index", "--skip-worktree", "sparse.txt");
      await git(tree, "update-index", "--assume-unchanged", "sparse.txt");
      await shell(
        'cd "$1" && git update-index --skip-worktree -- "bad$(printf \'\\377\').txt" && printf y > "bad$(printf \'\\377\').txt"',
      );
      writeFileSync(join(tree, "a\tb.txt"), "edited\n");
      chmodSync(join(tree, "mode.txt"), 0o755);
      // Only the owner's execute bit makes 100755 for git: a group bit is no change.
      chmodSync(join(tree, "oddbits.txt"), 0o655);
      chmodSync(join(tree, "exe.txt"), 0o655);
      rmSync(join(tree, "base.txt"));
      symlinkSync("/nonexistent-target", join(tree, "base.txt"));
      rmSync(join(tree, "gone.txt"));
      rmSync(join(tree, "sparse.txt"));
      const cleanTree = (await git(tree, "status", "--porcelain", "-uall")).trim() === "";
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect({ cleanTree, ...(await retire(ws, { repo, tree }, args)) }).toEqual({
        cleanTree: true,
        status: EXIT_REFUSED,
        stdout: lines(holds("<ws>/wthiddenmore-tree"), reachable("refs/heads/topic")),
        stderr: holdsWork("<ws>/wthiddenmore-tree", [
          "6 changes hidden from status:",
          "  a\tb.txt, skip-worktree, edited",
          "  bad\uFFFD.txt, skip-worktree, its name is not valid UTF-8, so it cannot be compared",
          "  base.txt, skip-worktree, no longer a regular file",
          "  exe.txt, assume-unchanged, mode changed",
          "  gone.txt, assume-unchanged, deleted",
          "  mode.txt, assume-unchanged, mode changed",
        ]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): an uninitialized submodule directory holding files, and one with an undecodable name",
    async (ws) => {
      const { repo } = await buildRepo(ws, "wtgitlink");
      await git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", repo, "sub");
      await git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", repo, "sub2");
      await sh(
        'cd "$1" && git -c protocol.file.allow=always submodule add -q "$1" "sub$(printf \'\\377\')"',
        repo,
      );
      await git(repo, "commit", "-qm", "two submodules");
      // A fresh tree checks the gitlinks out as empty directories; status never looks inside.
      const tree = join(ws, "wtgitlink-tree");
      await git(repo, "worktree", "add", "-q", "-b", "other", tree);
      writeFileSync(join(tree, "sub", "draft.txt"), "unsaved\n");
      // A flagged gitlink whose directory gave way to a plain file: status sees nothing.
      rmSync(join(tree, "sub2"), { recursive: true });
      writeFileSync(join(tree, "sub2"), "a file where a submodule was\n");
      await git(tree, "update-index", "--skip-worktree", "sub2");
      const cleanTree = (await git(tree, "status", "--porcelain", "-uall")).trim() === "";
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect({ cleanTree, ...(await retire(ws, { repo, tree, branch: "other" }, args)) }).toEqual({
        cleanTree: true,
        status: EXIT_REFUSED,
        stdout: lines(
          "worktree  <ws>/wtgitlink-tree holds refs/heads/other at <sha1>, the branch stays",
          reachable("refs/heads/main, refs/heads/other"),
        ),
        stderr: holdsWork("<ws>/wtgitlink-tree", [
          "the submodule directory sub is not initialized yet holds 1 file, which status never looks at",
          "the submodule path sub2 now holds a file, not a directory, which status never looks at",
          "the submodule at sub\uFFFD has a name that is not valid UTF-8, so it cannot be inspected",
        ]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a clean filter that drops a local line cannot hide the edit",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtfilter", "unlanded");
      await git(tree, "config", "filter.drop.clean", "grep -v '^local' || true");
      await git(tree, "config", "filter.drop.smudge", "cat");
      writeFileSync(join(tree, ".gitattributes"), "f filter=drop\n");
      writeFileSync(join(tree, "f"), "keep\n");
      await git(tree, "add", "-A");
      await git(tree, "commit", "-qm", "filtered file");
      await git(tree, "update-index", "--skip-worktree", "f");
      writeFileSync(join(tree, "f"), "keep\nlocal draft\n");
      // The clean filter drops the line, so the filtered hash equals the index blob.
      const filtered = (await git(tree, "hash-object", "--", "f")).trim();
      const blob = (await git(tree, "rev-parse", "HEAD:f")).trim();
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect({ hidden: filtered === blob, ...(await retire(ws, { repo, tree }, args)) }).toEqual({
        hidden: true,
        status: EXIT_REFUSED,
        stdout: lines(holds("<ws>/wtfilter-tree"), reachable("refs/heads/topic")),
        stderr: holdsWork("<ws>/wtfilter-tree", [
          "1 change hidden from status:",
          "  f, skip-worktree, edited",
        ]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  rootless(
    "BROKEN (--worktree): a flagged file that cannot be read is exit 3, not a crash",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtsealedfile", "unlanded");
      await git(tree, "update-index", "--skip-worktree", "t.txt");
      chmodSync(join(tree, "t.txt"), 0o000);
      try {
        const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
        expect(await retire(ws, { repo, tree }, args)).toEqual({
          status: EXIT_BROKEN,
          stdout: lines(holds("<ws>/wtsealedfile-tree"), reachable("refs/heads/topic")),
          stderr:
            "broken: <ws>/wtsealedfile-tree/t.txt cannot be read, EACCES\n  its hidden-edit check needs its bytes\nnext: fix what is named, then rerun",
          branch: "unchanged",
          tree: "present",
        });
      } finally {
        chmodSync(join(tree, "t.txt"), 0o644);
      }
    },
  );

  scenario(
    "ALLOW (--worktree): a symlink entry checked out as a file under core.symlinks=false is no hidden edit",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtnosymlinks", "unlanded");
      symlinkSync("base.txt", join(tree, "lnk"));
      await git(tree, "add", "-A");
      await git(tree, "commit", "-qm", "a symlink");
      await git(tree, "config", "core.symlinks", "false");
      rmSync(join(tree, "lnk"));
      await git(tree, "checkout", "--", "lnk");
      await git(tree, "update-index", "--skip-worktree", "lnk");
      expect(await retire(ws, { repo, tree }, ["--repo-root", repo, "--worktree", tree])).toEqual({
        status: EXIT_OK,
        stdout: lines(
          holds("<ws>/wtnosymlinks-tree"),
          reachable("refs/heads/topic"),
          clean("<ws>/wtnosymlinks-tree"),
          wouldRemove("<ws>/wtnosymlinks-tree"),
          rehearsedTree("<ws>/wtnosymlinks-tree"),
        ),
        stderr: "",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a module store outlives its gitlink under its own name",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtstore", "unlanded");
      const add = ["-c", "protocol.file.allow=always", "submodule", "add", "-q", "--name", "lib"];
      await git(tree, ...add, repo, "vendor");
      await git(tree, "commit", "-qm", "add a submodule under its own name");
      await git(tree, "submodule", "deinit", "-q", "-f", "vendor");
      await git(tree, "rm", "-q", "vendor");
      await git(tree, "commit", "-qm", "drop the submodule");
      // Controls: no gitlink is left in the index, and the store keeps the submodule's
      // name, not its path.
      const gitlinks = (await git(tree, "ls-files", "-s"))
        .split("\n")
        .filter((line) => line.startsWith("160000"));
      const store = join(repo, ".git", "worktrees", "wtstore-tree", "modules", "lib");
      const args = ["--repo-root", repo, "--worktree", tree];
      expect({
        gitlinks,
        store: existsSync(store),
        ...(await retire(ws, { repo, tree }, args)),
      }).toEqual({
        gitlinks: [],
        store: true,
        status: EXIT_REFUSED,
        stdout: lines(holds("<ws>/wtstore-tree"), reachable("refs/heads/topic")),
        stderr: holdsWork("<ws>/wtstore-tree", [
          "the tree's git dir holds a submodule store at modules/, which git refuses to remove with the tree",
        ]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): an untracked file differing from a tracked one by case alone is seen through core.ignoreCase",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtcase", "unlanded");
      await git(tree, "config", "core.ignoreCase", "true");
      writeFileSync(join(tree, "T.txt"), "a draft beside t.txt\n");
      // Control: with the setting honoured, status folds T.txt into the tracked t.txt and prints nothing.
      const folded = (await git(tree, "status", "--porcelain", "-uall")).trim();
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect({ folded, ...(await retire(ws, { repo, tree }, args)) }).toEqual({
        folded: "",
        status: EXIT_REFUSED,
        stdout: lines(holds("<ws>/wtcase-tree"), reachable("refs/heads/topic")),
        stderr: holdsWork("<ws>/wtcase-tree", ["1 uncommitted change:", "  ?? T.txt"]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  rootless(
    "BROKEN then ALLOW (--worktree): an unreadable MERGE_HEAD is no absent marker, and a branch named MERGE_HEAD is no marker",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtmarker", "unlanded");
      // MERGE_HEAD is the file git writes for a merge in progress; update-ref refuses to touch it.
      const marker = join(repo, ".git", "worktrees", "wtmarker-tree", "MERGE_HEAD");
      writeFileSync(marker, `${await rev(repo, "main")}\n`);
      chmodSync(marker, 0o000);
      const args = ["--repo-root", repo, "--worktree", tree];
      let sealed: Outcome;
      try {
        sealed = await retire(ws, { repo, tree }, args);
      } finally {
        chmodSync(marker, 0o644);
      }
      rmSync(marker);
      await git(repo, "branch", "MERGE_HEAD", "main");
      const sameName = await retire(ws, { repo, tree }, args);
      expect({ sealed: { status: sealed.status, stderr: sealed.stderr }, sameName }).toEqual({
        sealed: {
          status: EXIT_BROKEN,
          stderr:
            "broken: git show-ref --exists MERGE_HEAD in <ws>/wtmarker-tree exited 1\n  error: failed to look up reference: Permission denied\nnext: fix what is named, then rerun",
        },
        sameName: {
          status: EXIT_OK,
          stdout: lines(
            holds("<ws>/wtmarker-tree"),
            reachable("refs/heads/topic"),
            clean("<ws>/wtmarker-tree"),
            wouldRemove("<ws>/wtmarker-tree"),
            rehearsedTree("<ws>/wtmarker-tree"),
          ),
          stderr: "",
          branch: "unchanged",
          tree: "present",
        },
      });
    },
  );

  scenario(
    "ALLOW (--worktree): a clean sparse-index worktree rehearses despite git's expansion advice",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtsparse", "unlanded");
      mkdirSync(join(tree, "dirA"));
      mkdirSync(join(tree, "dirB"));
      writeFileSync(join(tree, "dirA", "a.txt"), "a\n");
      writeFileSync(join(tree, "dirB", "b.txt"), "b\n");
      await git(tree, "add", "-A");
      await git(tree, "commit", "-qm", "two directories");
      await git(tree, "sparse-checkout", "init", "--cone", "--sparse-index");
      await git(tree, "sparse-checkout", "set", "dirA");
      // Control: with advice on, listing the index prints the expansion hint on stderr.
      const listing = await spawnText(["git", "ls-files", "-v", "-s", "-z"], {
        cwd: tree,
        env: { GIT_ADVICE: "1" },
        timeoutMs: 30_000,
      });
      const advised = listing.status === 0 && listing.stderr.includes("sparse index");
      const args = ["--repo-root", repo, "--worktree", tree];
      expect({
        advised,
        outside: existsSync(join(tree, "dirB")),
        ...(await retire(ws, { repo, tree }, args)),
      }).toEqual({
        advised: true,
        outside: false,
        status: EXIT_OK,
        stdout: lines(
          holds("<ws>/wtsparse-tree"),
          reachable("refs/heads/topic"),
          clean("<ws>/wtsparse-tree"),
          wouldRemove("<ws>/wtsparse-tree"),
          rehearsedTree("<ws>/wtsparse-tree"),
        ),
        stderr: "",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  // What can stand where a flagged file's parent directory was, ignored so status alone sees nothing.
  const replacements: Array<{ id: string; replace: (dir: string, ws: string) => void }> = [
    { id: "a file", replace: (dir) => writeFileSync(dir, "a file where the directory was\n") },
    { id: "a dangling symlink", replace: (dir) => symlinkSync("/nonexistent-target", dir) },
    {
      id: "a symlink to a directory holding a same-named file",
      replace: (dir, ws) => {
        const elsewhere = join(ws, "elsewhere");
        mkdirSync(elsewhere);
        writeFileSync(join(elsewhere, "file.txt"), "f\n");
        symlinkSync(elsewhere, dir);
      },
    },
  ];
  for (const row of replacements) {
    scenario(
      `REFUSE (--worktree): a flagged file whose parent became ${row.id} is a change, not a sparse absence`,
      async (ws) => {
        const name = `wtnotdir-${row.id.replace(/\W+/g, "")}`;
        const { repo, tree } = await topicInTree(ws, name, "unlanded");
        mkdirSync(join(tree, "dir"));
        writeFileSync(join(tree, "dir", "file.txt"), "f\n");
        await git(tree, "add", "-A");
        await git(tree, "commit", "-qm", "a file in a directory");
        await git(tree, "update-index", "--skip-worktree", "dir/file.txt");
        rmSync(join(tree, "dir"), { recursive: true });
        row.replace(join(tree, "dir"), ws);
        writeFileSync(join(repo, ".git", "info", "exclude"), "dir\n");
        const cleanTree = (await git(tree, "status", "--porcelain", "-uall")).trim() === "";
        const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
        expect({ cleanTree, ...(await retire(ws, { repo, tree }, args)) }).toEqual({
          cleanTree: true,
          status: EXIT_REFUSED,
          stdout: lines(
            holds(`<ws>/${name}-tree`),
            reachable("refs/heads/topic"),
            "worktree  1 ignored entry will be destroyed with the tree, a nested repository counting once",
            listIgnored(`<ws>/${name}-tree`),
          ),
          stderr: holdsWork(`<ws>/${name}-tree`, [
            "1 change hidden from status:",
            "  dir/file.txt, skip-worktree, its parent is no longer a directory",
          ]),
          branch: "unchanged",
          tree: "present",
        });
      },
    );
  }

  scenario(
    "ALLOW (--worktree): the ignored-files hint lists what the count counted under core.ignoreCase",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wthint", "unlanded");
      await git(tree, "config", "core.ignoreCase", "true");
      writeFileSync(join(repo, ".git", "info", "exclude"), "T.txt\n");
      writeFileSync(join(tree, "T.txt"), "ignored, beside the tracked t.txt\n");
      const outcome = await retire(ws, { repo, tree }, ["--repo-root", repo, "--worktree", tree]);
      // The printed hint, run as printed: it must list the file the count counted.
      const hint = /list them with: (.*)$/m.exec(outcome.stdout)?.[1] ?? "";
      const listed = await spawnText(["sh", "-c", hint.replaceAll("<ws>", ws)], {
        timeoutMs: 30_000,
      });
      expect({ ...outcome, listed: listed.stdout.trim() }).toEqual({
        status: EXIT_OK,
        stdout: lines(
          holds("<ws>/wthint-tree"),
          reachable("refs/heads/topic"),
          "worktree  1 ignored entry will be destroyed with the tree, a nested repository counting once",
          listIgnored("<ws>/wthint-tree"),
          clean("<ws>/wthint-tree"),
          wouldRemove("<ws>/wthint-tree"),
          rehearsedTree("<ws>/wthint-tree"),
        ),
        stderr: "",
        branch: "unchanged",
        tree: "present",
        listed: "!! T.txt",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): an untracked file a case-folded negation keeps is seen beside the case-sensitive reading",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtnegation", "unlanded");
      writeFileSync(join(tree, ".gitignore"), "*.txt\n!important.txt\n");
      await git(tree, "add", "-A");
      await git(tree, "commit", "-qm", "ignore rules");
      await git(tree, "config", "core.ignoreCase", "true");
      writeFileSync(join(tree, "IMPORTANT.txt"), "a draft the negation keeps\n");
      // Controls: native status keeps it (the negation matches case-folded), the
      // case-sensitive reading calls it ignored.
      const native = (await git(tree, "status", "--porcelain", "-uall")).trim();
      const exact = (
        await git(tree, "-c", "core.ignoreCase=false", "status", "--porcelain", "-uall")
      ).trim();
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect({ native, exact, ...(await retire(ws, { repo, tree }, args)) }).toEqual({
        native: "?? IMPORTANT.txt",
        exact: "",
        status: EXIT_REFUSED,
        stdout: lines(holds("<ws>/wtnegation-tree"), reachable("refs/heads/topic")),
        stderr: holdsWork("<ws>/wtnegation-tree", ["1 uncommitted change:", "  ?? IMPORTANT.txt"]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a writer is found in a tree whose name lsof prints literally under a UTF-8 locale",
    async (ws) => {
      const { repo } = await buildRepo(ws, "wtliteral");
      const tree = join(ws, "wt\u{1F408}-tree");
      await git(repo, "worktree", "add", "-q", tree, "topic");
      const parked = park(tree);
      let outcome: Outcome;
      let printed: string;
      try {
        // Control: under a UTF-8 locale lsof prints the four bytes of the character as they are.
        printed = (
          await spawnText(["lsof", "-w", "-d", "cwd", "-F", "pcn", "-p", String(parked.pid)], {
            env: { LC_ALL: "C.UTF-8" },
            timeoutMs: 30_000,
          })
        ).stdout;
        outcome = await retire(ws, { repo, tree }, ["--repo-root", repo, "--worktree", tree], {
          env: { LC_ALL: "C.UTF-8" },
        });
      } finally {
        parked.kill("SIGKILL");
      }
      expect({ literal: printed.includes("\u{1F408}"), ...outcome }).toEqual({
        literal: true,
        status: EXIT_REFUSED,
        stdout: lines(
          holds("<ws>/wt\u{1F408}-tree"),
          reachable("refs/heads/main, refs/heads/topic, refs/remotes/origin/main"),
        ),
        stderr: holdsWork("<ws>/wt\u{1F408}-tree", [writerAt("<ws>/wt\u{1F408}-tree")]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a notes merge in progress is an operation, its resolution directory included",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtnotes", "unlanded");
      await git(tree, "notes", "--ref=one", "add", "-m", "one", "HEAD");
      await git(tree, "notes", "--ref=two", "add", "-m", "two", "HEAD");
      const merge = await gitStatus(tree, "notes", "--ref=one", "merge", "two");
      if (merge === 0) throw new Error("fixture: the notes merge was meant to conflict");
      // Controls: status sees nothing, and the resolution directory sits in the tree's git dir.
      const cleanTree = (await git(tree, "status", "--porcelain", "-uall")).trim() === "";
      const resolution = existsSync(
        join(repo, ".git", "worktrees", "wtnotes-tree", "NOTES_MERGE_WORKTREE"),
      );
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect({ cleanTree, resolution, ...(await retire(ws, { repo, tree }, args)) }).toEqual({
        cleanTree: true,
        resolution: true,
        status: EXIT_REFUSED,
        stdout: lines(holds("<ws>/wtnotes-tree"), reachable("refs/heads/topic")),
        stderr: holdsWork("<ws>/wtnotes-tree", [
          "an operation is in progress, NOTES_MERGE_WORKTREE is present",
          "an operation is in progress, NOTES_MERGE_PARTIAL is present",
          "an operation is in progress, NOTES_MERGE_REF is present",
        ]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REMOVE (--worktree): a plain file named modules in the tree's git dir is no module store",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtmodfile", "unlanded");
      writeFileSync(join(repo, ".git", "worktrees", "wtmodfile-tree", "modules"), "");
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args)).toEqual({
        status: EXIT_OK,
        stdout: lines(
          holds("<ws>/wtmodfile-tree"),
          reachable("refs/heads/topic"),
          clean("<ws>/wtmodfile-tree"),
          removed("<ws>/wtmodfile-tree"),
          removedTree("<ws>/wtmodfile-tree", "refs/heads/topic"),
        ),
        stderr: "",
        branch: "unchanged",
        tree: "absent",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a missing gitlink flagged assume-unchanged is a deletion status hides",
    async (ws) => {
      const { repo } = await buildRepo(ws, "wtgitlinkgone");
      await git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", repo, "sub");
      await git(repo, "commit", "-qm", "a submodule");
      const tree = join(ws, "wtgitlinkgone-tree");
      await git(repo, "worktree", "add", "-q", "-b", "other", tree);
      await git(tree, "update-index", "--assume-unchanged", "sub");
      rmSync(join(tree, "sub"), { recursive: true });
      // Control: status hides the deletion behind the flag.
      const native = await git(tree, "status", "--porcelain", "-uall", "--ignore-submodules=none");
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      const assumed = await retire(ws, { repo, tree, branch: "other" }, args);
      // With skip-worktree set too (`s`), the absence is sparse checkout, as for a file.
      await git(tree, "update-index", "--skip-worktree", "sub");
      const sparse = await retire(ws, { repo, tree, branch: "other" }, args);
      expect({ native, assumed, sparse }).toEqual({
        native: "",
        assumed: {
          status: EXIT_REFUSED,
          stdout: lines(
            "worktree  <ws>/wtgitlinkgone-tree holds refs/heads/other at <sha1>, the branch stays",
            "head      <sha1> is reachable from refs/heads/main, refs/heads/other",
          ),
          stderr: holdsWork("<ws>/wtgitlinkgone-tree", [
            "1 change hidden from status:",
            "  sub, assume-unchanged, deleted",
          ]),
          branch: "unchanged",
          tree: "present",
        },
        sparse: {
          status: EXIT_OK,
          stdout: lines(
            "worktree  <ws>/wtgitlinkgone-tree holds refs/heads/other at <sha1>, the branch stays",
            "head      <sha1> is reachable from refs/heads/main, refs/heads/other",
            clean("<ws>/wtgitlinkgone-tree"),
            removed("<ws>/wtgitlinkgone-tree"),
            "ok: removed <ws>/wtgitlinkgone-tree, its HEAD <sha1> stays reachable from refs/heads/main, refs/heads/other",
          ),
          stderr: "",
          branch: "unchanged",
          tree: "absent",
        },
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a diff.ignoreSubmodules config hides a missing gitlink from status; the script reads past it",
    async (ws) => {
      const { repo } = await buildRepo(ws, "wtsubignored");
      await git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", repo, "sub");
      await git(repo, "commit", "-qm", "a submodule");
      const tree = join(ws, "wtsubignored-tree");
      await git(repo, "worktree", "add", "-q", "-b", "other", tree);
      await git(repo, "config", "diff.ignoreSubmodules", "all");
      // The gitlink's empty directory is gone: git worktree remove refuses that, while
      // the configured status says nothing about it.
      rmSync(join(tree, "sub"), { recursive: true });
      const native = await git(tree, "status", "--porcelain", "-uall");
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect({ native, ...(await retire(ws, { repo, tree, branch: "other" }, args)) }).toEqual({
        native: "",
        status: EXIT_REFUSED,
        stdout: lines(
          "worktree  <ws>/wtsubignored-tree holds refs/heads/other at <sha1>, the branch stays",
          "head      <sha1> is reachable from refs/heads/main, refs/heads/other",
        ),
        stderr: holdsWork("<ws>/wtsubignored-tree", ["1 uncommitted change:", "   D sub"]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a file both status readings miss (folded into a tracked name, ignored only case-sensitively) is untracked by the native rules",
    async (ws) => {
      const { repo } = await buildRepo(ws, "wtfoldignored");
      await commitOnBranch(repo, "topic", "important.txt", "tracked\n");
      await git(repo, "config", "core.ignoreCase", "true");
      const tree = join(ws, "wtfoldignored-tree");
      await git(repo, "worktree", "add", "-q", tree, "topic");
      writeFileSync(join(tree, ".gitignore"), "*.txt\n!important.txt\n");
      await git(tree, "add", ".gitignore");
      await git(tree, "commit", "-qm", "ignore rules");
      writeFileSync(join(tree, "IMPORTANT.txt"), "unsaved\n");
      // Controls: the native status folds the draft into the tracked name and prints
      // nothing, the case-sensitive reading calls it ignored, and the native rules keep it.
      const control = {
        native: (await git(tree, "status", "--porcelain", "-uall", "--ignored")).trim(),
        exact: (
          await git(tree, "-c", "core.ignoreCase=false", "status", "--porcelain", "--ignored")
        ).trim(),
        kept: await gitStatus(tree, "check-ignore", "--no-index", "-q", "IMPORTANT.txt"),
      };
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect({ control, outcome: await retire(ws, { repo, tree }, args) }).toEqual({
        control: { native: "", exact: "!! IMPORTANT.txt", kept: 1 },
        outcome: {
          status: EXIT_REFUSED,
          stdout: lines(holds("<ws>/wtfoldignored-tree"), reachable("refs/heads/topic")),
          stderr: holdsWork("<ws>/wtfoldignored-tree", [
            "1 uncommitted change:",
            "  ?? IMPORTANT.txt",
          ]),
          branch: "unchanged",
          tree: "present",
        },
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a rename's source field in the -z listing is not an ignored entry, and a kept name git quotes is reported once",
    async (ws) => {
      // A tracked file whose name begins like an ignored record, renamed in the index.
      const { repo } = await buildRepo(ws, "wtrenamefield");
      await commitOnBranch(repo, "topic", "!! old.txt", "tracked\n");
      const tree = join(ws, "wtrenamefield-tree");
      await git(repo, "worktree", "add", "-q", tree, "topic");
      await git(tree, "mv", "!! old.txt", "new.txt");
      const renamed = await retire(ws, { repo, tree }, ["--repo-root", repo, "--worktree", tree]);
      // A kept name git quotes, under case folding: the native reading and the kept
      // entry must spell it the same way to count once.
      const { repo: repo2 } = await buildRepo(ws, "wtquotedkept");
      await commitOnBranch(repo2, "topic", "t.txt", "topic\n");
      await git(repo2, "config", "core.ignoreCase", "true");
      const tree2 = join(ws, "wtquotedkept-tree");
      await git(repo2, "worktree", "add", "-q", tree2, "topic");
      writeFileSync(join(tree2, ".gitignore"), '*.txt\n!important "1".txt\n');
      await git(tree2, "add", ".gitignore");
      await git(tree2, "commit", "-qm", "ignore rules");
      writeFileSync(join(tree2, 'IMPORTANT "1".txt'), "unsaved\n");
      const quoted = await retire(ws, { repo: repo2, tree: tree2 }, [
        "--repo-root",
        repo2,
        "--worktree",
        tree2,
      ]);
      expect({ renamed, quoted }).toEqual({
        renamed: {
          status: EXIT_REFUSED,
          stdout: lines(holds("<ws>/wtrenamefield-tree"), reachable("refs/heads/topic")),
          stderr: holdsWork("<ws>/wtrenamefield-tree", [
            "1 uncommitted change:",
            '  R  "!! old.txt" -> new.txt',
          ]),
          branch: "unchanged",
          tree: "present",
        },
        quoted: {
          status: EXIT_REFUSED,
          stdout: lines(holds("<ws>/wtquotedkept-tree"), reachable("refs/heads/topic")),
          stderr: holdsWork("<ws>/wtquotedkept-tree", [
            "1 uncommitted change:",
            '  ?? "IMPORTANT \\"1\\".txt"',
          ]),
          branch: "unchanged",
          tree: "present",
        },
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a repository nested in a tracked directory is named; its stash would die with the tree",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtnestedrepo", "unlanded");
      for (const dir of ["dir", "dir2", "dir3"]) {
        mkdirSync(join(tree, dir));
        writeFileSync(join(tree, dir, "file.txt"), "tracked\n");
      }
      await git(tree, "add", "--", "dir", "dir2", "dir3");
      await git(tree, "commit", "-qm", "three tracked directories");
      const args = ["--repo-root", repo, "--worktree", tree];
      // Control: the directories without a .git pass.
      const before = await retire(ws, { repo, tree }, args);
      // The other two kinds point at a git directory elsewhere: a gitfile and a link.
      const elsewhere = join(ws, "wtnestedrepo-elsewhere");
      mkdirSync(elsewhere);
      await git(elsewhere, "init", "-q");
      writeFileSync(join(tree, "dir2", ".git"), `gitdir: ${join(elsewhere, ".git")}\n`);
      symlinkSync(join(elsewhere, ".git"), join(tree, "dir3", ".git"));
      // The nested repository holds its work only in a stash: its working tree is empty,
      // so the outer status has nothing to list, and the stash dies with the tree.
      const inner = join(tree, "dir");
      await git(inner, "init", "-q");
      await git(inner, "commit", "-q", "--allow-empty", "-m", "root");
      writeFileSync(join(inner, "inner.txt"), "inner\n");
      await git(inner, "add", "inner.txt");
      await git(inner, "stash", "-q");
      // Control: the outer status, ignored entries included, says nothing of it.
      const outer = (await git(tree, "status", "--porcelain", "-uall", "--ignored")).trim();
      const after = await retire(ws, { repo, tree }, [...args, "--execute"]);
      const stash = (await git(inner, "stash", "list")).trim() !== "";
      expect({ before: before.status, outer, after, stash }).toEqual({
        before: EXIT_OK,
        outer: "",
        after: {
          status: EXIT_REFUSED,
          stdout: lines(holds("<ws>/wtnestedrepo-tree"), reachable("refs/heads/topic")),
          stderr: holdsWork("<ws>/wtnestedrepo-tree", [
            "a repository is nested at dir\n  its .git directory, with its history and stashes, dies with the tree",
            "a repository is nested at dir2\n  its .git file points to a git directory elsewhere\n  the nested checkout and the pointer go with the tree",
            "a repository is nested at dir3\n  its .git link points to a git directory elsewhere\n  the nested checkout and the pointer go with the tree",
          ]),
          branch: "unchanged",
          tree: "present",
        },
        stash: true,
      });
    },
  );

  rootless(
    "BROKEN (--worktree): a .git under an uninitialized gitlink that cannot be examined is not absent",
    async (ws) => {
      const { repo } = await buildRepo(ws, "wtgitlinkunread");
      await git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", repo, "sub");
      await git(repo, "commit", "-qm", "a submodule");
      const tree = join(ws, "wtgitlinkunread-tree");
      await git(repo, "worktree", "add", "-q", "-b", "other", tree);
      // Controls: the empty gitlink directory passes, and a draft inside it is exit 1
      // (the submodule scenarios of this file and the races file).
      const site = { repo, tree, branch: "other" };
      const args = ["--repo-root", repo, "--worktree", tree];
      symlinkSync(".git", join(tree, "sub", ".git"));
      const looping = await retire(ws, site, args);
      rmSync(join(tree, "sub", ".git"));
      chmodSync(join(tree, "sub"), 0o000);
      let unreadable: Outcome;
      try {
        unreadable = await retire(ws, site, args);
      } finally {
        chmodSync(join(tree, "sub"), 0o755);
      }
      const holdsOther =
        "worktree  <ws>/wtgitlinkunread-tree holds refs/heads/other at <sha1>, the branch stays";
      const brokenRead = (code: string): Outcome => ({
        status: EXIT_BROKEN,
        stdout: lines(holdsOther, reachable("refs/heads/main, refs/heads/other")),
        stderr: block(
          "broken",
          `<ws>/wtgitlinkunread-tree/sub/.git cannot be examined, ${code}`,
          ["whether a submodule is checked out at sub is unknown"],
          "fix what is named, then rerun",
        ),
        branch: "unchanged",
        tree: "present",
      });
      expect({ looping, unreadable }).toEqual({
        looping: brokenRead("ELOOP"),
        unreadable: brokenRead("EACCES"),
      });
    },
  );

  scenario(
    "REFUSE (--worktree): the native rules are asked by a prefixed path, so a colon-led name is not read as pathspec magic",
    async (ws) => {
      const { repo } = await buildRepo(ws, "wtcolonignored");
      await commitOnBranch(repo, "topic", ":important.txt", "tracked\n");
      await git(repo, "config", "core.ignoreCase", "true");
      const tree = join(ws, "wtcolonignored-tree");
      await git(repo, "worktree", "add", "-q", tree, "topic");
      writeFileSync(join(tree, ".gitignore"), "*.txt\n!:important.txt\n");
      await git(tree, "add", ".gitignore");
      await git(tree, "commit", "-qm", "ignore rules");
      writeFileSync(join(tree, ":IMPORTANT.txt"), "unsaved\n");
      // Controls: both status readings miss the draft as before; asked raw on stdin, the
      // name reads as magic for `IMPORTANT.txt` and comes back as ignored; prefixed, it is kept.
      const control = {
        native: (await git(tree, "status", "--porcelain", "-uall", "--ignored")).trim(),
        exact: (
          await git(tree, "-c", "core.ignoreCase=false", "status", "--porcelain", "--ignored")
        ).trim(),
        raw: (
          await gitBytes(
            tree,
            Buffer.from(":IMPORTANT.txt\0"),
            "check-ignore",
            "--no-index",
            "-z",
            "--stdin",
          )
        ).toString("utf-8"),
        prefixed: await gitStatus(tree, "check-ignore", "--no-index", "-q", "./:IMPORTANT.txt"),
      };
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect({ control, outcome: await retire(ws, { repo, tree }, args) }).toEqual({
        control: { native: "", exact: "!! :IMPORTANT.txt", raw: ":IMPORTANT.txt\0", prefixed: 1 },
        outcome: {
          status: EXIT_REFUSED,
          stdout: lines(holds("<ws>/wtcolonignored-tree"), reachable("refs/heads/topic")),
          stderr: holdsWork("<ws>/wtcolonignored-tree", [
            "1 uncommitted change:",
            "  ?? :IMPORTANT.txt",
          ]),
          branch: "unchanged",
          tree: "present",
        },
      });
    },
  );

  scenario(
    "REMOVE (--worktree): a filesystem monitor hook that talks on stderr is bypassed by every read, the index listing included",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtfsmonnoise", "unlanded");
      const hook = join(ws, "wtfsmonnoise-hook.sh");
      const calls = join(ws, "wtfsmonnoise-calls");
      writeFileSync(
        hook,
        `#!/bin/sh\necho call >> "${calls}"\necho 'fsmonitor notice' >&2\nprintf 'token\\0'\n`,
        { mode: 0o755 },
      );
      await git(repo, "config", "core.fsmonitor", hook);
      await git(repo, "config", "core.fsmonitorHookVersion", "2");
      const hookCalls = (): number =>
        existsSync(calls) ? readFileSync(calls, "utf-8").split("\n").filter(Boolean).length : 0;
      // Control: git's own index listing runs the hook once; the script's reads never do.
      await spawnText(["git", "ls-files", "-v", "-s", "-z"], { cwd: tree, timeoutMs: 30_000 });
      const nativeCalls = hookCalls();
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      const outcome = await retire(ws, { repo, tree }, args);
      expect({ nativeCalls, scriptCalls: hookCalls() - nativeCalls, ...outcome }).toEqual({
        nativeCalls: 1,
        scriptCalls: 0,
        status: EXIT_OK,
        stdout: lines(
          holds("<ws>/wtfsmonnoise-tree"),
          reachable("refs/heads/topic"),
          clean("<ws>/wtfsmonnoise-tree"),
          removed("<ws>/wtfsmonnoise-tree"),
          removedTree("<ws>/wtfsmonnoise-tree", "refs/heads/topic"),
        ),
        stderr: "",
        branch: "unchanged",
        tree: "absent",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a stale filesystem monitor hides a tracked edit from status; the script reads past it",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtfsmon", "unlanded");
      // A hook that always answers "nothing changed since your token": after a priming
      // read git trusts it and skips the lstat that would see the edit.
      const hook = join(ws, "wtfsmon-hook.sh");
      writeFileSync(hook, "#!/bin/sh\nprintf 'token\\0'\n", { mode: 0o755 });
      await git(repo, "config", "core.fsmonitor", hook);
      await git(repo, "config", "core.fsmonitorHookVersion", "2");
      await git(tree, "status", "--porcelain");
      await git(tree, "status", "--porcelain");
      writeFileSync(join(tree, "t.txt"), "important draft\n");
      // Control: git's own reading, monitor on, reports nothing.
      const native = await git(tree, "status", "--porcelain", "-uall");
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect({ native, ...(await retire(ws, { repo, tree }, args)) }).toEqual({
        native: "",
        status: EXIT_REFUSED,
        stdout: lines(holds("<ws>/wtfsmon-tree"), reachable("refs/heads/topic")),
        stderr: holdsWork("<ws>/wtfsmon-tree", ["1 uncommitted change:", "   M t.txt"]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "BROKEN (--worktree): an operation marker that cannot be examined is not absent",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wteloop", "unlanded");
      symlinkSync("BISECT_LOG", join(repo, ".git", "worktrees", "wteloop-tree", "BISECT_LOG"));
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args)).toEqual({
        status: EXIT_BROKEN,
        stdout: lines(holds("<ws>/wteloop-tree"), reachable("refs/heads/topic")),
        stderr:
          "broken: <ws>/wteloop/.git/worktrees/wteloop-tree/BISECT_LOG cannot be examined, ELOOP\n  whether an operation is in progress is unknown\nnext: fix what is named, then rerun",
        branch: "unchanged",
        tree: "present",
      });
    },
  );
});
