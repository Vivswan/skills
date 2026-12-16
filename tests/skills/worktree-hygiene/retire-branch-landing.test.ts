import { describe, expect } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { park } from "../../helpers/scratch-repo";
import {
  ALLOW_NO_TREE,
  afterGates,
  allowWithTree,
  BRANCH,
  buildRepo,
  clean,
  cleanUnproven,
  commitOnBranch,
  commitOnMain,
  conflicts,
  DELETED,
  differs,
  duringRefetch,
  EXIT_BROKEN,
  EXIT_OK,
  EXIT_REFUSED,
  FETCH,
  FETCH_STALE,
  fetchRefs,
  git,
  gitBytes,
  gitFailingShim,
  gitShim,
  gitStatus,
  HELD,
  holdsWork,
  LANDED,
  landedByMerge,
  landTopic,
  landTopicNamed,
  lines,
  MOVED,
  mergeCouldNotRun,
  NO_TREE,
  normalize,
  notContained,
  type Outcome,
  onPath,
  probeBroken,
  REAL_GIT,
  RECHECKED,
  REHEARSED,
  RETIRED,
  removed,
  retire,
  retireHarness,
  rev,
  SCRIPT,
  SKIPPED,
  shimDir,
  spawnText,
  squashLandTopic,
  tip,
  topicInTree,
  WOULD_DELETE,
} from "./harness";

const { scenario, rootless } = retireHarness();

