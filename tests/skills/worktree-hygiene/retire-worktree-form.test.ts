import { describe, expect } from "bun:test";
import { park } from "../../helpers/scratch-repo";
import {
  block,
  buildRepo,
  clean,
  detachedAt,
  detachedWithWork,
  EXIT_BROKEN,
  EXIT_OK,
  EXIT_REFUSED,
  git,
  gitFailingShim,
  gitShim,
  HELD_BY_LOCAL,
  holds,
  holdsWork,
  lines,
  type Outcome,
  REAL_GIT,
  reachable,
  rehearsedTree,
  removed,
  removedTree,
  retire,
  retireHarness,
  rev,
  topicInTree,
  UNANCHORED,
  wouldRemove,
} from "./harness";

const { scenario } = retireHarness();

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
});
