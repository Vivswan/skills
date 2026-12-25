import { describe, expect } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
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
  detachedWithWork,
  EXIT_BROKEN,
  EXIT_OK,
  EXIT_REFUSED,
  EXIT_USAGE,
  git,
  gitBytes,
  gitFailingShim,
  gitShim,
  gitStatus,
  HELD_BY_LOCAL,
  holds,
  holdsWork,
  lines,
  listIgnored,
  type Outcome,
  onPath,
  PRUNE_LINES,
  PRUNE_NEXT_LINE,
  probeBroken,
  REAL_GIT,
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
  UNANCHORED,
  USAGE_FORMS,
  wouldRemove,
  writerAt,
} from "./harness";

const { scenario, rootless } = retireHarness();

describe("retire-branch.mts --worktree form", () => {
  scenario(
    "REHEARSE (--worktree): every gate runs, the tree and its branch stay, the path is relative to --repo-root",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtrehearse", "unlanded");
      const args = ["--repo-root", repo, "--worktree", "../wtrehearse-tree"];
      expect(await retire(ws, { repo, tree }, args)).toEqual({
        status: EXIT_OK,
        stdout: lines(
          holds("<ws>/wtrehearse-tree"),
          reachable("refs/heads/topic"),
          clean("<ws>/wtrehearse-tree"),
          wouldRemove("<ws>/wtrehearse-tree"),
          rehearsedTree("<ws>/wtrehearse-tree"),
        ),
        stderr: "",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "ALLOW (--worktree): --execute removes the tree and leaves the UNLANDED branch",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtremove", "unlanded");
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      const outcome = await retire(ws, { repo, tree }, args);
      // The branch survives as a ref AND is held by no worktree afterwards.
      const listed = (await git(repo, "worktree", "list", "--porcelain")).includes("wtremove-tree");
      expect({ ...outcome, listed }).toEqual({
        status: EXIT_OK,
        stdout: lines(
          holds("<ws>/wtremove-tree"),
          reachable("refs/heads/topic"),
          clean("<ws>/wtremove-tree"),
          removed("<ws>/wtremove-tree"),
          removedTree("<ws>/wtremove-tree", "refs/heads/topic"),
        ),
        stderr: "",
        branch: "unchanged",
        tree: "absent",
        listed: false,
      });
    },
  );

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
    "REFUSE then ALLOW (--worktree): a DETACHED tree goes only once a ref reaches its HEAD, and a live writer is named beside the missing anchor",
    async (ws) => {
      const { repo, tree } = await detachedWithWork(ws, "wtdetached");
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      const parked = park(tree);
      let refused: Outcome;
      try {
        refused = await retire(ws, { repo, tree }, args);
      } finally {
        parked.kill("SIGKILL");
      }
      await git(repo, "branch", "keep", await rev(tree, "HEAD"));
      const anchored = await retire(ws, { repo, tree }, args);
      expect({ refused, anchored }).toEqual({
        refused: {
          status: EXIT_REFUSED,
          stdout: detachedAt("<ws>/wtdetached-tree"),
          stderr: holdsWork("<ws>/wtdetached-tree", [
            ...UNANCHORED,
            "a live process has its cwd inside the worktree: pid <pid> cat, cwd <ws>/wtdetached-tree",
          ]),
          branch: "unchanged",
          tree: "present",
        },
        anchored: {
          status: EXIT_OK,
          stdout: lines(
            detachedAt("<ws>/wtdetached-tree"),
            reachable("refs/heads/keep"),
            clean("<ws>/wtdetached-tree"),
            removed("<ws>/wtdetached-tree"),
            removedTree("<ws>/wtdetached-tree", "refs/heads/keep"),
          ),
          stderr: "",
          branch: "unchanged",
          tree: "absent",
        },
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a symbolic ref anchors nothing, whether it resolves only inside the tree or names the tree's own HEAD",
    async (ws) => {
      const { repo, tree } = await detachedWithWork(ws, "wtlocalref");
      // refs/worktree/* is per tree: inside, keep reaches the commit; from main it does not.
      await git(tree, "update-ref", "refs/worktree/local", await rev(tree, "HEAD"));
      await git(repo, "update-ref", "refs/worktree/local", await rev(repo, "HEAD"));
      await git(repo, "symbolic-ref", "refs/heads/keep", "refs/worktree/local");
      const inside = await retire(ws, { repo, tree }, [
        "--repo-root",
        tree,
        "--worktree",
        tree,
        "--execute",
      ]);
      // A branch aimed straight at the tree's private HEAD dangles the moment the tree goes.
      await git(repo, "symbolic-ref", "-d", "refs/heads/keep");
      await git(
        repo,
        "-c",
        "core.logAllRefUpdates=false",
        "symbolic-ref",
        "refs/heads/keep",
        "worktrees/wtlocalref-tree/HEAD",
      );
      const ownHead = await retire(ws, { repo, tree }, [
        "--repo-root",
        repo,
        "--worktree",
        tree,
        "--execute",
      ]);
      expect({ inside, ownHead }).toEqual({
        inside: {
          status: EXIT_REFUSED,
          stdout: lines(
            "anchor    --repo-root is inside the tree being removed, the removal and later steps run from <ws>/wtlocalref",
            detachedAt("<ws>/wtlocalref-tree"),
          ),
          stderr: holdsWork("<ws>/wtlocalref-tree", [...UNANCHORED, ...HELD_BY_LOCAL]),
          branch: "unchanged",
          tree: "present",
        },
        ownHead: {
          status: EXIT_REFUSED,
          stdout: detachedAt("<ws>/wtlocalref-tree"),
          stderr: holdsWork("<ws>/wtlocalref-tree", [...UNANCHORED, ...HELD_BY_LOCAL]),
          branch: "unchanged",
          tree: "present",
        },
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a registered worktree nested inside the tree blocks the removal",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtnested", "unlanded");
      // The child is ignored by the parent, so the parent's status reads clean; its .git
      // file makes it a nested repository, one ignored entry.
      await git(repo, "worktree", "add", "-q", "-b", "inner", join(tree, "child"));
      writeFileSync(join(repo, ".git", "info", "exclude"), "child/\n");
      writeFileSync(join(tree, "child", "base.txt"), "edited in the child\n");
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args)).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(
          holds("<ws>/wtnested-tree"),
          reachable("refs/heads/topic"),
          "worktree  1 ignored entry will be destroyed with the tree, a nested repository counting once",
          listIgnored("<ws>/wtnested-tree"),
        ),
        stderr: holdsWork("<ws>/wtnested-tree", [
          "another worktree lies inside this tree, <ws>/wtnested-tree/child, remove it first",
        ]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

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
    "REFUSE (--worktree): the sole anchor moving during the probes is caught by the last re-read",
    async (ws) => {
      const { repo, tree } = await detachedWithWork(ws, "wttagmove");
      await git(repo, "tag", "keep", await rev(tree, "HEAD"));
      const elsewhere = await rev(repo, "main");
      // The HEAD re-read is the first rev-parse of HEAD the worktree form makes; the only
      // anchor moves there, after head      printed and before the anchor re-read.
      const env = gitShim(
        ws,
        "wttagmove",
        `  *"rev-parse --verify --quiet --end-of-options HEAD^{commit}"*) "${REAL_GIT}" -C "${repo}" tag -f keep ${elsewhere} >/dev/null 2>&1 ;;`,
      );
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args, { env })).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(detachedAt("<ws>/wttagmove-tree"), reachable("refs/tags/keep")),
        stderr:
          "refused: no direct ref reaches HEAD <sha1> any more\n  the removal would delete its only reference\nnext: put a branch or tag on it, then rerun",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a per-worktree ref holding a commit nothing else reaches dies with the tree",
    async (ws) => {
      const { repo, tree } = await detachedWithWork(ws, "wtholder");
      await git(tree, "update-ref", "refs/worktree/hold", await rev(tree, "HEAD"));
      // HEAD goes back to an anchored commit; only the private ref holds the work.
      await git(tree, "checkout", "-q", "--detach", "topic");
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args)).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(
          detachedAt("<ws>/wtholder-tree"),
          reachable("refs/heads/main, refs/heads/topic, refs/remotes/origin/main"),
        ),
        stderr: holdsWork("<ws>/wtholder-tree", [
          "refs/worktree/hold holds <sha2>, which no branch, tag, or remote-tracking ref reaches\n  the ref dies with the tree",
        ]),
        branch: "unchanged",
        tree: "present",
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

  scenario(
    "BROKEN (--worktree): a registered path that is not valid UTF-8 stops the run before anything is judged",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtbytes", "unlanded");
      // A child path with a byte that is not UTF-8: git lists it, the decoded string resolves to nothing.
      await sh('exec git -C "$1" worktree add -q -b inner "$2/child$(printf "\\377")"', repo, tree);
      // A sibling named with the replacement character points outside the target, where a
      // lossily decoded registration would resolve.
      symlinkSync(repo, join(tree, "child\uFFFD"));
      writeFileSync(join(repo, ".git", "info", "exclude"), "child*\n");
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args)).toEqual({
        status: EXIT_BROKEN,
        stdout: "",
        stderr: block(
          "broken",
          "git worktree list printed a worktree that is not valid UTF-8",
          ["<ws>/wtbytes-tree/child\uFFFD", "this process cannot name it, so nothing is judged"],
          "fix what is named, then rerun",
        ),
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
    "BROKEN (--worktree): an anchor listing git warned about is exit 3, not a refusal",
    async (ws) => {
      const { repo, tree } = await detachedWithWork(ws, "wtbrokentag");
      await git(repo, "tag", "keep", await rev(tree, "HEAD"));
      writeFileSync(join(repo, ".git", "refs", "tags", "keep"), "garbage\n");
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args)).toEqual({
        status: EXIT_BROKEN,
        stdout: detachedAt("<ws>/wtbrokentag-tree"),
        stderr:
          "broken: git for-each-ref warned, so its reading is incomplete\n  warning: ignoring broken ref refs/tags/keep\nnext: fix what is named, then rerun",
        branch: "unchanged",
        tree: "present",
      });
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
    "REFUSE (--worktree): a tree whose HEAD moves during the probes is caught by the last re-read",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtheadmove", "unlanded");
      // Built here and only the ref moves inside the shim (the script strips GIT_* from its
      // children, so a commit made there would need the host's identity).
      const late = (
        await git(repo, "commit-tree", "topic^{tree}", "-p", "topic", "-m", "late work")
      ).trim();
      // The ignored-files read is the last status read before the HEAD re-read.
      const env = gitShim(
        ws,
        "wtheadmove",
        `  *"status --porcelain -uall --ignore-submodules=none --ignored"*) "${REAL_GIT}" -C "${tree}" update-ref HEAD ${late} ;;`,
      );
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args, { env })).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(holds("<ws>/wtheadmove-tree"), reachable("refs/heads/topic")),
        stderr:
          "refused: <ws>/wtheadmove-tree committed while the checks ran\n  HEAD is now at <sha2>, judged at <sha1>\nnext: rerun",
        branch: "moved",
        tree: "present",
      });
    },
  );

  scenario(
    "BROKEN (--worktree): a HEAD that cannot be re-read before the removal is exit 3",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtheadlost", "unlanded");
      const env = gitFailingShim(
        ws,
        "wtheadlost",
        "rev-parse --verify --quiet --end-of-options HEAD^{commit}",
      );
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args, { env })).toEqual({
        status: EXIT_BROKEN,
        stdout: lines(holds("<ws>/wtheadlost-tree"), reachable("refs/heads/topic")),
        stderr:
          "broken: the HEAD of <ws>/wtheadlost-tree could not be re-read before the removal\n  HEAD is a dangling symbolic ref to refs/heads/topic\nnext: fix what is named, then rerun",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  // The removal's postcondition: git's exit 0 is not believed on its own.
  const falseRemovals: Array<{
    id: string;
    action: (tree: string) => string;
    stderr: (tree: string) => string;
  }> = [
    {
      id: "the tree remains",
      action: () => "exit 0",
      stderr: (tree) =>
        block(
          "broken",
          `git worktree remove reported success but ${tree} still exists`,
          [],
          "fix what is named, then rerun",
        ),
    },
    {
      id: "the registration remains",
      action: (tree) => `rm -rf "${tree}"; exit 0`,
      stderr: (tree) =>
        block(
          "broken",
          `git worktree remove reported success but ${tree} is still registered`,
          [],
          "fix what is named, then rerun",
        ),
    },
  ];
  for (const row of falseRemovals) {
    scenario(`BROKEN (--worktree): a removal that reports success while ${row.id}`, async (ws) => {
      const name = row.id === "the tree remains" ? "wtstays" : "wtghost";
      const { repo, tree } = await topicInTree(ws, name, "unlanded");
      const env = gitShim(ws, name, `  *"worktree remove"*) ${row.action(tree)} ;;`);
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      const outcome = await retire(ws, { repo, tree }, args, { env });
      expect({ status: outcome.status, stderr: outcome.stderr, branch: outcome.branch }).toEqual({
        status: EXIT_BROKEN,
        stderr: row.stderr(`<ws>/${name}-tree`),
        branch: "unchanged",
      });
    });
  }

  scenario(
    "REFUSE (--worktree): a prunable registration is never measured (its commands answer for the parent)",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtprunable", "unlanded");
      // Without its .git file the directory is a plain folder inside nothing; git marks the entry prunable.
      rmSync(join(tree, ".git"));
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args)).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(holds("<ws>/wtprunable-tree"), reachable("refs/heads/topic")),
        stderr: block(
          "refused",
          "the worktree <ws>/wtprunable-tree cannot be measured",
          [
            "the registration is prunable, gitdir file points to non-existent location",
            "nothing here can be measured",
            ...PRUNE_LINES,
          ],
          PRUNE_NEXT_LINE,
        ),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a tree named through a symlink is found, and its writer with it",
    async (ws) => {
      const { repo } = await buildRepo(ws, "wtsymreg");
      mkdirSync(join(ws, "before"));
      const tree = join(ws, "before", "wtsymreg-tree");
      await git(repo, "worktree", "add", "-q", tree, "topic");
      // Registered under one name, then the parent moves and a symlink keeps the old name:
      // git lists the registered path, lsof reports the kernel's physical cwd.
      renameSync(join(ws, "before"), join(ws, "after"));
      symlinkSync(join(ws, "after"), join(ws, "before"));
      const parked = park(tree);
      try {
        const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
        expect(await retire(ws, { repo, tree: join(ws, "after", "wtsymreg-tree") }, args)).toEqual({
          status: EXIT_REFUSED,
          stdout: lines(
            "worktree  <ws>/before/wtsymreg-tree holds refs/heads/topic at <sha1>, the branch stays",
            reachable("refs/heads/main, refs/heads/topic, refs/remotes/origin/main"),
          ),
          stderr: holdsWork("<ws>/before/wtsymreg-tree", [writerAt("<ws>/after/wtsymreg-tree")]),
          branch: "unchanged",
          tree: "present",
        });
      } finally {
        parked.kill("SIGKILL");
      }
    },
  );

  scenario(
    "REFUSE (--worktree): refs/rewritten and refs/bisect holders, and a private ref holding no commit, die with the tree",
    async (ws) => {
      const { repo, tree } = await detachedWithWork(ws, "wtnamespaces");
      const unique = await rev(tree, "HEAD");
      const blob = await rev(tree, "HEAD:d.txt");
      await git(tree, "update-ref", "refs/rewritten/hold", unique);
      await git(tree, "update-ref", "refs/bisect/hold", unique);
      await git(tree, "update-ref", "refs/worktree/blobref", blob);
      await git(tree, "checkout", "-q", "--detach", "topic");
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args)).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(
          detachedAt("<ws>/wtnamespaces-tree"),
          reachable("refs/heads/main, refs/heads/topic, refs/remotes/origin/main"),
        ),
        stderr: holdsWork("<ws>/wtnamespaces-tree", [
          "refs/bisect/hold holds <sha2>, which no branch, tag, or remote-tracking ref reaches",
          "  the ref dies with the tree",
          "refs/rewritten/hold holds <sha2>, which no branch, tag, or remote-tracking ref reaches",
          "  the ref dies with the tree",
          "refs/worktree/blobref holds a blob <sha3>, not a commit",
          "  the ref dies with the tree",
        ]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a private ref losing its last anchor during the probes is caught by the last re-read",
    async (ws) => {
      const { repo, tree } = await detachedWithWork(ws, "wtholdermove");
      const unique = await rev(tree, "HEAD");
      await git(tree, "update-ref", "refs/worktree/hold", unique);
      await git(repo, "tag", "keep", unique);
      await git(tree, "checkout", "-q", "--detach", "topic");
      const elsewhere = await rev(repo, "main");
      const env = gitShim(
        ws,
        "wtholdermove",
        `  *"rev-parse --verify --quiet --end-of-options HEAD^{commit}"*) "${REAL_GIT}" -C "${repo}" tag -f keep ${elsewhere} >/dev/null 2>&1 ;;`,
      );
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args, { env })).toEqual({
        status: EXIT_REFUSED,
        // The tag on the held commit reaches HEAD too (its ancestor), a fourth anchor.
        stdout: lines(
          detachedAt("<ws>/wtholdermove-tree"),
          reachable("refs/heads/main, refs/heads/topic, refs/remotes/origin/main, ..."),
        ),
        stderr: holdsWork(
          "<ws>/wtholdermove-tree",
          [
            "refs/worktree/hold holds <sha2>, which no branch, tag, or remote-tracking ref reaches\n  the ref dies with the tree",
          ],
          " while the final checks ran",
        ),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "ALLOW (--worktree): the success line names the anchors as re-read last, not as first listed",
    async (ws) => {
      const { repo, tree } = await detachedWithWork(ws, "wttagrename");
      const unique = await rev(tree, "HEAD");
      await git(repo, "tag", "old", unique);
      const env = gitShim(
        ws,
        "wttagrename",
        `  *"rev-parse --verify --quiet --end-of-options HEAD^{commit}"*) "${REAL_GIT}" -C "${repo}" tag new ${unique} >/dev/null 2>&1; "${REAL_GIT}" -C "${repo}" tag -d old >/dev/null 2>&1 ;;`,
      );
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args, { env })).toEqual({
        status: EXIT_OK,
        stdout: lines(
          detachedAt("<ws>/wttagrename-tree"),
          reachable("refs/tags/old"),
          "head      <sha1> is now reachable from refs/tags/new, it was reachable from refs/tags/old",
          clean("<ws>/wttagrename-tree"),
          removed("<ws>/wttagrename-tree"),
          removedTree("<ws>/wttagrename-tree", "refs/tags/new"),
        ),
        stderr: "",
        branch: "unchanged",
        tree: "absent",
      });
    },
  );

  // An unreadable administrative gitdir file: git worktree list omits the child silently,
  // and the administrative directory still names it, whatever spelling of the root.
  const unreadableRoots: Array<{ id: string; root: (ws: string, repo: string) => string }> = [
    { id: "a direct root", root: (_ws, repo) => repo },
    { id: "a root through a symlink and ..", root: (ws) => `${ws}/alias/..` },
  ];
  for (const row of unreadableRoots) {
    rootless(
      `BROKEN (--worktree): a registration whose gitdir file cannot be read is exit 3 under ${row.id}`,
      async (ws) => {
        const name = row.id === "a direct root" ? "wtadmin" : "wtaliasroot";
        const { repo, tree } = await topicInTree(ws, name, "unlanded");
        await git(repo, "worktree", "add", "-q", "-b", "inner", join(tree, "child"));
        writeFileSync(join(repo, ".git", "info", "exclude"), "child/\n");
        // Lexically, alias/.. is the workspace; physically it is the repository.
        mkdirSync(join(repo, "sub"));
        symlinkSync(join(repo, "sub"), join(ws, "alias"));
        const pointer = join(repo, ".git", "worktrees", "child", "gitdir");
        chmodSync(pointer, 0o000);
        try {
          const args = ["--repo-root", row.root(ws, repo), "--worktree", tree, "--execute"];
          expect(await retire(ws, { repo, tree }, args)).toEqual({
            status: EXIT_BROKEN,
            stdout: "",
            stderr:
              "broken: the registration child cannot be read, EACCES\n  git worktree list omits it silently\nnext: fix what is named, then rerun",
            branch: "unchanged",
            tree: "present",
          });
        } finally {
          chmodSync(pointer, 0o644);
        }
      },
    );
  }

  rootless(
    "BROKEN (--worktree): a private refs directory that cannot be read is exit 3, not an empty listing",
    async (ws) => {
      const { repo, tree } = await detachedWithWork(ws, "wtsealedrefs");
      await git(tree, "update-ref", "refs/worktree/hold", await rev(tree, "HEAD"));
      await git(tree, "checkout", "-q", "--detach", "topic");
      const dir = join(repo, ".git", "worktrees", "wtsealedrefs-tree", "refs", "worktree");
      chmodSync(dir, 0o000);
      try {
        const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
        expect(await retire(ws, { repo, tree }, args)).toEqual({
          status: EXIT_BROKEN,
          stdout: lines(
            detachedAt("<ws>/wtsealedrefs-tree"),
            reachable("refs/heads/main, refs/heads/topic, refs/remotes/origin/main"),
          ),
          stderr:
            "broken: <ws>/wtsealedrefs/.git/worktrees/wtsealedrefs-tree/refs/worktree cannot be read, EACCES\n  the private refs of <ws>/wtsealedrefs-tree are unknown\nnext: fix what is named, then rerun",
          branch: "unchanged",
          tree: "present",
        });
      } finally {
        chmodSync(dir, 0o755);
      }
    },
  );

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

  scenario(
    "ALLOW (--worktree): a sibling registered with relative paths does not break the listing",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtrelative", "unlanded");
      await git(
        repo,
        "worktree",
        "add",
        "-q",
        "--relative-paths",
        "-b",
        "sibling",
        join(ws, "wtrelative-sibling"),
      );
      expect(await retire(ws, { repo, tree }, ["--repo-root", repo, "--worktree", tree])).toEqual({
        status: EXIT_OK,
        stdout: lines(
          holds("<ws>/wtrelative-tree"),
          reachable("refs/heads/topic"),
          clean("<ws>/wtrelative-tree"),
          wouldRemove("<ws>/wtrelative-tree"),
          rehearsedTree("<ws>/wtrelative-tree"),
        ),
        stderr: "",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  rootless(
    "BROKEN (--worktree): an unreadable refs/tags directory is exit 3, not a missing anchor",
    async (ws) => {
      const { repo, tree } = await detachedWithWork(ws, "wtsealedtags");
      await git(repo, "tag", "keep", await rev(tree, "HEAD"));
      const dir = join(repo, ".git", "refs", "tags");
      chmodSync(dir, 0o000);
      try {
        const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
        expect(await retire(ws, { repo, tree }, args)).toEqual({
          status: EXIT_BROKEN,
          stdout: detachedAt("<ws>/wtsealedtags-tree"),
          stderr:
            "broken: <ws>/wtsealedtags/.git/refs/tags cannot be read, EACCES\n  the refs are unknown\nnext: fix what is named, then rerun",
          branch: "unchanged",
          tree: "present",
        });
      } finally {
        chmodSync(dir, 0o755);
      }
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
    "BROKEN (--worktree): a stale registration whose path now holds another clone measures nothing",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtstale", "unlanded");
      renameSync(tree, `${tree}-moved`);
      await git(ws, "clone", "-q", repo, tree);
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args)).toEqual({
        status: EXIT_BROKEN,
        stdout: lines(holds("<ws>/wtstale-tree"), reachable("refs/heads/topic")),
        stderr:
          "broken: <ws>/wtstale-tree answers for <ws>/wtstale-tree/.git, not for its own registration <ws>/wtstale/.git/worktrees/wtstale-tree\n  what stands there is not this tree, so nothing measured there is\nnext: fix what is named, then rerun",
        branch: "unchanged",
        tree: "present",
      });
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

  scenario("REFUSE (--worktree): the MAIN worktree is never removed", async (ws) => {
    const { repo } = await buildRepo(ws, "wtmain");
    const args = ["--repo-root", repo, "--worktree", repo, "--execute"];
    expect(await retire(ws, { repo, tree: repo, branch: "main" }, args)).toEqual({
      status: EXIT_REFUSED,
      stdout: lines(
        "worktree  <ws>/wtmain holds refs/heads/main at <sha1>, the branch stays",
        reachable("refs/heads/main, refs/heads/topic, refs/remotes/origin/main"),
      ),
      stderr: holdsWork("<ws>/wtmain", [
        "<ws>/wtmain is the main worktree, which cannot be removed",
      ]),
      branch: "unchanged",
      tree: "present",
    });
  });

  scenario(
    "REFUSE/BROKEN (--worktree): an unregistered path (missing, lexical, or a stranger) is exit 1; a registered tree whose directory is gone, and an unborn one, are exit 3",
    async (ws) => {
      const { repo, origin } = await buildRepo(ws, "wtnone");
      const unborn = join(ws, "wtnone-unborn");
      await git(repo, "worktree", "add", "-q", "--orphan", "-b", "empty", unborn);
      // A registered tree whose directory is gone: pruned, not removed, says the pointer.
      const gone = join(repo, ".worktrees", "gone");
      await git(repo, "worktree", "add", "-q", "--detach", gone);
      rmSync(gone, { recursive: true });
      const run = (path: string) => retire(ws, { repo }, ["--repo-root", repo, "--worktree", path]);
      // git lists linked registrations in directory order; the message repeats that order.
      const listed = (await git(repo, "worktree", "list", "--porcelain"))
        .split("\n")
        .filter((line) => line.startsWith("worktree "))
        .map((line) => line.slice("worktree ".length).replace(ws, "<ws>"));
      const unregistered = (path: string): string =>
        block(
          "refused",
          `${path} is not a registered worktree of <ws>/wtnone`,
          ["git worktree list names:", ...listed.map((name) => `  ${name}`)],
          "pass one of them",
        );
      expect({
        missing: await run(join(ws, "nowhere")),
        // `..` is never collapsed before the OS sees it: through a missing directory it names nothing.
        lexical: await run(`${ws}/nowhere/../wtnone`),
        stranger: await run(origin),
        gone: await run(gone),
        // The same gone tree through a relative root and target, from the repository's
        // parent: git lists registrations absolute, so the root is resolved first.
        relative: await retire(
          ws,
          { repo },
          ["--repo-root", "wtnone", "--worktree", ".worktrees/gone"],
          {
            cwd: ws,
          },
        ),
        unborn: await run(unborn),
      }).toEqual({
        missing: {
          status: EXIT_REFUSED,
          stdout: "",
          stderr: unregistered("<ws>/nowhere"),
          branch: "unchanged",
          tree: "none",
        },
        lexical: {
          status: EXIT_REFUSED,
          stdout: "",
          stderr: unregistered("<ws>/nowhere/../wtnone"),
          branch: "unchanged",
          tree: "none",
        },
        stranger: {
          status: EXIT_REFUSED,
          stdout: "",
          stderr: unregistered("<ws>/wtnone-origin.git"),
          branch: "unchanged",
          tree: "none",
        },
        gone: {
          status: EXIT_BROKEN,
          stdout: "",
          stderr: block(
            "broken",
            "<ws>/wtnone/.worktrees/gone does not resolve to an existing directory, ENOENT",
            PRUNE_LINES,
            PRUNE_NEXT_LINE,
          ),
          branch: "unchanged",
          tree: "none",
        },
        relative: {
          status: EXIT_BROKEN,
          stdout: "",
          stderr: block(
            "broken",
            "wtnone/.worktrees/gone does not resolve to an existing directory, ENOENT",
            PRUNE_LINES,
            PRUNE_NEXT_LINE,
          ),
          branch: "unchanged",
          tree: "none",
        },
        unborn: {
          status: EXIT_BROKEN,
          stdout: "",
          stderr:
            "broken: <ws>/wtnone-unborn has an unborn HEAD, refs/heads/empty holds no commit yet\n  the gates have nothing to judge\nnext: fix what is named, then rerun",
          branch: "unchanged",
          tree: "none",
        },
      });
    },
  );

  scenario(
    "BROKEN (--worktree): a per-worktree core.worktree that redirects the tree measures nothing",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtredirect", "unlanded");
      await git(repo, "config", "extensions.worktreeConfig", "true");
      await git(tree, "config", "--worktree", "core.worktree", repo);
      writeFileSync(join(tree, "draft.txt"), "unsaved\n");
      // Control: git itself now reports the parent as the tree's top level.
      const top = (await git(tree, "rev-parse", "--show-toplevel")).trim();
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      const outcome = await retire(ws, { repo, tree }, args);
      expect({
        redirected: top === realpathSync(repo),
        draft: existsSync(join(tree, "draft.txt")),
        ...outcome,
      }).toEqual({
        redirected: true,
        draft: true,
        status: EXIT_BROKEN,
        stdout: lines(holds("<ws>/wtredirect-tree"), reachable("refs/heads/topic")),
        stderr:
          "broken: <ws>/wtredirect-tree reads the working tree <ws>/wtredirect, core.worktree redirects it\n  nothing measured there is this tree\nnext: fix what is named, then rerun",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "BROKEN (--worktree): a sibling tree moved onto the registered path is not this tree",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtswap", "unlanded");
      const other = join(ws, "wtswap-other");
      await git(repo, "worktree", "add", "-q", "--detach", other, "topic");
      const parked = join(ws, "wtswap-parked");
      renameSync(tree, parked);
      renameSync(other, tree);
      renameSync(parked, other);
      // Control: both paths still exist with a .git file, so git lists neither as prunable.
      const listing = await git(repo, "worktree", "list", "--porcelain");
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect({
        prunable: listing.includes("prunable"),
        ...(await retire(ws, { repo, tree }, args)),
      }).toEqual({
        prunable: false,
        status: EXIT_BROKEN,
        stdout: lines(holds("<ws>/wtswap-tree"), reachable("refs/heads/topic")),
        stderr: block(
          "broken",
          "<ws>/wtswap-tree answers for <ws>/wtswap/.git/worktrees/wtswap-other, not for its own registration <ws>/wtswap/.git/worktrees/wtswap-tree",
          ["what stands there is not this tree, so nothing measured there is"],
          "fix what is named, then rerun",
        ),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a reftable repository's CHERRY_PICK_HEAD, private holder, and unanchored HEAD are read through git",
    async (ws) => {
      // git 2.45 or later: `init --ref-format=reftable`.
      const { repo, tree } = await detachedWithWork(ws, "wtreftable", "reftable");
      await git(tree, "update-ref", "CHERRY_PICK_HEAD", "HEAD");
      await git(tree, "update-ref", "refs/worktree/hold", "HEAD");
      // Controls: reftable keeps refs/heads as a placeholder FILE, and the pseudo-ref
      // in its tables rather than as a file in the tree's git dir.
      const controls = {
        headsIsFile: statSync(join(repo, ".git", "refs", "heads")).isFile(),
        markerFile: existsSync(
          join(repo, ".git", "worktrees", "wtreftable-tree", "CHERRY_PICK_HEAD"),
        ),
      };
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect({ ...controls, ...(await retire(ws, { repo, tree }, args)) }).toEqual({
        headsIsFile: true,
        markerFile: false,
        status: EXIT_REFUSED,
        stdout: detachedAt("<ws>/wtreftable-tree"),
        stderr: holdsWork("<ws>/wtreftable-tree", [
          "an operation is in progress, CHERRY_PICK_HEAD is present",
          ...UNANCHORED,
          "refs/worktree/hold holds <sha1>, which no branch, tag, or remote-tracking ref reaches\n  the ref dies with the tree",
        ]),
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

  rootless(
    "BROKEN (--worktree): a per-worktree extensions.refStorage claim does not pick the ref directories to check",
    async (ws) => {
      const { repo, tree } = await detachedWithWork(ws, "wtclaim");
      await git(repo, "config", "extensions.worktreeConfig", "true");
      await git(tree, "config", "--worktree", "extensions.refStorage", "reftable");
      await git(tree, "update-ref", "refs/worktree/hold", "HEAD");
      await git(repo, "tag", "keep", "topic");
      const dir = join(repo, ".git", "worktrees", "wtclaim-tree", "refs", "worktree");
      // Controls: the config claims reftable while git reports the backend it uses.
      const claimed = (await git(tree, "config", "--get", "extensions.refStorage")).trim();
      const actual = (await git(tree, "rev-parse", "--show-ref-format")).trim();
      chmodSync(dir, 0o000);
      try {
        const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
        expect({ claimed, actual, ...(await retire(ws, { repo, tree }, args)) }).toEqual({
          claimed: "reftable",
          actual: "files",
          status: EXIT_BROKEN,
          stdout: detachedAt("<ws>/wtclaim-tree"),
          stderr:
            "broken: <ws>/wtclaim/.git/worktrees/wtclaim-tree/refs/worktree cannot be read, EACCES\n  the private refs of <ws>/wtclaim-tree are unknown\nnext: fix what is named, then rerun",
          branch: "unchanged",
          tree: "present",
        });
      } finally {
        chmodSync(dir, 0o755);
      }
    },
  );

  scenario(
    "ALLOW (--worktree): a tree whose path ends in a space is itself, not a redirect",
    async (ws) => {
      const { repo } = await buildRepo(ws, "wtspace");
      const tree = join(ws, "wtspace-tree ");
      await git(repo, "worktree", "add", "-q", tree, "topic");
      expect(await retire(ws, { repo, tree }, ["--repo-root", repo, "--worktree", tree])).toEqual({
        status: EXIT_OK,
        stdout: lines(
          holds("<ws>/wtspace-tree "),
          reachable("refs/heads/main, refs/heads/topic, refs/remotes/origin/main"),
          clean("<ws>/wtspace-tree "),
          wouldRemove("<ws>/wtspace-tree "),
          rehearsedTree("<ws>/wtspace-tree "),
        ),
        stderr: "",
        branch: "unchanged",
        tree: "present",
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
    "REFUSE (--worktree): a registered path that became a symbolic link is not removed through the link",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtlinkroot", "unlanded");
      const real = `${tree}-real`;
      renameSync(tree, real);
      symlinkSync(real, tree);
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect({
        ...(await retire(ws, { repo, tree }, args)),
        kept: existsSync(join(real, "t.txt")),
      }).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(holds("<ws>/wtlinkroot-tree"), reachable("refs/heads/topic")),
        stderr: holdsWork("<ws>/wtlinkroot-tree", [
          "the registered path is a symbolic link\n  git worktree remove would empty its target and leave the link\n  put the directory back in its place first",
        ]),
        branch: "unchanged",
        tree: "present",
        kept: true,
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a relative registration that became a symbolic link is refused at its registered name, whatever git lists",
    async (ws) => {
      const { repo } = await buildRepo(ws, "wtrellink");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      const here = join(ws, "wtrellink-here");
      await git(repo, "worktree", "add", "--relative-paths", "-q", here, "topic");
      const real = `${here}-real`;
      renameSync(here, real);
      symlinkSync(real, here);
      // Control: the pointer still spells the registered name relatively.
      const pointer = readFileSync(
        join(repo, ".git", "worktrees", "wtrellink-here", "gitdir"),
        "utf-8",
      );
      const outcome = await retire(ws, { repo, tree: here }, [
        "--repo-root",
        repo,
        "--worktree",
        here,
        "--execute",
      ]);
      expect({
        relative: pointer.startsWith(".."),
        status: outcome.status,
        refused: outcome.stderr.includes(
          "the registered path is a symbolic link\n    git worktree remove would empty its target and leave the link\n    put the directory back in its place first",
        ),
        branch: outcome.branch,
        kept: existsSync(join(real, "t.txt")),
      }).toEqual({
        relative: true,
        status: EXIT_REFUSED,
        refused: true,
        branch: "unchanged",
        kept: true,
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a hand-made root ref holding the last reference to a commit dies with the tree; ORIG_HEAD is undo history",
    async (ws) => {
      const { repo, tree } = await detachedWithWork(ws, "wtorighead");
      // A reset keeps the discarded commit in ORIG_HEAD (undo history, not protected);
      // a hand-made root ref keeps it deliberately.
      await git(tree, "reset", "-q", "--hard", "HEAD^");
      await git(tree, "update-ref", "SAVED_HEAD", "ORIG_HEAD");
      const rootRefs = (
        await git(tree, "for-each-ref", "--include-root-refs", "--format=%(refname)")
      )
        .split("\n")
        .filter((name) => name !== "" && !name.includes("/"))
        .sort();
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect({ rootRefs, ...(await retire(ws, { repo, tree }, args)) }).toEqual({
        rootRefs: ["HEAD", "ORIG_HEAD", "SAVED_HEAD"],
        status: EXIT_REFUSED,
        stdout: lines(
          detachedAt("<ws>/wtorighead-tree"),
          reachable("refs/heads/main, refs/heads/topic, refs/remotes/origin/main"),
        ),
        stderr: holdsWork("<ws>/wtorighead-tree", [
          "SAVED_HEAD holds <sha2>, which no branch, tag, or remote-tracking ref reaches\n  the ref dies with the tree",
        ]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "ALLOW (--worktree): a locked sibling whose directory is gone blocks nothing",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtlockedgone", "unlanded");
      const sibling = join(ws, "wtlockedgone-media");
      await git(repo, "worktree", "add", "-q", "--detach", sibling, "main");
      await git(repo, "worktree", "lock", "--reason", "on removable media", sibling);
      rmSync(sibling, { recursive: true });
      // Control: git lists the locked entry without `prunable`, by design.
      const listing = await git(repo, "worktree", "list", "--porcelain");
      const controls = {
        locked: listing.includes("locked on removable media"),
        prunable: listing.includes("prunable"),
      };
      expect({
        ...controls,
        ...(await retire(ws, { repo, tree }, ["--repo-root", repo, "--worktree", tree])),
      }).toEqual({
        locked: true,
        prunable: false,
        status: EXIT_OK,
        stdout: lines(
          holds("<ws>/wtlockedgone-tree"),
          reachable("refs/heads/topic"),
          clean("<ws>/wtlockedgone-tree"),
          wouldRemove("<ws>/wtlockedgone-tree"),
          rehearsedTree("<ws>/wtlockedgone-tree"),
        ),
        stderr: "",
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

  // A store root git cannot open makes its listing short, not empty: a packed branch
  // still lists while a per-worktree ref is skipped.
  const sealedRoots: Array<{ id: string; dir: (repo: string) => string }> = [
    { id: "the common refs root", dir: (repo) => join(repo, ".git", "refs") },
    {
      id: "the tree's own registration",
      dir: (repo) => join(repo, ".git", "worktrees", "wtsealedroot-tree"),
    },
  ];
  for (const row of sealedRoots) {
    rootless(
      `BROKEN (--worktree): ${row.id} that cannot be read is no short listing`,
      async (ws) => {
        const { repo, tree } = await topicInTree(ws, "wtsealedroot", "unlanded");
        const unique = (
          await git(repo, "commit-tree", "topic^{tree}", "-p", "topic", "-m", "held")
        ).trim();
        await git(tree, "update-ref", "refs/worktree/hold", unique);
        await git(repo, "pack-refs", "--all");
        const dir = row.dir(repo);
        chmodSync(dir, 0o300);
        try {
          const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
          expect(await retire(ws, { repo, tree }, args)).toEqual({
            status: EXIT_BROKEN,
            stdout: lines(holds("<ws>/wtsealedroot-tree"), reachable("refs/heads/topic")),
            stderr: block(
              "broken",
              `${dir.replace(repo, "<ws>/wtsealedroot")} cannot be read, EACCES`,
              ["the private refs of <ws>/wtsealedroot-tree are unknown"],
              "fix what is named, then rerun",
            ),
            branch: "unchanged",
            tree: "present",
          });
        } finally {
          chmodSync(dir, 0o755);
        }
      },
    );
  }

  scenario(
    "BROKEN (--worktree): a target resolving to a path that is not UTF-8 names nothing, not the lossily spelled sibling",
    async (ws) => {
      const { repo } = await buildRepo(ws, "wtlossy");
      // A registered tree spelled with U+FFFD, and an unregistered directory whose name
      // holds the raw byte 0xff, which decodes lossily to the same spelling.
      const registered = join(ws, "wtlossy-tree\uFFFD");
      await git(repo, "worktree", "add", "-q", registered, "topic");
      const shell = (script: string) => sh(script, ws);
      await shell(
        'cd "$1" && mkdir "wtlossy-tree$(printf \'\\377\')" && echo draft > "wtlossy-tree$(printf \'\\377\')/draft" && ln -s "$1/wtlossy-tree$(printf \'\\377\')" chosen',
      );
      const chosen = join(ws, "chosen");
      const args = ["--repo-root", repo, "--worktree", chosen, "--execute"];
      expect(await retire(ws, { repo, tree: registered }, args)).toEqual({
        status: EXIT_BROKEN,
        stdout: "",
        stderr:
          "broken: <ws>/chosen resolves to a path that is not valid UTF-8\n  this process cannot name it, so nothing is judged\nnext: fix what is named, then rerun",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  rootless(
    "REFUSE then BROKEN (--worktree): a private ref under a directory whose name is not UTF-8 is read, and its unreadable directory is exit 3",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtrawdir", "unlanded");
      const unique = (
        await git(repo, "commit-tree", "topic^{tree}", "-p", "topic", "-m", "held")
      ).trim();
      const shell = (script: string) => sh(script, tree, unique);
      await shell('cd "$1" && git update-ref "refs/worktree/$(printf \'\\377\')/hold" "$2"');
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      const readable = await retire(ws, { repo, tree }, args);
      const rawDir = join(repo, ".git", "worktrees", "wtrawdir-tree", "refs", "worktree");
      let sealed: Outcome;
      try {
        await shell(`chmod 300 "${rawDir}/$(printf '\\377')"`);
        sealed = await retire(ws, { repo, tree }, args);
      } finally {
        await shell(`chmod 755 "${rawDir}/$(printf '\\377')"`);
      }
      expect({
        readable: readable.stderr,
        sealed: { status: sealed.status, stderr: sealed.stderr },
      }).toEqual({
        readable: holdsWork("<ws>/wtrawdir-tree", [
          "refs/worktree/\uFFFD/hold holds <sha2>, which no branch, tag, or remote-tracking ref reaches\n  the ref dies with the tree",
        ]),
        sealed: {
          status: EXIT_BROKEN,
          stderr: block(
            "broken",
            "<ws>/wtrawdir/.git/worktrees/wtrawdir-tree/refs/worktree/\uFFFD cannot be read, EACCES",
            ["the private refs of <ws>/wtrawdir-tree are unknown"],
            "fix what is named, then rerun",
          ),
        },
      });
    },
  );

  scenario(
    "BROKEN (--worktree): a core.worktree redirect to a directory whose name is not UTF-8 measures nothing, not the lossily spelled tree",
    async (ws) => {
      const { repo } = await buildRepo(ws, "wtrawtop");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      const tree = join(ws, "wtrawtop-tree\uFFFD");
      await git(repo, "worktree", "add", "-q", tree, "topic");
      await git(repo, "config", "extensions.worktreeConfig", "true");
      // The redirect names a directory holding the same tracked files, spelled with the
      // raw byte 0xff where the registered tree has U+FFFD; the draft is in the tree.
      await sh(
        'raw="$1/wtrawtop-tree$(printf \'\\377\')" && mkdir "$raw" && git -C "$2" archive HEAD | tar -x -C "$raw" && git -C "$2" config --worktree core.worktree "$raw"',
        ws,
        tree,
      );
      writeFileSync(join(tree, "draft.txt"), "unsaved\n");
      // Given through a plain-named link: the spelled U+FFFD is a usage error at the boundary.
      const link = join(ws, "wtrawtop-link");
      symlinkSync(tree, link);
      const args = ["--repo-root", repo, "--worktree", link, "--execute"];
      const outcome = await retire(ws, { repo, tree }, args);
      expect({ draft: existsSync(join(tree, "draft.txt")), ...outcome }).toEqual({
        draft: true,
        status: EXIT_BROKEN,
        stdout: lines(holds("<ws>/wtrawtop-tree\uFFFD"), reachable("refs/heads/topic")),
        stderr: block(
          "broken",
          "git rev-parse printed a path that is not valid UTF-8",
          ["<ws>/wtrawtop-tree\uFFFD", "this process cannot name it, so nothing is judged"],
          "fix what is named, then rerun",
        ),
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

  rootless(
    "BROKEN (--worktree): a private refs directory behind a symbolic link to an unreadable one is exit 3, not empty",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtlinkrefs", "unlanded");
      const unique = (
        await git(repo, "commit-tree", "topic^{tree}", "-p", "topic", "-m", "held")
      ).trim();
      await git(tree, "update-ref", "refs/worktree/hold", unique);
      const store = join(repo, ".git", "worktrees", "wtlinkrefs-tree", "refs", "worktree");
      const elsewhere = join(ws, "wtlinkrefs-elsewhere");
      renameSync(store, elsewhere);
      symlinkSync(elsewhere, store);
      chmodSync(elsewhere, 0o000);
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      let listed: string;
      let outcome: Outcome;
      try {
        // Control: git follows the link and lists nothing, with exit 0 and no warning.
        listed = await git(tree, "for-each-ref", "refs/worktree");
        outcome = await retire(ws, { repo, tree }, args);
      } finally {
        chmodSync(elsewhere, 0o755);
      }
      expect({ listed, ...outcome }).toEqual({
        listed: "",
        status: EXIT_BROKEN,
        stdout: lines(holds("<ws>/wtlinkrefs-tree"), reachable("refs/heads/topic")),
        stderr:
          "broken: <ws>/wtlinkrefs/.git/worktrees/wtlinkrefs-tree/refs/worktree cannot be read, EACCES\n  the private refs of <ws>/wtlinkrefs-tree are unknown\nnext: fix what is named, then rerun",
        branch: "unchanged",
        tree: "present",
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

  rootless(
    "BROKEN (--worktree): a target behind an unreadable parent is unknown, not missing, and no prune is advised",
    async (ws) => {
      const { repo } = await buildRepo(ws, "wtsealedparent");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      const parent = join(ws, "wtsealedparent-parent");
      mkdirSync(parent);
      const tree = join(parent, "tree");
      await git(repo, "worktree", "add", "-q", tree, "topic");
      chmodSync(parent, 0o000);
      let outcome: Outcome;
      try {
        outcome = await retire(ws, { repo }, [
          "--repo-root",
          repo,
          "--worktree",
          tree,
          "--execute",
        ]);
      } finally {
        chmodSync(parent, 0o755);
      }
      expect({ ...outcome, kept: existsSync(join(tree, "t.txt")) }).toEqual({
        status: EXIT_BROKEN,
        stdout: "",
        stderr:
          "broken: <ws>/wtsealedparent-parent/tree cannot be resolved, EACCES\n  whether it exists is unknown, so nothing is judged and nothing should be pruned\nnext: fix what is named, then rerun",
        branch: "unchanged",
        tree: "none",
        kept: true,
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
    "BROKEN (--worktree): a --repo-root through a link to a directory whose name is not UTF-8 is no survivor",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtrawroot", "unlanded");
      // The root resolves for git (through the link) but its physical path cannot be
      // spelled by this process; the tree holds the only spelling that resolves.
      await sh(
        'mkdir "$1/dir$(printf \'\\377\')" && ln -s "$1/dir$(printf \'\\377\')" "$2/root"',
        repo,
        tree,
      );
      const root = join(tree, "root");
      const args = ["--repo-root", root, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args)).toEqual({
        status: EXIT_BROKEN,
        stdout: "",
        stderr:
          "broken: <ws>/wtrawroot-tree/root cannot be resolved to a physical path, not valid UTF-8\n  the commands after the removal would run there, so nothing is judged\nnext: fix what is named, then rerun",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a private ref holding an annotated tag keeps the tag object, not only its commit",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wttagobject", "unlanded");
      await git(tree, "tag", "-a", "-m", "a note", "keep-note", "HEAD");
      const tagId = (await git(tree, "rev-parse", "refs/tags/keep-note")).trim();
      await git(tree, "update-ref", "refs/worktree/note", tagId);
      await git(tree, "tag", "-d", "keep-note");
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      const alone = await retire(ws, { repo, tree }, args);
      // A symbolic ref at the private ref lists under --points-at too, and keeps nothing.
      const privateNote = "worktrees/wttagobject-tree/refs/worktree/note";
      await git(repo, "symbolic-ref", "refs/tags/alias", privateNote);
      const aliased = await retire(ws, { repo, tree }, args);
      await git(repo, "symbolic-ref", "--delete", "refs/tags/alias");
      // Control: a shared ref at the tag object itself keeps it, and the removal passes.
      await git(repo, "update-ref", "refs/tags/keep-note", tagId);
      const shared = await retire(ws, { repo, tree }, args);
      const refused: Outcome = {
        status: EXIT_REFUSED,
        stdout: lines(holds("<ws>/wttagobject-tree"), reachable("refs/heads/topic")),
        stderr: holdsWork("<ws>/wttagobject-tree", [
          "refs/worktree/note holds the annotated tag <sha2> of commit <sha1>\n  no ref outside the tree points at the tag object, so it dies with the tree",
        ]),
        branch: "unchanged",
        tree: "present",
      };
      expect({ alone, aliased, shared }).toEqual({
        alone: refused,
        aliased: refused,
        shared: {
          status: EXIT_OK,
          stdout: lines(
            holds("<ws>/wttagobject-tree"),
            reachable("refs/heads/topic, refs/tags/keep-note"),
            clean("<ws>/wttagobject-tree"),
            removed("<ws>/wttagobject-tree"),
            removedTree("<ws>/wttagobject-tree", "refs/heads/topic, refs/tags/keep-note"),
          ),
          stderr: "",
          branch: "unchanged",
          tree: "absent",
        },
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

  scenario(
    "USAGE (--worktree): a current directory holding U+FFFD is refused as the default root; a plain-named link reaches such a tree",
    async (ws) => {
      const { repo } = await buildRepo(ws, "wtlossy");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      // A tree whose own name holds the character, registered as spelled.
      const tree = join(ws, "wtlossy-\uFFFD-tree");
      await git(repo, "worktree", "add", "-q", tree, "topic");
      const cwd = join(ws, "wtlossy-\uFFFD-cwd");
      mkdirSync(cwd);
      // A plain relative target: the root is read after the target and before any path.
      const fromCwd = await retire(ws, { repo, tree }, ["--worktree", "tree"], { cwd });
      // The remedy: the link's name is plain, and the physical match reads the bytes.
      const link = join(ws, "wtlossy-link");
      symlinkSync(tree, link);
      const viaLink = await retire(ws, { repo, tree }, [
        "--repo-root",
        repo,
        "--worktree",
        link,
        "--execute",
      ]);
      expect({ fromCwd, viaLink }).toEqual({
        fromCwd: {
          status: EXIT_USAGE,
          stdout: "",
          stderr: block(
            "usage",
            "the current directory as --repo-root holds U+FFFD",
            [
              "U+FFFD also stands for bytes the runtime could not decode, so the spelling is ambiguous",
              ...USAGE_FORMS,
            ],
            "give a spelling without it, a directory through a symbolic link with a plain name",
          ),
          branch: "unchanged",
          tree: "present",
        },
        viaLink: {
          status: EXIT_OK,
          stdout: lines(
            holds("<ws>/wtlossy-\uFFFD-tree"),
            reachable("refs/heads/topic"),
            clean("<ws>/wtlossy-\uFFFD-tree"),
            removed("<ws>/wtlossy-\uFFFD-tree"),
            removedTree("<ws>/wtlossy-\uFFFD-tree", "refs/heads/topic"),
          ),
          stderr: "",
          branch: "unchanged",
          tree: "absent",
        },
      });
    },
  );
});