describe("retire-branch.mts landing gates", () => {
  scenario(
    "ALLOW: a merged branch passes every gate and is deleted at its verified sha",
    async (ws) => {
      const { repo } = await buildRepo(ws, "allow");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await landTopic(repo);
      expect(
        await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"]),
      ).toEqual({
        status: EXIT_OK,
        stdout: ALLOW_NO_TREE,
        stderr: "",
        branch: "absent",
        tree: "none",
      });
    },
  );

  scenario(
    "REFUSE: an UNMERGED branch is not deleted (the case a swapped comparison passes)",
    async (ws) => {
      const { repo } = await buildRepo(ws, "unmerged");
      await commitOnBranch(repo, "topic", "t.txt", "unlanded\n");
      expect(
        await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"]),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH),
        stderr: differs("t.txt"),
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario("META: the swapped argument order ALLOWS exactly that unmerged shape", async (ws) => {
    // Both orders agree on a merged branch, which is why a merged-only suite
    // cannot see the bug at all.
    const { repo } = await buildRepo(ws, "swapped");
    await commitOnBranch(repo, "topic", "t.txt", "unlanded\n");
    const main = await rev(repo, "main");
    const topic = await rev(repo, "topic");
    const unmerged = {
      correct: await gitStatus(repo, "merge-base", "--is-ancestor", topic, main),
      swapped: await gitStatus(repo, "merge-base", "--is-ancestor", main, topic),
    };
    await git(repo, "checkout", "-q", "main");
    await git(repo, "merge", "-q", "--no-ff", "-m", "land", "topic");
    const merged = await gitStatus(
      repo,
      "merge-base",
      "--is-ancestor",
      await rev(repo, "topic"),
      await rev(repo, "main"),
    );
    expect({ unmerged, merged }).toEqual({ unmerged: { correct: 1, swapped: 0 }, merged: 0 });
  });

  scenario(
    "REFUSE: a stale remote-tracking ref would FALSE-ALLOW; the fetch catches it",
    async (ws) => {
      const { repo, origin } = await buildRepo(ws, "stale");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      const base = await rev(repo, "main");
      await landTopic(repo);
      await git(repo, "fetch", "-q", "origin", "main");
      // The rewrite happens from ANOTHER clone: pushing from `repo` would
      // update its own origin/main and the staleness would not reproduce.
      const other = join(ws, "stale-other");
      await git(ws, "clone", "-q", origin, other);
      await git(other, "push", "-q", "--force", "origin", `${base}:refs/heads/main`);
      const staleAllows = await gitStatus(
        repo,
        "merge-base",
        "--is-ancestor",
        await rev(repo, "topic"),
        "refs/remotes/origin/main",
      );
      expect({
        staleAllows,
        ...(await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"])),
      }).toEqual({
        staleAllows: 0,
        status: EXIT_REFUSED,
        stdout: lines(FETCH_STALE, "[branch] refs/heads/topic is at <sha3>"),
        stderr: differs("t.txt", "topic", "<sha3>"),
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario(
    "REFUSE: FETCH_HEAD, not the tracking ref - a fetch need not update origin/<mainline>",
    async (ws) => {
      // Narrow the remote's refspec: the fetch still retrieves the true tip
      // while origin/main stays frozen at a tip that DOES contain the branch.
      const { repo, origin } = await buildRepo(ws, "refspec");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      const base = await rev(repo, "main");
      await landTopic(repo);
      await git(repo, "fetch", "-q", "origin", "main");
      await git(repo, "config", "--unset-all", "remote.origin.fetch");
      await git(
        repo,
        "config",
        "remote.origin.fetch",
        "+refs/heads/unrelated/*:refs/remotes/origin/unrelated/*",
      );
      const other = join(ws, "refspec-other");
      await git(ws, "clone", "-q", origin, other);
      await git(other, "push", "-q", "--force", "origin", `${base}:refs/heads/main`);
      const outcome = await retire(ws, { repo }, [
        "--repo-root",
        repo,
        "--branch",
        "topic",
        "--execute",
      ]);
      // Control: the tracking ref is still stale AFTER the script's own fetch.
      const trackingStillStale =
        (await rev(repo, "refs/remotes/origin/main")) !== (await rev(repo, "FETCH_HEAD"));
      const staleAllows = await gitStatus(
        repo,
        "merge-base",
        "--is-ancestor",
        "topic",
        "refs/remotes/origin/main",
      );
      expect({ trackingStillStale, staleAllows, ...outcome }).toEqual({
        trackingStillStale: true,
        staleAllows: 0,
        status: EXIT_REFUSED,
        stdout: lines(FETCH_STALE, "[branch] refs/heads/topic is at <sha3>"),
        stderr: differs("t.txt", "topic", "<sha3>"),
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario(
    "BROKEN: an unknown branch ref exits 3, distinctly from an honest refusal",
    async (ws) => {
      const { repo } = await buildRepo(ws, "unknown");
      // 1 means "asked and answered no", 3 means "never answered"; git's own
      // exit for an unknown ref is 128, which the script must not pass through.
      const gitUnknown = await gitStatus(
        repo,
        "merge-base",
        "--is-ancestor",
        "main",
        "refs/heads/nope",
      );
      expect({
        gitUnknown,
        ...(await retire(ws, { repo, branch: "main" }, [
          "--repo-root",
          repo,
          "--branch",
          "no-such-branch",
        ])),
      }).toEqual({
        gitUnknown: 128,
        status: EXIT_BROKEN,
        stdout: FETCH,
        stderr:
          "BROKEN: refs/heads/no-such-branch does not resolve to a commit: an unanswered question, not a passed gate",
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario("ALLOW: a SQUASH-merged branch passes by three-way merge", async (ws) => {
    const { repo } = await buildRepo(ws, "squash");
    await commitOnBranch(repo, "topic", "t.txt", "topic\n");
    await squashLandTopic(repo);
    // Unrelated mainline movement after the squash must not count against it.
    await commitOnMain(repo, "other.txt", "someone else\n");
    await git(repo, "push", "-q", "origin", "main");
    const ancestry = await gitStatus(repo, "merge-base", "--is-ancestor", "topic", "main");
    expect({
      ancestry,
      ...(await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"])),
    }).toEqual({
      ancestry: 1,
      status: EXIT_OK,
      stdout: lines(FETCH, BRANCH, landedByMerge(), NO_TREE, HELD, DELETED, RETIRED),
      stderr: "",
      branch: "absent",
      tree: "none",
    });
  });

  scenario(
    "REFUSE: a squash-merged branch with a further commit refuses and names the path",
    async (ws) => {
      const { repo } = await buildRepo(ws, "squashmore");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await squashLandTopic(repo);
      await commitOnBranch(repo, "topic", "t2.txt", "not landed\n");
      expect(
        await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"]),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH),
        stderr: differs("t2.txt"),
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario(
    "REFUSE: a squash landing the mainline then REVERTED is not landed; the refusal names every path",
    async (ws) => {
      // The mainline no longer holds what the branch adds, so merging the
      // branch back in would re-apply it: the fail-closed direction of the
      // three-way merge, pinned so a "once landed, always landed" shortcut
      // cannot creep in.
      const { repo } = await buildRepo(ws, "reverted");
      await commitOnBranch(repo, "topic", "F", "f\n");
      await commitOnBranch(repo, "topic", "G", "g\n");
      await squashLandTopic(repo);
      await git(repo, "revert", "--no-edit", "HEAD");
      await git(repo, "push", "-q", "origin", "main");
      expect(
        await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"]),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH),
        stderr: differs("F, G"),
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario(
    "ALLOW: a squash-landed branch stays landed after a later mainline edit of a file it changed",
    async (ws) => {
      // The two-endpoint check refused this shape: the branch's version of F
      // differs from the mainline tip's, yet every line it added is there.
      const { repo } = await buildRepo(ws, "specimen");
      await commitOnMain(repo, "F", "one\ntwo\nthree\nfour\nfive\n");
      await git(repo, "push", "-q", "origin", "main");
      await git(repo, "branch", "-f", "topic", "main");
      const tree = join(ws, "specimen-tree");
      await git(repo, "worktree", "add", "-q", tree, "topic");
      writeFileSync(join(tree, "F"), "one\ntwo\nthree\nfour\nFIVE\n");
      writeFileSync(join(tree, "G"), "added\n");
      await git(tree, "add", "-A");
      await git(tree, "commit", "-qm", "edit F, add G");
      await git(repo, "worktree", "remove", "--force", tree);
      await squashLandTopic(repo);
      await commitOnMain(repo, "F", "ONE\ntwo\nthree\nfour\nFIVE\n");
      await git(repo, "push", "-q", "origin", "main");
      const twoEndpointDiff = await gitStatus(repo, "diff", "--quiet", "main", "topic", "--", "F");
      expect({
        twoEndpointDiff,
        ...(await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"])),
      }).toEqual({
        twoEndpointDiff: 1,
        status: EXIT_OK,
        stdout: lines(FETCH, BRANCH, landedByMerge(), NO_TREE, HELD, DELETED, RETIRED),
        stderr: "",
        branch: "absent",
        tree: "none",
      });
    },
  );

  scenario(
    "REFUSE: a directory rename split is a conflict that names no path, refused, not broken",
    async (ws) => {
      // merge-tree exits 1 with a tree and an EMPTY conflicted-file list here
      // (git's own documented case); the verdict is the exit status, so this is
      // a refusal, not "reported a conflict but named no path".
      const { repo } = await buildRepo(ws, "dirsplit");
      mkdirSync(join(repo, "z"));
      writeFileSync(join(repo, "z", "b"), "b\n");
      writeFileSync(join(repo, "z", "c"), "c\n");
      await git(repo, "add", "-A");
      await git(repo, "commit", "-qm", "z/b and z/c");
      await git(repo, "push", "-q", "origin", "main");
      await git(repo, "branch", "-f", "topic", "main");
      await commitOnBranch(repo, "topic", join("z", "d"), "d\n");
      mkdirSync(join(repo, "y"));
      mkdirSync(join(repo, "w"));
      await git(repo, "mv", join("z", "b"), join("y", "b"));
      await git(repo, "mv", join("z", "c"), join("w", "c"));
      await git(repo, "commit", "-qm", "split z");
      await git(repo, "push", "-q", "origin", "main");
      expect(
        await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"]),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH),
        stderr: `REFUSED: ${notContained()}, and merging it there CONFLICTS without a file-level path (a directory rename split)`,
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario(
    "REFUSE: a branch whose change CONFLICTS with the mainline's is refused with the conflict",
    async (ws) => {
      // Neither tree contains the other's version of the line, so nothing proves
      // the branch landed; the refusal says conflict, not "would change". From a
      // nested --repo-root, merge-tree prints cwd-relative names (`../base.txt`);
      // the refusal still names the repository path.
      const { repo } = await buildRepo(ws, "conflict");
      mkdirSync(join(repo, "sub"));
      await commitOnMain(repo, join("sub", "keep.txt"), "kept\n");
      await git(repo, "push", "-q", "origin", "main");
      await git(repo, "branch", "-f", "topic", "main");
      await commitOnBranch(repo, "topic", "base.txt", "topic\n");
      await commitOnMain(repo, "base.txt", "mainline\n");
      await git(repo, "push", "-q", "origin", "main");
      expect(
        await retire(ws, { repo }, [
          "--repo-root",
          join(repo, "sub"),
          "--branch",
          "topic",
          "--execute",
        ]),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH),
        stderr: conflicts("base.txt"),
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario("ALLOW: a REBASE-merged branch passes by three-way merge", async (ws) => {
    const { repo } = await buildRepo(ws, "rebase");
    await commitOnMain(repo, "other.txt", "moved ahead\n");
    await commitOnBranch(repo, "topic", "t.txt", "topic\n");
    await git(repo, "cherry-pick", "main..topic");
    await git(repo, "push", "-q", "origin", "main");
    const ancestry = await gitStatus(repo, "merge-base", "--is-ancestor", "topic", "main");
    expect({
      ancestry,
      ...(await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"])),
    }).toEqual({
      ancestry: 1,
      status: EXIT_OK,
      stdout: lines(FETCH, BRANCH, landedByMerge(), NO_TREE, HELD, DELETED, RETIRED),
      stderr: "",
      branch: "absent",
      tree: "none",
    });
  });

  scenario(
    "BROKEN: a merge-tree that fails, or a git without --write-tree, is exit 3, never a refusal",
    async (ws) => {
      // merge-tree exits 1 for a conflict AND for an argument it cannot merge;
      // only a printed tree id makes the 1 a conflict. An unknown option is
      // git's exit 129, which must name the version floor instead of refusing.
      // Unrelated histories are git's own 128: the message passes through
      // without the version hint, which would mislead there.
      const { repo } = await buildRepo(ws, "mergebroken");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await squashLandTopic(repo);
      const version = (await git(repo, "--version")).trim();
      const args = ["--repo-root", repo, "--branch", "topic", "--execute"];
      const failing = await retire(ws, { repo }, args, {
        env: gitFailingShim(ws, "mergefail", "merge-tree"),
      });
      const old = await retire(ws, { repo }, args, {
        env: gitShim(
          ws,
          "mergeold",
          `  *"merge-tree"*) echo "error: unknown option \\\`write-tree'" >&2; exit 129 ;;`,
        ),
      });
      const emptyTree = (await git(repo, "hash-object", "-t", "tree", "/dev/null")).trim();
      const root = (await git(repo, "commit-tree", emptyTree, "-m", "orphan")).trim();
      await git(repo, "branch", "-f", "topic", root);
      const orphan = await retire(ws, { repo }, args);
      expect({ failing, old, orphan }).toEqual({
        failing: {
          status: EXIT_BROKEN,
          stdout: lines(FETCH, BRANCH),
          stderr: `${mergeCouldNotRun} printed no tree (exit 1): shim: refusing merge-tree`,
          branch: "unchanged",
          tree: "none",
        },
        old: {
          status: EXIT_BROKEN,
          stdout: lines(FETCH, BRANCH),
          stderr: `${mergeCouldNotRun} exited 129 (${version}; 2.45 or newer is required): error: unknown option \`write-tree'`,
          branch: "unchanged",
          tree: "none",
        },
        orphan: {
          status: EXIT_BROKEN,
          stdout: lines(FETCH, BRANCH),
          stderr: `${mergeCouldNotRun} exited 128: fatal: refusing to merge unrelated histories`,
          branch: "unchanged",
          tree: "none",
        },
      });
    },
  );

  scenario(
    "ALLOW: a branch whose commits net to NO delta carries nothing the mainline lacks",
    async (ws) => {
      // Its tree is the mainline's own, so the merge gives that tree back; the
      // per-path check used to refuse this as "no delta to judge", a vacuity
      // guard the whole-tree comparison no longer needs.
      const { repo } = await buildRepo(ws, "nodelta");
      const tree = join(ws, "nodelta-tree");
      await git(repo, "worktree", "add", "-q", tree, "topic");
      await git(tree, "commit", "-q", "--allow-empty", "-m", "empty");
      await git(repo, "worktree", "remove", "--force", tree);
      expect(
        await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"]),
      ).toEqual({
        status: EXIT_OK,
        stdout: lines(FETCH, BRANCH, landedByMerge(), NO_TREE, HELD, DELETED, RETIRED),
        stderr: "",
        branch: "absent",
        tree: "none",
      });
    },
  );

  scenario(
    "REFUSE: a gitlink the mainline re-pointed after the squash is a conflict even under diff.ignoreSubmodules=all",
    async (ws) => {
      // The branch adds a submodule pointer and a file; both squash-land, then
      // the mainline points the gitlink elsewhere. Both sides added the gitlink
      // with different ids, so the merge conflicts on it; diff config does not
      // reach the merge, and a plain diff under that config would hide the gitlink.
      const { repo } = await buildRepo(ws, "gitlink");
      const first = "1111111111111111111111111111111111111111";
      const second = "2222222222222222222222222222222222222222";
      const tree = join(ws, "gitlink-tree");
      await git(repo, "worktree", "add", "-q", tree, "topic");
      await git(tree, "update-index", "--add", "--cacheinfo", `160000,${first},sub`);
      writeFileSync(join(tree, "t.txt"), "topic\n");
      await git(tree, "add", "t.txt");
      await git(tree, "commit", "-qm", "gitlink and file");
      await git(repo, "worktree", "remove", "--force", tree);
      await squashLandTopic(repo);
      await git(repo, "update-index", "--add", "--cacheinfo", `160000,${second},sub`);
      await git(repo, "commit", "-qm", "point the gitlink elsewhere");
      await git(repo, "push", "-q", "origin", "main");
      await git(repo, "config", "diff.ignoreSubmodules", "all");
      const hiddenByConfig = (await git(repo, "diff", "--name-only", "main", "topic")).trim();
      expect({
        hiddenByConfig,
        ...(await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"])),
      }).toEqual({
        hiddenByConfig: "",
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH),
        stderr: conflicts("sub"),
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario(
    "REFUSE: an unlanded file whose name is not valid UTF-8 is still named by the merge check",
    async (ws) => {
      // The name is built through `mktree -z` from raw bytes, since the
      // filesystem may refuse it; decoding it and passing it back to git as a
      // pathspec would name a path that does not exist and diff nothing.
      const { repo } = await buildRepo(ws, "rawname");
      const blob = (
        await gitBytes(repo, new TextEncoder().encode("unlanded\n"), "hash-object", "-w", "--stdin")
      )
        .toString("utf-8")
        .trim();
      const listing = await gitBytes(repo, undefined, "ls-tree", "-z", "main");
      const rawName = Buffer.concat([Buffer.from([0xff]), Buffer.from(".txt")]);
      const entries = Buffer.concat([
        listing,
        Buffer.from(`100644 blob ${blob}\t`),
        rawName,
        Buffer.from([0]),
      ]);
      const treeSha = (await gitBytes(repo, entries, "mktree", "-z")).toString("utf-8").trim();
      const commit = (
        await git(repo, "commit-tree", treeSha, "-p", "main", "-m", "raw-named file")
      ).trim();
      await git(repo, "update-ref", "refs/heads/topic", commit);
      const changed = await gitBytes(repo, undefined, "diff", "--name-only", "-z", "main", "topic");
      expect({
        rawByteInDiff: changed.includes(0xff),
        ...(await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"])),
      }).toEqual({
        rawByteInDiff: true,
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH),
        // The refusal prints the name decoded, so the invalid byte shows as U+FFFD.
        stderr: differs("\uFFFD.txt"),
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario(
    "BROKEN: a SHALLOW repository can never produce an honest not-contained refusal",
    async (ws) => {
      const { repo, origin } = await buildRepo(ws, "shallow");
      await commitOnBranch(repo, "topic", "t.txt", "unlanded\n");
      await git(repo, "push", "-q", "origin", "topic");
      const clone = join(ws, "shallow-clone");
      await git(ws, "clone", "-q", "--depth", "1", "--no-single-branch", `file://${origin}`, clone);
      await git(clone, "checkout", "-q", "-b", "topic", "origin/topic");
      await git(clone, "checkout", "-q", "main");
      const shallow = (await git(clone, "rev-parse", "--is-shallow-repository")).trim();
      expect({
        shallow,
        ...(await retire(ws, { repo: clone }, [
          "--repo-root",
          clone,
          "--branch",
          "topic",
          "--execute",
        ])),
      }).toEqual({
        shallow: "true",
        status: EXIT_BROKEN,
        stdout: lines(FETCH, BRANCH),
        stderr:
          "BROKEN: topic looks unlanded, but this is a SHALLOW repository: fetch --unshallow first",
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario("BROKEN: an unreadable shallow flag is not read as 'not shallow'", async (ws) => {
    const { repo } = await buildRepo(ws, "shallowbroken");
    await commitOnBranch(repo, "topic", "t.txt", "topic\n");
    await landTopic(repo);
    const env = gitFailingShim(ws, "shallowbroken", "--is-shallow-repository");
    expect(
      await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"], { env }),
    ).toEqual({
      status: EXIT_BROKEN,
      stdout: "",
      stderr:
        "BROKEN: git rev-parse --is-shallow-repository failed (exit 1): shim: refusing --is-shallow-repository",
      branch: "unchanged",
      tree: "none",
    });
  });

  scenario(
    "REFUSE: a pre-rebase original tip that is not contained is judged by merge and refused when it would change the tip",
    async (ws) => {
      const { repo } = await buildRepo(ws, "rebased");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      // An abandoned pre-rebase tip: a commit on no branch the mainline holds.
      const origTree = join(ws, "orig-tree");
      await git(repo, "worktree", "add", "-q", origTree, "-b", "orig", "main");
      writeFileSync(join(origTree, "orig.txt"), "pre-rebase\n");
      await git(origTree, "add", "-A");
      await git(origTree, "commit", "-qm", "pre-rebase work");
      const originalTip = await rev(origTree, "HEAD");
      await git(repo, "worktree", "remove", "--force", origTree);
      await landTopic(repo);
      expect(
        await retire(ws, { repo }, [
          "--repo-root",
          repo,
          "--branch",
          "topic",
          "--original-tip",
          originalTip,
          "--execute",
        ]),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH, LANDED),
        stderr: differs("orig.txt", "the pre-rebase tip", "<sha3>"),
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario(
    "REFUSE: a mainline rewritten while the gates ran invalidates the passed gate",
    async (ws) => {
      const { repo, origin } = await buildRepo(ws, "moved");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      const base = await rev(repo, "main");
      await landTopic(repo);
      const other = join(ws, "moved-other");
      await git(ws, "clone", "-q", origin, other);
      // The rewrite lands after the landing gate passed and before the
      // pre-destruction re-fetch.
      const env = afterGates(
        ws,
        "moved",
        1,
        `"${REAL_GIT}" -C "${other}" push -q --force origin ${base}:refs/heads/main`,
      );
      expect(
        await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"], {
          env,
        }),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH, LANDED, NO_TREE, MOVED),
        stderr: differs("t.txt", RECHECKED, "<sha2>", "<sha3>"),
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario(
    "REFUSE: a mainline rewritten while the gates ran is refused BEFORE the worktree is removed",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "orderly", "landed");
      const base = await rev(repo, "main~1");
      const other = join(ws, "orderly-other");
      await git(ws, "clone", "-q", (await git(repo, "remote", "get-url", "origin")).trim(), other);
      // The rewrite lands after the first worktree judgement. The re-fetch that
      // catches it must run before the removal, or the refusal arrives over a
      // worktree that is already gone.
      const env = afterGates(
        ws,
        "orderly",
        1,
        `"${REAL_GIT}" -C "${other}" push -q --force origin ${base}:refs/heads/main`,
      );
      expect(
        await retire(ws, { repo, tree }, ["--repo-root", repo, "--branch", "topic", "--execute"], {
          env,
        }),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH, LANDED, clean("<ws>/orderly-tree"), MOVED),
        stderr: differs("t.txt", RECHECKED, "<sha2>", "<sha3>"),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario("REFUSE: the re-check covers the PRE-REBASE tip, not only the branch", async (ws) => {
    // A rewrite while the gates ran keeps the rebased commits while dropping
    // the separately-required original tip.
    const { repo, origin } = await buildRepo(ws, "recheckorig");
    await commitOnBranch(repo, "topic", "t.txt", "topic\n");
    await commitOnMain(repo, "orig.txt", "pre-rebase\n");
    const originalTip = await rev(repo, "main");
    const beforeOriginal = await rev(repo, "main~1");
    await landTopic(repo);
    await git(repo, "push", "-q", "origin", "topic");
    const other = join(ws, "recheckorig-other");
    await git(ws, "clone", "-q", origin, other);
    await git(other, "checkout", "-q", "-B", "rewritten", beforeOriginal);
    await git(other, "merge", "-q", "--no-ff", "-m", "re-land topic", "origin/topic");
    const env = afterGates(
      ws,
      "recheckorig",
      1,
      `"${REAL_GIT}" -C "${other}" push -q --force origin rewritten:refs/heads/main`,
    );
    expect(
      await retire(
        ws,
        { repo },
        ["--repo-root", repo, "--branch", "topic", "--original-tip", originalTip, "--execute"],
        { env },
      ),
    ).toEqual({
      status: EXIT_REFUSED,
      stdout: lines(
        FETCH,
        BRANCH,
        LANDED,
        "[landed] by ancestry: the pre-rebase tip is contained in <sha1>",
        NO_TREE,
        MOVED,
        `[recheck] by ancestry: ${RECHECKED} is contained in <sha3>`,
      ),
      stderr: differs(
        "orig.txt",
        "the pre-rebase tip (re-checked: origin/main moved <sha1> -> <sha3> while the gates ran)",
        "<sha4>",
        "<sha3>",
      ),
      branch: "unchanged",
      tree: "none",
    });
  });

  scenario(
    "REFUSE: a rename whose deletion half did not land is judged as two paths",
    async (ws) => {
      // Rename detection would report only the destination, so the surviving
      // source file on the mainline would never be compared.
      const { repo } = await buildRepo(ws, "rename");
      const tree = join(ws, "rename-tree");
      await git(repo, "worktree", "add", "-q", tree, "topic");
      await git(tree, "mv", "base.txt", "renamed.txt");
      await git(tree, "commit", "-qm", "rename");
      await git(repo, "worktree", "remove", "--force", tree);
      writeFileSync(join(repo, "renamed.txt"), "base\n");
      await git(repo, "add", "-A");
      await git(repo, "commit", "-qm", "the add half only");
      await git(repo, "push", "-q", "origin", "main");
      expect(
        await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"]),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH),
        stderr: differs("base.txt"),
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario("REFUSE: a mode-only difference at the tip is judged", async (ws) => {
    const { repo } = await buildRepo(ws, "mode");
    const tree = join(ws, "mode-tree");
    await git(repo, "worktree", "add", "-q", tree, "topic");
    await git(tree, "update-index", "--chmod=+x", "base.txt");
    await git(tree, "commit", "-qm", "make executable");
    await git(repo, "worktree", "remove", "--force", tree);
    await squashLandTopic(repo);
    await git(repo, "update-index", "--chmod=-x", "base.txt");
    await git(repo, "commit", "-qm", "mode back");
    await git(repo, "push", "-q", "origin", "main");
    expect(
      await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"]),
    ).toEqual({
      status: EXIT_REFUSED,
      stdout: lines(FETCH, BRANCH),
      stderr: differs("base.txt"),
      branch: "unchanged",
      tree: "none",
    });
  });

  scenario(
    "REFUSE: diff.relative from a nested --repo-root cannot hide an unlanded path",
    async (ws) => {
      const { repo } = await buildRepo(ws, "relative");
      const tree = join(ws, "relative-tree");
      await git(repo, "worktree", "add", "-q", tree, "topic");
      mkdirSync(join(tree, "sub"));
      writeFileSync(join(tree, "sub", "in.txt"), "inside\n");
      writeFileSync(join(tree, "out.txt"), "outside\n");
      await git(tree, "add", "-A");
      await git(tree, "commit", "-qm", "inside and outside");
      await git(repo, "worktree", "remove", "--force", tree);
      await squashLandTopic(repo);
      await commitOnBranch(repo, "topic", "out2.txt", "also outside, not landed\n");
      await git(repo, "config", "diff.relative", "true");
      expect(
        await retire(ws, { repo }, [
          "--repo-root",
          join(repo, "sub"),
          "--branch",
          "topic",
          "--execute",
        ]),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH),
        stderr: differs("out2.txt"),
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario("SAFETY: a GIT_DIR inherited from a hook cannot retarget the run", async (ws) => {
    const { repo } = await buildRepo(ws, "gitdir");
    await commitOnBranch(repo, "topic", "t.txt", "topic\n");
    await landTopic(repo);
    const decoy = await buildRepo(ws, "gitdir-decoy");
    expect({
      ...(await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"], {
        env: { GIT_DIR: join(decoy.repo, ".git"), GIT_WORK_TREE: decoy.repo },
      })),
      decoyTopic: await tip(decoy.repo, "topic"),
    }).toEqual({
      status: EXIT_OK,
      stdout: ALLOW_NO_TREE,
      stderr: "",
      branch: "absent",
      tree: "none",
      decoyTopic: await rev(decoy.repo, "main"),
    });
  });

  scenario("BROKEN: a private-ref clear that FAILS stops the fetch", async (ws) => {
    const { repo } = await buildRepo(ws, "clearfail");
    await commitOnBranch(repo, "topic", "t.txt", "topic\n");
    await landTopic(repo);
    const env = gitFailingShim(ws, "clearfail", "update-ref -d --no-deref refs/retire-branch/");
    expect(
      await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"], { env }),
    ).toEqual({
      status: EXIT_BROKEN,
      stdout: "",
      // The teardown's own drop fails under the same shim, and says so first.
      stderr: lines(
        "note: refs/retire-branch/<pid>/mainline was left behind in <ws>/clearfail",
        "BROKEN: refs/retire-branch/<pid>/mainline could not be cleared before fetching: shim: refusing update-ref -d --no-deref refs/retire-branch/",
      ),
      branch: "unchanged",
      tree: "none",
    });
  });

  scenario(
    "REFUSE: a concurrent fetch that rewrites FETCH_HEAD cannot supply the reference",
    async (ws) => {
      // Right after the run's own fetch, another fetch in the same worktree
      // points FETCH_HEAD at the unlanded topic itself.
      const { repo } = await buildRepo(ws, "fetchhead");
      await commitOnBranch(repo, "topic", "t.txt", "unlanded\n");
      await git(repo, "push", "-q", "origin", "topic");
      const env = gitShim(
        ws,
        "fetchhead",
        `  *fetch*refs/retire-branch/*) "${REAL_GIT}" "$@"; rc=$?; "${REAL_GIT}" -C "${repo}" fetch -q origin refs/heads/topic; exit $rc ;;`,
      );
      const outcome = await retire(
        ws,
        { repo },
        ["--repo-root", repo, "--branch", "topic", "--execute"],
        { env },
      );
      expect({
        fetchHeadIsTopic: (await rev(repo, "FETCH_HEAD")) === (await rev(repo, "topic")),
        ...outcome,
      }).toEqual({
        fetchHeadIsTopic: true,
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH),
        stderr: differs("t.txt"),
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario("HYGIENE: the private fetch ref is dropped on success AND on refusal", async (ws) => {
    const { repo } = await buildRepo(ws, "privateref");
    await commitOnBranch(repo, "topic", "t.txt", "unlanded\n");
    const refused = await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic"]);
    const afterRefusal = await fetchRefs(repo);
    await landTopic(repo);
    const ok = await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"]);
    expect({ refused, afterRefusal, ok, afterSuccess: await fetchRefs(repo) }).toEqual({
      refused: {
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH),
        stderr: differs("t.txt"),
        branch: "unchanged",
        tree: "none",
      },
      afterRefusal: "",
      ok: { status: EXIT_OK, stdout: ALLOW_NO_TREE, stderr: "", branch: "absent", tree: "none" },
      afterSuccess: "",
    });
  });
});

describe("retire-branch.mts worktree gates", () => {
  scenario("REFUSE: a DIRTY worktree blocks the removal and the deletion", async (ws) => {
    const { repo, tree } = await topicInTree(ws, "dirty", "landed");
    writeFileSync(join(tree, "scratch.txt"), "unsaved work\n");
    expect(
      await retire(ws, { repo, tree }, ["--repo-root", repo, "--branch", "topic", "--execute"]),
    ).toEqual({
      status: EXIT_REFUSED,
      stdout: lines(FETCH, BRANCH, LANDED),
      stderr: holdsWork("<ws>/dirty-tree", ["1 uncommitted change(s): ?? scratch.txt"]),
      branch: "unchanged",
      tree: "present",
    });
  });

  scenario(
    "REFUSE: an in-progress merge is named even though the tree is also dirty",
    async (ws) => {
      const { repo } = await buildRepo(ws, "inprogress");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await commitOnMain(repo, "other.txt", "other\n");
      await landTopic(repo);
      const tree = join(ws, "inprogress-tree");
      await git(repo, "worktree", "add", "-q", tree, "topic");
      await gitStatus(tree, "merge", "--no-commit", "--no-ff", "main");
      expect(
        await retire(ws, { repo, tree }, ["--repo-root", repo, "--branch", "topic", "--execute"]),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH, LANDED),
        stderr: holdsWork("<ws>/inprogress-tree", [
          "1 uncommitted change(s): A  other.txt",
          "an operation is in progress (MERGE_HEAD present)",
        ]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario("REFUSE: a LOCKED worktree is never removed", async (ws) => {
    const { repo, tree } = await topicInTree(ws, "locked", "landed");
    await git(repo, "worktree", "lock", "--reason", "on a USB stick", tree);
    expect(
      await retire(ws, { repo, tree }, ["--repo-root", repo, "--branch", "topic", "--execute"]),
    ).toEqual({
      status: EXIT_REFUSED,
      stdout: lines(FETCH, BRANCH, LANDED),
      stderr: holdsWork("<ws>/locked-tree", ["the worktree is locked: on a USB stick"]),
      branch: "unchanged",
      tree: "present",
    });
  });

  scenario(
    "REFUSE: a stash on the branch blocks it, even though the worktree reads CLEAN",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "stash", "landed");
      writeFileSync(join(tree, "t.txt"), "work in progress\n");
      await git(tree, "stash", "push", "-q", "-m", "wip");
      const cleanTree = (await git(tree, "status", "--porcelain", "-uall")).trim() === "";
      expect({
        cleanTree,
        ...(await retire(ws, { repo, tree }, [
          "--repo-root",
          repo,
          "--branch",
          "topic",
          "--execute",
        ])),
      }).toEqual({
        cleanTree: true,
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH, LANDED),
        stderr: holdsWork("<ws>/stash-tree", [
          "a stash belongs to this branch: stash@{0}: On topic: wip",
        ]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario("REFUSE: a live process with its cwd in the worktree blocks the removal", async (ws) => {
    const { repo, tree } = await topicInTree(ws, "writer", "landed");
    const parked = park(tree);
    try {
      expect(
        await retire(ws, { repo, tree }, ["--repo-root", repo, "--branch", "topic", "--execute"]),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH, LANDED),
        stderr: holdsWork("<ws>/writer-tree", [
          "a live process has its cwd inside the worktree: pid <pid> (cat) cwd <ws>/writer-tree",
        ]),
        branch: "unchanged",
        tree: "present",
      });
    } finally {
      parked.kill("SIGKILL");
    }
  });

  scenario(
    "REFUSE: the branch checked out in the MAIN worktree is never deleted underneath it",
    async (ws) => {
      const { repo } = await buildRepo(ws, "mainwt");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await landTopic(repo);
      await git(repo, "checkout", "-q", "topic");
      expect(
        await retire(ws, { repo, tree: repo }, [
          "--repo-root",
          repo,
          "--branch",
          "topic",
          "--execute",
        ]),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH, LANDED),
        stderr: holdsWork("<ws>/mainwt", [
          "refs/heads/topic is checked out in the MAIN worktree; switch it to another branch first",
        ]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario("REHEARSE: without --execute every gate runs and nothing is destroyed", async (ws) => {
    const { repo, tree } = await topicInTree(ws, "rehearse", "landed");
    expect(await retire(ws, { repo, tree }, ["--repo-root", repo, "--branch", "topic"])).toEqual({
      status: EXIT_OK,
      stdout: lines(
        FETCH,
        BRANCH,
        LANDED,
        clean("<ws>/rehearse-tree"),
        "[worktree] would remove <ws>/rehearse-tree (add --execute)",
        WOULD_DELETE,
        REHEARSED,
      ),
      stderr: "",
      branch: "unchanged",
      tree: "present",
    });
  });

  scenario(
    "REFUSE: a push landing between the gate and the deletion loses the lease",
    async (ws) => {
      const { repo } = await buildRepo(ws, "lease");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await landTopic(repo);
      const moved = await rev(repo, "main");
      // The branch moves after the landing gate judged it: the sha the gate saw
      // is no longer the sha the ref holds.
      const env = afterGates(
        ws,
        "lease",
        1,
        `"${REAL_GIT}" -C "${repo}" update-ref refs/heads/topic ${moved}`,
      );
      expect(
        await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"], {
          env,
        }),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH, LANDED, NO_TREE, HELD),
        stderr:
          "REFUSED: refs/heads/topic was not deleted: it is no longer at the verified <sha2> (now <sha1>). Something landed between the gate and the deletion; re-run.",
        branch: "moved",
        tree: "none",
      });
    },
  );

  scenario("BROKEN: an lsof that answers nothing is exit 3, never an all-clear", async (ws) => {
    const { repo, tree } = await topicInTree(ws, "lsofbroken", "landed");
    // Exit 0 with no output: a shape a real lsof cannot produce.
    const env = onPath(shimDir(ws, "lsofbroken", "lsof", "exit 0"));
    const args = ["--repo-root", repo, "--branch", "topic", "--execute"];
    const probed = await retire(ws, { repo, tree }, args, { env });
    // The documented way past it trades the evidence for an explicit decision.
    const waived = await retire(ws, { repo, tree }, [...args, "--no-writer-check"], { env });
    expect({ probed, waived }).toEqual({
      probed: {
        status: EXIT_BROKEN,
        stdout: lines(FETCH, BRANCH, LANDED),
        stderr: probeBroken(
          "<ws>/lsofbroken-tree",
          "lsof returned zero cwd records: broken probe, not a quiet host",
        ),
        branch: "unchanged",
        tree: "present",
      },
      waived: {
        status: EXIT_OK,
        stdout: lines(
          FETCH,
          BRANCH,
          LANDED,
          SKIPPED,
          cleanUnproven("<ws>/lsofbroken-tree"),
          HELD,
          removed("<ws>/lsofbroken-tree"),
          DELETED,
          RETIRED,
        ),
        stderr: "",
        branch: "absent",
        tree: "absent",
      },
    });
  });

  scenario(
    "BROKEN: a PARTIAL lsof scan (non-zero exit with output) is not an all-clear",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "lsofpartial", "landed");
      const env = onPath(
        shimDir(ws, "lsofpartial", "lsof", 'printf "p1\\ncsh\\nn/tmp\\n"\nexit 1'),
      );
      expect(
        await retire(ws, { repo, tree }, ["--repo-root", repo, "--branch", "topic", "--execute"], {
          env,
        }),
      ).toEqual({
        status: EXIT_BROKEN,
        stdout: lines(FETCH, BRANCH, LANDED),
        stderr: probeBroken(
          "<ws>/lsofpartial-tree",
          "lsof exited 1: a partial scan is not an all-clear",
        ),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE: two worktrees holding one branch are never retired under each other",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "twowt", "landed");
      const second = join(ws, "twowt-b");
      await git(repo, "worktree", "add", "-q", "--force", second, "topic");
      expect({
        ...(await retire(ws, { repo, tree }, [
          "--repo-root",
          repo,
          "--branch",
          "topic",
          "--execute",
        ])),
        second: existsSync(second),
      }).toEqual({
        status: EXIT_REFUSED,
        stdout: "",
        stderr:
          "REFUSED: refs/heads/topic is checked out in 2 worktrees at once; release all but one first",
        branch: "unchanged",
        tree: "present",
        second: true,
      });
    },
  );

  scenario("BROKEN: a stash list that failed to be read is not an empty stash list", async (ws) => {
    const { repo } = await buildRepo(ws, "stashbroken");
    await commitOnBranch(repo, "topic", "t.txt", "topic\n");
    await landTopic(repo);
    const env = gitFailingShim(ws, "stashbroken", "stash list");
    expect(
      await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"], { env }),
    ).toEqual({
      status: EXIT_BROKEN,
      stdout: lines(FETCH, BRANCH, LANDED, NO_TREE),
      stderr:
        "BROKEN: git stash list failed: shim: refusing stash list - a stash list that failed to be read is not an empty stash list",
      branch: "unchanged",
      tree: "none",
    });
  });

  rootless(
    "BROKEN: refs/stash standing over a reflog git cannot read is not an empty stash list",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "stashlog", "landed");
      writeFileSync(join(tree, "t.txt"), "draft\n");
      await git(tree, "stash", "push", "-q", "-m", "wip");
      const log = join(repo, ".git", "logs", "refs", "stash");
      chmodSync(log, 0o000);
      let listed: string;
      let outcome: Outcome;
      try {
        // Control: git's own listing prints nothing and exits 0 over the unreadable log.
        listed = await git(repo, "stash", "list");
        outcome = await retire(ws, { repo, tree }, [
          "--repo-root",
          repo,
          "--branch",
          "topic",
          "--execute",
        ]);
      } finally {
        chmodSync(log, 0o644);
      }
      expect({ listed, ...outcome }).toEqual({
        listed: "",
        status: EXIT_BROKEN,
        stdout: lines(FETCH, BRANCH, LANDED),
        stderr:
          "BROKEN: refs/stash exists but git stash list printed nothing; its reflog cannot be read - a stash list that failed to be read is not an empty stash list",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario("REFUSE: a stash survives a branch RENAME, caught by the at-tip signal", async (ws) => {
    const { repo, tree } = await topicInTree(ws, "stashrename", "landed");
    writeFileSync(join(tree, "t.txt"), "work in progress\n");
    await git(tree, "stash", "push", "-q", "-m", "wip");
    // The reflog subject still says "On topic"; name matching alone goes blind.
    await git(repo, "branch", "-m", "topic", "renamed");
    expect(
      await retire(ws, { repo, branch: "renamed", tree }, [
        "--repo-root",
        repo,
        "--branch",
        "renamed",
        "--execute",
      ]),
    ).toEqual({
      status: EXIT_REFUSED,
      stdout: lines(
        FETCH,
        "[branch] refs/heads/renamed is at <sha2>",
        "[landed] by ancestry: renamed is contained in <sha1>",
      ),
      stderr: holdsWork("<ws>/stashrename-tree", [
        "a stash belongs to this branch: stash@{0}: On topic: wip",
      ]),
      branch: "unchanged",
      tree: "present",
    });
  });

  scenario(
    "BROKEN: a deletion that fails with the ref UNCHANGED is not a lost lease",
    async (ws) => {
      const { repo } = await buildRepo(ws, "delbroken");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await landTopic(repo);
      const env = gitFailingShim(ws, "delbroken", "-d --no-deref --end-of-options");
      expect(
        await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"], {
          env,
        }),
      ).toEqual({
        status: EXIT_BROKEN,
        stdout: lines(FETCH, BRANCH, LANDED, NO_TREE, HELD),
        stderr:
          "BROKEN: refs/heads/topic is still at the verified <sha2> but the deletion failed: shim: refusing -d --no-deref --end-of-options. The lease held; the write did not.",
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario(
    "SAFETY: shell metacharacters in a printed command are quoted, and branch names are not interpolated at all",
    async (ws) => {
      const { repo } = await buildRepo(ws, "metachar");
      const hostile = "wip/a;b$(id)";
      await git(repo, "branch", hostile, "main");
      const tree = join(ws, "meta ;dir$(id)");
      await git(repo, "worktree", "add", "-q", tree, hostile);
      writeFileSync(join(tree, ".gitignore"), "junk/\n");
      await git(tree, "add", "-A");
      await git(tree, "commit", "-qm", "ignore junk");
      mkdirSync(join(tree, "junk"), { recursive: true });
      writeFileSync(join(tree, "junk", "artifact.bin"), "build output\n");
      await landTopicNamed(repo, hostile);
      const rehearsed = await retire(ws, { repo, branch: hostile, tree }, [
        "--repo-root",
        repo,
        "--branch",
        hostile,
      ]);
      // A refusal names the branch as a label only; the printed transcript shows
      // that no command line carries the raw name where a paste would run it.
      const { repo: repo2 } = await buildRepo(ws, "metachar2");
      await git(repo2, "branch", hostile, "main");
      await commitOnBranch(repo2, hostile, "u.txt", "unlanded\n");
      const refused = await retire(ws, { repo: repo2, branch: hostile }, [
        "--repo-root",
        repo2,
        "--branch",
        hostile,
      ]);
      expect({ rehearsed, refused }).toEqual({
        rehearsed: {
          status: EXIT_OK,
          stdout: lines(
            FETCH,
            "[branch] refs/heads/wip/a;b$(id) is at <sha2>",
            "[landed] by ancestry: wip/a;b$(id) is contained in <sha1>",
            "[worktree] 1 ignored entry(ies) will be destroyed with the tree, a nested repository counting once (list them with: " +
              "git -C '<ws>/meta ;dir$(id)' -c core.ignoreCase=false -c core.fsmonitor=false status --porcelain -uall --ignore-submodules=none --ignored)",
            clean("<ws>/meta ;dir$(id)"),
            "[worktree] would remove <ws>/meta ;dir$(id) (add --execute)",
            "[delete] would delete refs/heads/wip/a;b$(id) at <sha2> (add --execute)",
            "REHEARSED: every gate passed for wip/a;b$(id); nothing was destroyed",
          ),
          stderr: "",
          branch: "unchanged",
          tree: "present",
        },
        refused: {
          status: EXIT_REFUSED,
          stdout: lines(FETCH, "[branch] refs/heads/wip/a;b$(id) is at <sha2>"),
          stderr: differs("u.txt", hostile),
          branch: "unchanged",
          tree: "none",
        },
      });
    },
  );

  scenario(
    "BROKEN: a bare repository is refused, not measured as if it had a worktree",
    async (ws) => {
      const { origin } = await buildRepo(ws, "bare");
      // `rev-parse --is-inside-work-tree` prints "false" and exits ZERO here.
      expect(
        await retire(ws, { repo: origin, branch: "main" }, [
          "--repo-root",
          origin,
          "--branch",
          "topic",
        ]),
      ).toEqual({
        status: EXIT_BROKEN,
        stdout: "",
        stderr: "BROKEN: <ws>/bare-origin.git is a bare repository; a working tree is needed",
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario("SAFETY: the script runs from an install path containing a space", async (ws) => {
    const spacedDir = join(ws, "dir with space");
    cpSync(dirname(SCRIPT), spacedDir, { recursive: true });
    const copy = join(spacedDir, "retire-branch.mts");
    const { repo } = await buildRepo(ws, "spaced");
    await commitOnBranch(repo, "topic", "t.txt", "topic\n");
    await landTopic(repo);
    expect(
      await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"], {
        script: copy,
      }),
    ).toEqual({
      status: EXIT_OK,
      stdout: ALLOW_NO_TREE,
      stderr: "",
      branch: "absent",
      tree: "none",
    });
  });

  scenario(
    "REFUSE: a SYMBOLIC branch ref is never deleted, because that deletes its target",
    async (ws) => {
      const { repo } = await buildRepo(ws, "symref");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await landTopic(repo);
      await git(repo, "symbolic-ref", "refs/heads/alias", "refs/heads/main");
      const mainBefore = await rev(repo, "main");
      expect({
        ...(await retire(ws, { repo, branch: "alias" }, [
          "--repo-root",
          repo,
          "--branch",
          "alias",
          "--execute",
        ])),
        main: await tip(repo, "main"),
      }).toEqual({
        status: EXIT_REFUSED,
        stdout: FETCH,
        stderr:
          "REFUSED: refs/heads/alias is a SYMBOLIC ref -> refs/heads/main; deleting it would delete that target. Resolve the symbolic ref before retrying.",
        branch: "unchanged",
        tree: "none",
        main: mainBefore,
      });
    },
  );

  scenario("ALLOW: running from INSIDE the worktree being retired still completes", async (ws) => {
    const { repo, tree } = await topicInTree(ws, "insidewt", "landed");
    // --repo-root AND cwd are the worktree about to be removed: the real shape
    // of "I am standing in the branch I am retiring".
    expect({
      ...(await retire(
        ws,
        { repo, tree },
        ["--repo-root", tree, "--branch", "topic", "--execute"],
        {
          cwd: tree,
        },
      )),
      leftover: await fetchRefs(repo),
    }).toEqual({
      status: EXIT_OK,
      stdout: lines(
        "[anchor] --repo-root is inside the worktree being removed; the removal and the steps after it run from <ws>/insidewt",
        allowWithTree("<ws>/insidewt-tree"),
      ),
      stderr: "",
      branch: "absent",
      tree: "absent",
      leftover: "",
    });
  });

  scenario(
    "BROKEN: a postcondition that cannot be READ is never reported as LANDED",
    async (ws) => {
      const { repo } = await buildRepo(ws, "postcond");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await landTopic(repo);
      const marker = join(ws, "postcond-deleted");
      const env = gitShim(
        ws,
        "postcond",
        `  *"update-ref"*"refs/heads/topic"*) : > "${marker}" ;;`,
        `  *show-ref*--exists*refs/heads/topic*) if [ -f "${marker}" ]; then echo "shim: cannot read the ref" >&2; exit 1; fi ;;`,
      );
      expect(
        await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"], {
          env,
        }),
      ).toEqual({
        status: EXIT_BROKEN,
        stdout: lines(FETCH, BRANCH, LANDED, NO_TREE, HELD),
        stderr:
          "BROKEN: update-ref reported success but refs/heads/topic could not be re-read to confirm it (show-ref --exists refs/heads/topic exited 1: shim: cannot read the ref)",
        branch: "absent",
        tree: "none",
      });
    },
  );

  scenario("BROKEN: a DANGLING symref left behind is not the absence of a branch", async (ws) => {
    const { repo } = await buildRepo(ws, "dangling");
    await commitOnBranch(repo, "topic", "t.txt", "topic\n");
    await landTopic(repo);
    // show-ref and rev-parse answer for this exactly as for a missing ref.
    const env = gitShim(
      ws,
      "dangling",
      `  *"update-ref"*"refs/heads/topic"*) "${REAL_GIT}" -C "${repo}" symbolic-ref refs/heads/topic refs/heads/ghost; exit 0 ;;`,
    );
    expect({
      ...(await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"], {
        env,
      })),
      symref: (await git(repo, "symbolic-ref", "refs/heads/topic")).trim(),
    }).toEqual({
      status: EXIT_BROKEN,
      stdout: lines(FETCH, BRANCH, LANDED, NO_TREE, HELD),
      stderr:
        "BROKEN: update-ref reported success but refs/heads/topic could not be re-read to confirm it (refs/heads/topic is a dangling symbolic ref -> refs/heads/ghost)",
      branch: "moved",
      tree: "none",
      symref: "refs/heads/ghost",
    });
  });

  scenario(
    "BROKEN: an unreadable symbolic-ref probe is not the absence of a branch",
    async (ws) => {
      const { repo } = await buildRepo(ws, "symrefbroken");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await landTopic(repo);
      const marker = join(ws, "symrefbroken-deleted");
      const env = gitShim(
        ws,
        "symrefbroken",
        `  *"-d --no-deref --end-of-options"*) : > "${marker}" ;;`,
        `  *"symbolic-ref"*"refs/heads/topic"*) if [ -f "${marker}" ]; then echo "shim: symbolic-ref failed" >&2; exit 128; fi ;;`,
      );
      expect(
        await retire(ws, { repo }, ["--repo-root", repo, "--branch", "topic", "--execute"], {
          env,
        }),
      ).toEqual({
        status: EXIT_BROKEN,
        stdout: lines(FETCH, BRANCH, LANDED, NO_TREE, HELD),
        stderr:
          "BROKEN: update-ref reported success but refs/heads/topic could not be re-read to confirm it (symbolic-ref could not say whether refs/heads/topic exists: shim: symbolic-ref failed)",
        branch: "absent",
        tree: "none",
      });
    },
  );

  scenario(
    "REFUSE: a branch that ACQUIRES a worktree while the gates run is not deleted",
    async (ws) => {
      const { repo } = await buildRepo(ws, "acquired");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await landTopic(repo);
      const stolen = join(ws, "acquired-tree");
      // The holder set is read at the top of the run; the sha lease says nothing
      // about worktree ownership.
      const env = afterGates(
        ws,
        "acquired",
        1,
        `"${REAL_GIT}" -C "${repo}" worktree add -q --force "${stolen}" topic >/dev/null 2>&1`,
      );
      expect(
        await retire(
          ws,
          { repo, tree: stolen },
          ["--repo-root", repo, "--branch", "topic", "--execute"],
          { env },
        ),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH, LANDED, NO_TREE, HELD),
        stderr:
          "REFUSED: refs/heads/topic acquired a worktree while the gates ran (<ws>/acquired-tree)",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE: a worktree that SWITCHES branches while the gates run is not removed",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "switched", "landed");
      await git(repo, "branch", "other", "main");
      // The first capture said this tree holds `topic`; it is then repurposed
      // before the pre-destruction re-capture.
      const env = duringRefetch(
        ws,
        "switched",
        `"${REAL_GIT}" -C "${tree}" checkout -q other 2>/dev/null`,
      );
      expect(
        await retire(ws, { repo, tree }, ["--repo-root", repo, "--branch", "topic", "--execute"], {
          env,
        }),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH, LANDED, clean("<ws>/switched-tree"), HELD),
        stderr:
          "REFUSED: <ws>/switched-tree no longer holds refs/heads/topic on its own (now held by: nobody)",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE: a process that ENTERS the worktree while the gates run blocks the removal",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "entered", "landed");
      // The arrival happens on the second fetch (the pre-removal re-fetch), after
      // the first capture. The >/dev/null 2>&1 is load-bearing: a backgrounded
      // child inheriting the shim's pipes would block the fetch for the whole sleep.
      const env = duringRefetch(
        ws,
        "entered",
        `( cd "${tree}" && exec sleep 20 ) >/dev/null 2>&1 & sleep 1`,
      );
      expect(
        await retire(ws, { repo, tree }, ["--repo-root", repo, "--branch", "topic", "--execute"], {
          env,
        }),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH, LANDED, clean("<ws>/entered-tree"), HELD),
        stderr: holdsWork(
          "<ws>/entered-tree",
          [
            "a live process has its cwd inside the worktree while the gates ran: pid <pid> (sleep) cwd <ws>/entered-tree",
          ],
          " while the gates ran",
        ),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "ALLOW: a real parent SHELL sitting in the worktree does not block its retirement",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "parentshell", "landed");
      // A SHELL whose cwd is the worktree stays alive as the script's parent:
      // the process lsof actually reports in a real terminal.
      const result = await spawnText(
        [
          "sh",
          "-c",
          `cd ${JSON.stringify(tree)} && ${JSON.stringify(process.execPath)} ${JSON.stringify(SCRIPT)} --repo-root ${JSON.stringify(tree)} --branch topic --execute`,
        ],
        { timeoutMs: 120_000 },
      );
      const numbered = new Map<string, string>();
      expect({
        status: result.status,
        stdout: normalize(result.stdout, ws, numbered).replace(
          /\((sh|bash|zsh|dash)\)/,
          "(<shell>)",
        ),
        stderr: normalize(result.stderr, ws, numbered),
        branch: await tip(repo, "topic"),
        tree: existsSync(tree),
      }).toEqual({
        status: EXIT_OK,
        stdout: lines(
          "[anchor] --repo-root is inside the worktree being removed; the removal and the steps after it run from <ws>/parentshell",
          FETCH,
          BRANCH,
          LANDED,
          "[worktree] your own shell is inside this worktree (pid <pid> (<shell>) cwd <ws>/parentshell-tree); cd out afterwards",
          clean("<ws>/parentshell-tree"),
          HELD,
          removed("<ws>/parentshell-tree"),
          DELETED,
          RETIRED,
        ),
        stderr: "",
        branch: "absent",
        tree: false,
      });
    },
  );

  scenario(
    "REFUSE: a worktree that COMMITS while the gates run is not removed on an expired reading",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "committed", "landed");
      // Without the tip re-check the tree is removed and the pinned deletion
      // then refuses: a run that ends in a refusal having destroyed something.
      // The commit is built here and only the ref moves inside the shim: the
      // script strips GIT_* from its children, so a commit made by the shim
      // would need the host's global identity and fail on a bare runner.
      const late = (
        await git(repo, "commit-tree", "topic^{tree}", "-p", "topic", "-m", "late work")
      ).trim();
      const env = duringRefetch(
        ws,
        "committed",
        `"${REAL_GIT}" -C "${tree}" update-ref refs/heads/topic ${late}`,
      );
      expect(
        await retire(ws, { repo, tree }, ["--repo-root", repo, "--branch", "topic", "--execute"], {
          env,
        }),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH, LANDED, clean("<ws>/committed-tree"), HELD),
        stderr:
          "REFUSED: <ws>/committed-tree committed while the gates ran (refs/heads/topic is now at <sha3>, verified at <sha2>)",
        branch: "moved",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE: work appearing DURING the final fetch is caught by the re-capture",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "latework", "landed");
      // A file written during the pre-removal fetch leaves a tree that still
      // holds the right branch at the right tip with no live writer.
      const env = duringRefetch(ws, "latework", `echo late > "${tree}/unsaved.txt"`);
      expect(
        await retire(ws, { repo, tree }, ["--repo-root", repo, "--branch", "topic", "--execute"], {
          env,
        }),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH, LANDED, clean("<ws>/latework-tree"), HELD),
        stderr: holdsWork(
          "<ws>/latework-tree",
          ["1 uncommitted change(s): ?? unsaved.txt"],
          " while the gates ran",
        ),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  // The same mid-probe move, with and without the writer waiver: the flag waives
  // one probe, never the closing tip re-read.
  const midProbeMoves: Array<{ id: string; extra: string[]; stdout: (tree: string) => string }> = [
    {
      id: "with the writer probe",
      extra: [],
      stdout: (tree) => lines(FETCH, BRANCH, LANDED, clean(tree), HELD),
    },
    {
      id: "under --no-writer-check",
      extra: ["--no-writer-check"],
      stdout: (tree) => lines(FETCH, BRANCH, LANDED, SKIPPED, cleanUnproven(tree), HELD),
    },
  ];
  for (const row of midProbeMoves) {
    scenario(
      `REFUSE: a branch that moves DURING the final probes is caught by the last tip re-read: ${row.id}`,
      async (ws) => {
        const name = row.extra.length === 0 ? "movedmid" : "waiver";
        const { repo, tree } = await topicInTree(ws, name, "landed");
        const elsewhere = await rev(repo, "main");
        // `stash list` runs once per worktree judgement; the second is inside the
        // final one, after that pass's opening tip check.
        const env = afterGates(
          ws,
          name,
          2,
          `"${REAL_GIT}" -C "${repo}" update-ref refs/heads/topic ${elsewhere}`,
        );
        expect(
          await retire(
            ws,
            { repo, tree },
            ["--repo-root", repo, "--branch", "topic", ...row.extra, "--execute"],
            { env },
          ),
          row.id,
        ).toEqual({
          status: EXIT_REFUSED,
          stdout: row.stdout(`<ws>/${name}-tree`),
          stderr:
            "REFUSED: refs/heads/topic moved to <sha1> while the final checks ran (verified at <sha2>)",
          branch: "moved",
          tree: "present",
        });
      },
    );
  }
});
