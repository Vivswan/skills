// --pushed swaps the preservation proof: the branch tip must be held by <remote>/<name>,
// the remote being where `git push` sends the branch, fetched fresh, and that ref stays.
// Without it a pushed, unlanded branch can only be retired by hand, with the
// `git branch -D` the skill forbids.

import { describe, expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  afterGates,
  block,
  buildRepo,
  clean,
  commitOnBranch,
  count,
  EXIT_BROKEN,
  EXIT_OK,
  EXIT_REFUSED,
  fetchRefs,
  git,
  gitStatus,
  lines,
  NO_TREE,
  REAL_GIT,
  removed,
  retire,
  retireHarness,
  rev,
  step,
  tip,
  topicInTree,
} from "./harness";

const { scenario } = retireHarness();

const fetched = (name: string): string =>
  step("fetch", `${name} is at <sha1>, the remote-tracking ref was already current`);
const holds = (name: string, sha: string): string =>
  step("pushed", `${name} holds ${sha}, the remote ref stays`);
const unmoved = (name: string): string =>
  step("recheck", `${name} did not move, the gates still hold`);
const deleted = (sha: string): string =>
  step("delete", `deleted refs/heads/topic, it was at ${sha}`);
const retired = (name: string, sha: string): string =>
  block("ok", `topic retired at ${sha}, ${name} holds it`);
const unpushed = (label: string, subject: string, reference: string, ahead = 1) =>
  block(
    "refused",
    `${label} at ${subject} is not held by origin/topic at ${reference}`,
    [`${count(ahead, "commit")} ${ahead === 1 ? "is" : "are"} not pushed there`],
    ahead === 1 ? "push it first" : "push them first",
  );
const self = (remote: string): string =>
  block(
    "broken",
    `${remote} is this repository itself`,
    ["a branch proves nothing against its own refs"],
    "name another remote with --remote",
  );

describe("retire-branch.mts --pushed", () => {
  scenario(
    "ALLOW (--pushed): a tip its upstream holds retires; the remote ref and its tracking ref stay",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "pushed", "unlanded");
      await git(repo, "push", "-q", "-u", "origin", "topic");
      const origin = (await git(repo, "remote", "get-url", "origin")).trim();
      const remoteBefore = await tip(origin, "topic");
      const outcome = await retire(ws, { repo, tree }, [
        "--repo-root",
        repo,
        "--branch",
        "topic",
        "--pushed",
        "--execute",
      ]);
      expect({
        ...outcome,
        remoteStays: (await tip(origin, "topic")) === remoteBefore,
        trackingStays: (await rev(repo, "refs/remotes/origin/topic")) === remoteBefore,
        leftBehind: await fetchRefs(repo),
      }).toEqual({
        status: EXIT_OK,
        stdout: lines(
          fetched("origin/topic"),
          "branch    refs/heads/topic is at <sha1>",
          holds("origin/topic", "<sha1>"),
          clean("<ws>/pushed-tree"),
          unmoved("origin/topic"),
          removed("<ws>/pushed-tree"),
          deleted("<sha1>"),
          retired("origin/topic", "<sha1>"),
        ),
        stderr: "",
        branch: "absent",
        tree: "absent",
        remoteStays: true,
        trackingStays: true,
        leftBehind: "",
      });
    },
  );

  scenario("ALLOW (--pushed): a tip BEHIND its remote ref is held by it", async (ws) => {
    const { repo } = await buildRepo(ws, "behind");
    await commitOnBranch(repo, "topic", "t.txt", "topic\n");
    await commitOnBranch(repo, "topic", "u.txt", "more\n");
    await git(repo, "push", "-q", "-u", "origin", "topic");
    // The remote keeps both commits; the local branch steps back to the first.
    await git(repo, "update-ref", "refs/heads/topic", "refs/heads/topic~1");
    const behind =
      (await gitStatus(repo, "merge-base", "--is-ancestor", "topic", "origin/topic")) === 0 &&
      (await rev(repo, "topic")) !== (await rev(repo, "origin/topic"));
    expect({
      behind,
      ...(await retire(ws, { repo }, [
        "--repo-root",
        repo,
        "--branch",
        "topic",
        "--pushed",
        "--execute",
      ])),
    }).toEqual({
      behind: true,
      status: EXIT_OK,
      stdout: lines(
        fetched("origin/topic"),
        "branch    refs/heads/topic is at <sha2>",
        holds("origin/topic", "<sha2>"),
        NO_TREE,
        unmoved("origin/topic"),
        deleted("<sha2>"),
        retired("origin/topic", "<sha2>"),
      ),
      stderr: "",
      branch: "absent",
      tree: "none",
    });
  });

  scenario(
    "REFUSE (--pushed): a tip AHEAD of its remote ref has unpushed commits, counted",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "ahead", "unlanded");
      await git(repo, "push", "-q", "-u", "origin", "topic");
      for (const file of ["later.txt", "latest.txt"]) {
        writeFileSync(join(tree, file), "not pushed\n");
        await git(tree, "add", "-A");
        await git(tree, "commit", "-qm", `work in ${file}`);
      }
      expect(
        await retire(ws, { repo, tree }, [
          "--repo-root",
          repo,
          "--branch",
          "topic",
          "--pushed",
          "--execute",
        ]),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(fetched("origin/topic"), "branch    refs/heads/topic is at <sha2>"),
        stderr: unpushed("topic", "<sha2>", "<sha1>", 2),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE (--pushed): an amended tip with the remote's own tree is still unpushed: ancestry alone, no merge check",
    async (ws) => {
      const { repo } = await buildRepo(ws, "amended");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await git(repo, "push", "-q", "-u", "origin", "topic");
      const tree = join(repo, ".fixture-amend");
      await git(repo, "worktree", "add", "-q", tree, "topic");
      await git(tree, "commit", "-q", "--amend", "--no-edit", "--date=2001-01-01T00:00:00Z");
      await git(repo, "worktree", "remove", "--force", tree);
      const sameTree =
        (await rev(repo, "topic^{tree}")) === (await rev(repo, "origin/topic^{tree}"));
      expect({
        sameTree,
        ...(await retire(ws, { repo }, [
          "--repo-root",
          repo,
          "--branch",
          "topic",
          "--pushed",
          "--execute",
        ])),
      }).toEqual({
        sameTree: true,
        status: EXIT_REFUSED,
        stdout: lines(fetched("origin/topic"), "branch    refs/heads/topic is at <sha2>"),
        stderr: unpushed("topic", "<sha2>", "<sha1>"),
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario(
    "BROKEN (--pushed): an unknown branch is unanswered before any remote is asked, --remote or not",
    async (ws) => {
      const { repo } = await buildRepo(ws, "unknownpushed");
      const run = (...flags: string[]) =>
        retire(ws, { repo, branch: "main" }, [
          "--repo-root",
          repo,
          "--branch",
          "no-such-branch",
          "--pushed",
          ...flags,
        ]);
      const unasked = {
        status: EXIT_BROKEN,
        stdout: "",
        stderr:
          "broken: refs/heads/no-such-branch is not a branch of this repository\n  an unanswered question, not a passed gate\nnext: pass a branch git branch lists",
        branch: "unchanged",
        tree: "none",
      } as const;
      // An explicit --remote does not skip the local read: the network is never asked.
      expect({ byConfig: await run(), byFlag: await run("--remote", "origin") }).toEqual({
        byConfig: unasked,
        byFlag: unasked,
      });
    },
  );

  scenario(
    "REFUSE (--pushed): a fetch mapping onto refs/heads/* cannot overwrite the judged tip; an ahead branch stays and refuses",
    async (ws) => {
      const { repo } = await buildRepo(ws, "mirror");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await git(repo, "push", "-q", "-u", "origin", "topic");
      // A mirror's mapping: a fetch of origin's topic would also write refs/heads/topic.
      await git(repo, "config", "--unset-all", "remote.origin.fetch");
      await git(repo, "config", "remote.origin.fetch", "+refs/heads/*:refs/heads/*");
      await commitOnBranch(repo, "topic", "u.txt", "not pushed\n");
      expect(
        await retire(ws, { repo }, [
          "--repo-root",
          repo,
          "--branch",
          "topic",
          "--pushed",
          "--execute",
        ]),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(fetched("origin/topic"), "branch    refs/heads/topic is at <sha2>"),
        stderr: unpushed("topic", "<sha2>", "<sha1>"),
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario(
    "BROKEN (--pushed): no refs/heads/<name> on the remote by exact name is unmeasured before any fetch, whatever ends in that name",
    async (ws) => {
      const { repo } = await buildRepo(ws, "nowhere");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      // The tip sits on origin under a name that ENDS in refs/heads/topic: a fetch by name
      // and a tail-matched listing would both take it for the branch.
      await git(repo, "push", "-q", "origin", "topic:refs/heads/refs/heads/topic");
      const noTracking = await gitStatus(repo, "show-ref", "--exists", "refs/remotes/origin/topic");
      expect({
        noTracking,
        ...(await retire(ws, { repo }, [
          "--repo-root",
          repo,
          "--branch",
          "topic",
          "--pushed",
          "--execute",
        ])),
      }).toEqual({
        noTracking: 2,
        status: EXIT_BROKEN,
        stdout: "",
        stderr:
          "broken: origin advertises no refs/heads/topic\n  nothing there holds topic\nnext: push the branch first, or name the remote that holds it with --remote",
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario(
    "ALLOW (--pushed): a branch made from origin/main tracks main; the proof reads the branch's own name, never its upstream's",
    async (ws) => {
      const { repo } = await buildRepo(ws, "tracksmain");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      // What `git worktree add -b topic <path> origin/main` leaves behind, then a push without -u.
      await git(repo, "branch", "--set-upstream-to=origin/main", "topic");
      await git(repo, "push", "-q", "origin", "topic");
      expect({
        upstream: (await git(repo, "config", "--get", "branch.topic.merge")).trim(),
        ...(await retire(ws, { repo }, [
          "--repo-root",
          repo,
          "--branch",
          "topic",
          "--pushed",
          "--execute",
        ])),
      }).toEqual({
        upstream: "refs/heads/main",
        status: EXIT_OK,
        stdout: lines(
          fetched("origin/topic"),
          "branch    refs/heads/topic is at <sha1>",
          holds("origin/topic", "<sha1>"),
          NO_TREE,
          unmoved("origin/topic"),
          deleted("<sha1>"),
          retired("origin/topic", "<sha1>"),
        ),
        stderr: "",
        branch: "absent",
        tree: "none",
      });
    },
  );

  scenario(
    "ALLOW (--pushed): remote.pushDefault names the remote git push uses, and --remote overrides it",
    async (ws) => {
      const { repo } = await buildRepo(ws, "triangular");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      const fork = join(ws, "triangular-fork.git");
      await git(ws, "init", "-q", "--bare", "-b", "main", fork);
      await git(repo, "remote", "add", "fork", fork);
      await git(repo, "config", "remote.pushDefault", "fork");
      await git(repo, "push", "-q", "fork", "topic");
      const byConfig = await retire(ws, { repo }, [
        "--repo-root",
        repo,
        "--branch",
        "topic",
        "--pushed",
      ]);
      const byFlag = await retire(ws, { repo }, [
        "--repo-root",
        repo,
        "--branch",
        "topic",
        "--pushed",
        "--remote",
        "origin",
      ]);
      expect({ byConfig, byFlag }).toEqual({
        byConfig: {
          status: EXIT_OK,
          stdout: lines(
            fetched("fork/topic"),
            "branch    refs/heads/topic is at <sha1>",
            holds("fork/topic", "<sha1>"),
            NO_TREE,
            "delete    would delete refs/heads/topic at <sha1>",
            "ok: every gate passed for topic, nothing was destroyed\nnext: add --execute to delete refs/heads/topic",
          ),
          stderr: "",
          branch: "unchanged",
          tree: "none",
        },
        byFlag: {
          status: EXIT_BROKEN,
          stdout: "",
          stderr:
            "broken: origin advertises no refs/heads/topic\n  nothing there holds topic\nnext: push the branch first, or name the remote that holds it with --remote",
          branch: "unchanged",
          tree: "none",
        },
      });
    },
  );

  scenario(
    "BROKEN (--pushed): a push remote that is this repository proves nothing, in every spelling git resolves",
    async (ws) => {
      const { repo } = await buildRepo(ws, "selfremote");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await git(repo, "branch", "--set-upstream-to=main", "topic");
      await git(repo, "remote", "add", "self", repo);
      await git(repo, "config", `url.${repo}.insteadOf`, "local:");
      const linked = join(ws, "selfremote-linked");
      await git(repo, "worktree", "add", "-q", "-b", "other", linked, "main");
      mkdirSync(join(repo, "nested"));
      await git(repo, "push", "-q", "origin", "topic");
      const run = (root: string, ...flags: string[]) =>
        retire(ws, { repo }, ["--repo-root", root, "--branch", "topic", "--pushed", ...flags]);
      const unmeasured = { stdout: "", branch: "unchanged", tree: "none" } as const;
      const broken = (remote: string) => ({
        ...unmeasured,
        status: EXIT_BROKEN,
        stderr: self(remote),
      });
      expect({
        tracks: (await git(repo, "config", "--get", "branch.topic.remote")).trim(),
        localUpstream: await run(repo),
        dotSlash: await run(repo, "--remote", "./"),
        byUrl: await run(repo, "--remote", "self"),
        fileUrl: await run(repo, "--remote", `file://localhost${repo}`),
        insteadOf: await run(repo, "--remote", "local:"),
        gitfile: await run(linked, "--remote", ".git"),
        nested: await run(join(repo, "nested"), "--remote", "../selfremote"),
        named: await run(repo, "--remote", "origin", "--execute"),
      }).toEqual({
        tracks: ".",
        localUpstream: broken("."),
        dotSlash: broken("./"),
        byUrl: broken("self"),
        fileUrl: broken(`file://localhost<ws>/selfremote`),
        insteadOf: broken("local:"),
        gitfile: broken(".git"),
        nested: broken("../selfremote"),
        named: {
          status: EXIT_OK,
          stdout: lines(
            fetched("origin/topic"),
            "branch    refs/heads/topic is at <sha1>",
            holds("origin/topic", "<sha1>"),
            NO_TREE,
            unmoved("origin/topic"),
            deleted("<sha1>"),
            retired("origin/topic", "<sha1>"),
          ),
          stderr: "",
          branch: "absent",
          tree: "none",
        },
      });
    },
  );

  scenario(
    "ALLOW (--pushed): the push remote is git's own answer: a sole remote wins over the name origin",
    async (ws) => {
      const { repo } = await buildRepo(ws, "sole");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await git(repo, "remote", "rename", "origin", "fork");
      await git(repo, "push", "-q", "fork", "topic");
      expect(
        await retire(ws, { repo }, [
          "--repo-root",
          repo,
          "--branch",
          "topic",
          "--pushed",
          "--execute",
        ]),
      ).toEqual({
        status: EXIT_OK,
        stdout: lines(
          fetched("fork/topic"),
          "branch    refs/heads/topic is at <sha1>",
          holds("fork/topic", "<sha1>"),
          NO_TREE,
          unmoved("fork/topic"),
          deleted("<sha1>"),
          retired("fork/topic", "<sha1>"),
        ),
        stderr: "",
        branch: "absent",
        tree: "none",
      });
    },
  );

  scenario(
    "REFUSE (--pushed): a remote ref force-pushed while the gates ran is refused BEFORE the worktree is removed",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "rewound", "unlanded");
      await git(repo, "push", "-q", "-u", "origin", "topic");
      const base = await rev(repo, "main");
      const other = join(ws, "rewound-other");
      await git(ws, "clone", "-q", (await git(repo, "remote", "get-url", "origin")).trim(), other);
      // The rewind lands during the first worktree judgement, at its stash read, before
      // the re-fetch that guards the destructive phase.
      const env = afterGates(
        ws,
        "rewound",
        1,
        `"${REAL_GIT}" -C "${other}" push -q --force origin ${base}:refs/heads/topic`,
      );
      const trackingBefore = await rev(repo, "refs/remotes/origin/topic");
      const outcome = await retire(
        ws,
        { repo, tree },
        ["--repo-root", repo, "--branch", "topic", "--pushed", "--execute"],
        { env },
      );
      // Neither fetch refreshed the remote-tracking ref: the rewind it would have shown stays unseen.
      expect({
        ...outcome,
        trackingStays: (await rev(repo, "refs/remotes/origin/topic")) === trackingBefore,
      }).toEqual({
        trackingStays: true,
        status: EXIT_REFUSED,
        stdout: lines(
          fetched("origin/topic"),
          "branch    refs/heads/topic is at <sha1>",
          holds("origin/topic", "<sha1>"),
          clean("<ws>/rewound-tree"),
          "recheck   origin/topic moved from <sha1> to <sha2> while the gates ran",
        ),
        stderr: unpushed("topic", "<sha1>", "<sha2>"),
        branch: "unchanged",
        tree: "present",
      });
    },
  );
});
