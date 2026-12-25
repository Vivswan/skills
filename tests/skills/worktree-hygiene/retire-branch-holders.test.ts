import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, sep } from "node:path";
import { parse } from "@babel/parser";
import { type Node, traverseFast } from "@babel/types";
import {
  ALLOW_NO_TREE,
  afterGates,
  allowWithTree,
  BRANCH,
  block,
  buildRepo,
  clean,
  commitOnBranch,
  commitOnMain,
  DELETED,
  EXIT_BROKEN,
  EXIT_OK,
  EXIT_REFUSED,
  EXIT_USAGE,
  FETCH,
  fetchRefs,
  git,
  gitShim,
  gitStatus,
  HELD,
  help,
  holdsWork,
  LANDED,
  landedByMerge,
  landTopic,
  lines,
  MODULES,
  NO_TREE,
  type Outcome,
  onNth,
  PRUNE_LINES,
  PRUNE_NEXT_LINE,
  REAL_GIT,
  RETIRED,
  retire,
  retireHarness,
  rev,
  SCRIPT,
  spawnText,
  topicInTree,
  USAGE_FORMS,
} from "./harness";

const { scenario, rootless } = retireHarness();

describe("retire-branch.mts private refs under --branch", () => {
  scenario(
    "REFUSE: the branch being retired anchors nothing for a private ref holding its own commit",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "brholder", "unlanded");
      // topic adds t.txt then removes it: landed by three-way merge, its commits off the mainline.
      await git(tree, "update-ref", "refs/worktree/hold", "HEAD");
      await git(tree, "rm", "-q", "t.txt");
      await git(tree, "commit", "-qm", "undo");
      expect(
        await retire(ws, { repo, tree }, ["--repo-root", repo, "--branch", "topic", "--execute"]),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH, landedByMerge()),
        stderr: holdsWork("<ws>/brholder-tree", [
          "refs/worktree/hold holds <sha3>, which no branch, tag, or remote-tracking ref reaches\n  the retiring branch aside\n  the ref dies with the tree",
        ]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE: a private ref losing its anchor during the final checks is caught under --branch too",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "brholdermove", "landed");
      await git(tree, "checkout", "-q", "--detach");
      writeFileSync(join(tree, "d.txt"), "detached work\n");
      await git(tree, "add", "-A");
      await git(tree, "commit", "-qm", "detached work");
      const unique = await rev(tree, "HEAD");
      await git(tree, "update-ref", "refs/worktree/hold", unique);
      await git(repo, "tag", "keep", unique);
      await git(tree, "checkout", "-q", "topic");
      const elsewhere = await rev(repo, "main");
      // The third read of the branch tip is the final judgement's; the anchor moves there.
      const move = `"${REAL_GIT}" -C "${repo}" tag -f keep ${elsewhere} >/dev/null 2>&1`;
      const env = gitShim(
        ws,
        "brholdermove",
        `  *"rev-parse --verify --quiet --end-of-options refs/heads/topic^{commit}"*)\n${onNth(join(ws, "brholdermove-read"), 3, move)}\n;;`,
      );
      expect(
        await retire(ws, { repo, tree }, ["--repo-root", repo, "--branch", "topic", "--execute"], {
          env,
        }),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH, LANDED, clean("<ws>/brholdermove-tree"), HELD),
        stderr: holdsWork(
          "<ws>/brholdermove-tree",
          [
            "refs/worktree/hold holds <sha3>, which no branch, tag, or remote-tracking ref reaches\n  the retiring branch aside\n  the ref dies with the tree",
          ],
          " while the final checks ran",
        ),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  rootless(
    "BROKEN: a holder whose administrative HEAD cannot be read is no absent holder",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "brlosthead", "landed");
      await git(repo, "worktree", "lock", "--reason", "mine", tree);
      writeFileSync(join(tree, "draft.txt"), "unsaved\n");
      const head = join(repo, ".git", "worktrees", "brlosthead-tree", "HEAD");
      chmodSync(head, 0o000);
      try {
        expect(
          await retire(ws, { repo, tree }, ["--repo-root", repo, "--branch", "topic", "--execute"]),
        ).toEqual({
          status: EXIT_BROKEN,
          stdout: "",
          stderr:
            "broken: the registration at <ws>/brlosthead-tree has an unreadable HEAD, so which branch it holds is unknown\nnext: fix what is named, then rerun",
          branch: "unchanged",
          tree: "present",
        });
      } finally {
        chmodSync(head, 0o644);
      }
    },
  );

  rootless(
    "BROKEN: an unreadable refs/tags is no missing anchor when the retiring branch also reaches the private commit",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "brsealedtags", "unlanded");
      await git(tree, "update-ref", "refs/worktree/hold", "HEAD");
      await git(repo, "tag", "keep", "topic");
      await git(tree, "rm", "-q", "t.txt");
      await git(tree, "commit", "-qm", "undo");
      // Control: with refs/tags readable the tag anchors the held commit and every gate passes.
      const anchored = await retire(ws, { repo, tree }, ["--repo-root", repo, "--branch", "topic"]);
      const tags = join(repo, ".git", "refs", "tags");
      chmodSync(tags, 0o000);
      try {
        const sealed = await retire(ws, { repo, tree }, [
          "--repo-root",
          repo,
          "--branch",
          "topic",
          "--execute",
        ]);
        expect({ anchored: anchored.status, ...sealed }).toEqual({
          anchored: EXIT_OK,
          status: EXIT_BROKEN,
          stdout: lines(FETCH, BRANCH, landedByMerge()),
          stderr:
            "broken: <ws>/brsealedtags/.git/refs/tags cannot be read, EACCES\n  the private refs of <ws>/brsealedtags-tree are unknown\nnext: fix what is named, then rerun",
          branch: "unchanged",
          tree: "present",
        });
      } finally {
        chmodSync(tags, 0o755);
      }
    },
  );
});

describe("retire-branch.mts branch holders", () => {
  // A tree in the middle of an operation on the branch holds it, wherever its HEAD
  // points: git refuses `branch -D` for it, reading the rebase's head-name, its
  // update-refs, or BISECT_START.
  const operations: Array<{
    id: string;
    name: string;
    marker: string;
    detached: boolean;
    begin: (tree: string) => Promise<void>;
  }> = [
    {
      id: "rebasing",
      name: "a detached worktree rebasing the branch holds it",
      marker: "rebase-merge",
      detached: true,
      begin: async (tree) => {
        if ((await gitStatus(tree, "rebase", "side")) === 0)
          throw new Error("fixture: the rebase was meant to stop on a conflict");
      },
    },
    {
      id: "bisecting",
      name: "a detached worktree bisecting the branch holds it",
      marker: "BISECT_LOG",
      detached: true,
      begin: async (tree) => {
        await git(tree, "bisect", "start", "HEAD", "HEAD~2");
      },
    },
    {
      id: "parked",
      name: "a worktree bisecting the branch holds it after HEAD moved to another branch",
      marker: "BISECT_LOG",
      detached: false,
      begin: async (tree) => {
        await git(tree, "bisect", "start", "HEAD", "HEAD~2");
        await git(tree, "checkout", "-q", "-b", "park");
      },
    },
  ];
  for (const row of operations) {
    scenario(`REFUSE: ${row.name}`, async (ws) => {
      const name = `br${row.id}`;
      const { repo } = await buildRepo(ws, name);
      await git(repo, "branch", "side", "main");
      await commitOnBranch(repo, "side", "t.txt", "conflict\n");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await commitOnBranch(repo, "topic", "t2.txt", "more\n");
      await landTopic(repo);
      const tree = join(ws, `${name}-tree`);
      await git(repo, "worktree", "add", "-q", tree, "topic");
      await row.begin(tree);
      // Controls: HEAD is where the row says, and git's own guard refuses to delete the branch.
      const detached = (await git(tree, "rev-parse", "--abbrev-ref", "HEAD")).trim() === "HEAD";
      const guard = await gitStatus(repo, "branch", "-D", "topic");
      const args = ["--repo-root", repo, "--branch", "topic", "--execute"];
      expect({ detached, guard, ...(await retire(ws, { repo, tree }, args)) }).toEqual({
        detached: row.detached,
        guard: 1,
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH, LANDED),
        stderr: block(
          "refused",
          `<ws>/${name}-tree holds refs/heads/topic through an operation in progress`,
          [
            `the operation: ${row.marker}`,
            `its HEAD is ${row.detached ? "detached" : "refs/heads/park"}`,
          ],
          "finish or abort the operation, then rerun",
        ),
        branch: "unchanged",
        tree: "present",
      });
    });
  }

  scenario(
    "ALLOW: a BISECT_START left without BISECT_LOG holds nothing, as git reads it; the branch goes and the detached tree stays",
    async (ws) => {
      const { repo } = await buildRepo(ws, "brstalebisect");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await commitOnBranch(repo, "topic", "t2.txt", "more\n");
      await landTopic(repo);
      const tree = join(ws, "brstalebisect-tree");
      await git(repo, "worktree", "add", "-q", tree, "topic");
      // The bisect detaches HEAD; a commit there is reachable from HEAD alone.
      await git(tree, "bisect", "start", "HEAD", "HEAD~2");
      writeFileSync(join(tree, "draft.txt"), "kept\n");
      await git(tree, "add", "draft.txt");
      await git(tree, "commit", "-qm", "draft");
      const admin = join(repo, ".git", "worktrees", "brstalebisect-tree");
      renameSync(join(admin, "BISECT_LOG"), join(admin, "BISECT_LOG.aside"));
      // Controls: BISECT_START still names topic, and git's own guard no longer counts the tree.
      const start = readFileSync(join(admin, "BISECT_START"), "utf-8").trim();
      const tip = (await git(repo, "rev-parse", "topic")).trim();
      const guard = await gitStatus(repo, "branch", "-D", "topic");
      await git(repo, "branch", "topic", tip);
      const args = ["--repo-root", repo, "--branch", "topic", "--execute"];
      expect({ start, guard, ...(await retire(ws, { repo, tree }, args)) }).toEqual({
        start: "topic",
        guard: 0,
        status: EXIT_OK,
        stdout: ALLOW_NO_TREE,
        stderr: "",
        branch: "absent",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE: a holder whose directory is gone is refused with the prune guidance, not measured",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "brgone", "landed");
      renameSync(tree, `${tree}-moved`);
      const args = ["--repo-root", repo, "--branch", "topic", "--execute"];
      expect(await retire(ws, { repo, tree }, args)).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH, LANDED),
        stderr: block(
          "refused",
          "the worktree <ws>/brgone-tree cannot be measured",
          ["<ws>/brgone-tree no longer exists, its recorded HEAD is <sha2>", ...PRUNE_LINES],
          PRUNE_NEXT_LINE,
        ),
        branch: "unchanged",
        tree: "absent",
      });
    },
  );

  scenario(
    "REFUSE: a detached worktree whose rebase --update-refs will move the branch holds it",
    async (ws) => {
      const { repo } = await buildRepo(ws, "brupdaterefs");
      // topic: one empty commit, landed by three-way merge; stack: one commit on top of it.
      const empty = (
        await git(repo, "commit-tree", "main^{tree}", "-p", "main", "-m", "empty")
      ).trim();
      await git(repo, "update-ref", "refs/heads/topic", empty);
      await git(repo, "branch", "stack", "topic");
      const tree = join(ws, "brupdaterefs-tree");
      await git(repo, "worktree", "add", "-q", tree, "stack");
      writeFileSync(join(tree, "s.txt"), "stacked\n");
      await git(tree, "add", "-A");
      await git(tree, "commit", "-qm", "stacked");
      await commitOnMain(repo, "m.txt", "main moves\n");
      await git(repo, "push", "-q", "origin", "main");
      const rebase = await spawnText(
        ["git", "rebase", "-i", "--update-refs", "--exec", "false", "main"],
        {
          cwd: tree,
          env: { GIT_SEQUENCE_EDITOR: "true" },
          timeoutMs: 30_000,
        },
      );
      if (rebase.status === 0) throw new Error("fixture: the rebase was meant to stop at the exec");
      // Controls: the rebase records topic among the refs it will move, and git's own guard refuses to delete it.
      const updates = readFileSync(
        join(repo, ".git", "worktrees", "brupdaterefs-tree", "rebase-merge", "update-refs"),
        "utf-8",
      );
      const guard = await gitStatus(repo, "branch", "-D", "topic");
      const args = ["--repo-root", repo, "--branch", "topic", "--execute"];
      expect({
        names: updates.includes("refs/heads/topic\n"),
        guard,
        ...(await retire(ws, { repo, tree }, args)),
      }).toEqual({
        names: true,
        guard: 1,
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH, landedByMerge()),
        stderr:
          "refused: <ws>/brupdaterefs-tree holds refs/heads/topic through an operation in progress\n  the operation: rebase-merge\n  its HEAD is detached\nnext: finish or abort the operation, then rerun",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  rootless(
    "BROKEN: a holder whose parent directory cannot be read is not a holder that is gone",
    async (ws) => {
      const { repo } = await buildRepo(ws, "brparent");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await landTopic(repo);
      const parent = join(ws, "brparent-parent");
      mkdirSync(parent);
      const tree = join(parent, "tree");
      await git(repo, "worktree", "add", "-q", tree, "topic");
      chmodSync(parent, 0o000);
      let outcome: Outcome;
      try {
        outcome = await retire(ws, { repo }, [
          "--repo-root",
          repo,
          "--branch",
          "topic",
          "--execute",
        ]);
      } finally {
        chmodSync(parent, 0o755);
      }
      expect({ ...outcome, kept: existsSync(join(tree, "t.txt")) }).toEqual({
        status: EXIT_BROKEN,
        stdout: lines(FETCH, BRANCH, LANDED),
        stderr:
          "broken: <ws>/brparent-parent/tree cannot be resolved, EACCES\n  whether it still exists is unknown\nnext: fix what is named, then rerun",
        branch: "unchanged",
        tree: "none",
        kept: true,
      });
    },
  );

  scenario(
    "REFUSE: a bisected branch whose name ends in a non-breaking space is matched by its exact spelling",
    async (ws) => {
      const name = "topic\u00a0";
      const { repo } = await buildRepo(ws, "brnbsp");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await commitOnBranch(repo, "topic", "t2.txt", "more\n");
      await landTopic(repo);
      await git(repo, "branch", "-m", "topic", name);
      const tree = join(ws, "brnbsp-tree");
      await git(repo, "worktree", "add", "-q", tree, name);
      await git(tree, "bisect", "start", "HEAD", "HEAD~2");
      // Controls: git records the exact name, and its own guard refuses the deletion.
      const recorded = readFileSync(
        join(repo, ".git", "worktrees", "brnbsp-tree", "BISECT_START"),
        "utf-8",
      );
      const guard = await gitStatus(repo, "branch", "-D", name);
      const args = ["--repo-root", repo, "--branch", name, "--execute"];
      expect({
        recorded,
        guard,
        ...(await retire(ws, { repo, tree, branch: name }, args)),
      }).toEqual({
        recorded: `${name}\n`,
        guard: 1,
        status: EXIT_REFUSED,
        stdout: lines(
          FETCH,
          `branch    refs/heads/${name} is at <sha2>`,
          `landed    by ancestry, ${name} is contained in <sha1>`,
        ),
        stderr: block(
          "refused",
          "<ws>/brnbsp-tree holds refs/heads/topic\u00a0 through an operation in progress",
          ["the operation: BISECT_LOG", "its HEAD is detached"],
          "finish or abort the operation, then rerun",
        ),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "ALLOW: a --repo-root spelled through the target still finishes after the removal",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "brthrough", "landed");
      // Spelled, not joined: join() would collapse the `..` before the script saw it.
      const through = `${tree}${sep}..${sep}brthrough`;
      const args = ["--repo-root", through, "--branch", "topic", "--execute"];
      const outcome = await retire(ws, { repo, tree }, args);
      expect({ ...outcome, leftover: await fetchRefs(repo) }).toEqual({
        status: EXIT_OK,
        stdout: allowWithTree("<ws>/brthrough-tree"),
        stderr: "",
        branch: "absent",
        tree: "absent",
        leftover: "",
      });
    },
  );

  // A branch literally named refs/heads/topic answers for topic under rev-parse's
  // fallback; the branch is read by its exact name.
  const literalRows = [
    {
      id: "beside",
      name: "a branch literally named refs/heads/topic beside topic neither stands in for it nor survives as it",
      withTopic: true,
    },
    {
      id: "alone",
      name: "a branch literally named refs/heads/topic alone is not topic",
      withTopic: false,
    },
  ];
  for (const row of literalRows) {
    scenario(`${row.withTopic ? "ALLOW" : "BROKEN"}: ${row.name}`, async (ws) => {
      const name = `brexact${row.id}`;
      const { repo } = await buildRepo(ws, name);
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await landTopic(repo);
      // The literal branch sits at main's first commit, a different commit from topic's tip.
      await git(repo, "branch", "refs/heads/topic", "main~1");
      const literalAt = (
        await git(repo, "rev-parse", "--verify", "refs/heads/refs/heads/topic")
      ).trim();
      const tree = join(ws, `${name}-tree`);
      if (row.withTopic) await git(repo, "worktree", "add", "-q", tree, "topic");
      else await git(repo, "branch", "-D", "topic");
      const args = ["--repo-root", repo, "--branch", "topic", "--execute"];
      const outcome = await retire(ws, { repo, tree: row.withTopic ? tree : undefined }, args);
      const literalNow = (
        await git(repo, "rev-parse", "--verify", "refs/heads/refs/heads/topic")
      ).trim();
      expect({ ...outcome, literalKept: literalNow === literalAt }).toEqual(
        row.withTopic
          ? {
              status: EXIT_OK,
              stdout: allowWithTree(`<ws>/${name}-tree`),
              stderr: "",
              branch: "absent",
              tree: "absent",
              literalKept: true,
            }
          : {
              status: EXIT_BROKEN,
              stdout: FETCH,
              stderr:
                "broken: refs/heads/topic does not resolve to a commit\n  an unanswered question, not a passed gate\nnext: fix what is named, then rerun",
              branch: "absent",
              tree: "none",
              literalKept: true,
            },
      );
    });
  }

  scenario(
    "ALLOW: --original-tip takes a revision expression that begins with refs/, read by git's revision grammar",
    async (ws) => {
      const { repo } = await buildRepo(ws, "brorigexpr");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await landTopic(repo);
      // main~1 is main before the landing merge, which the mainline contains.
      const args = [
        "--repo-root",
        repo,
        "--branch",
        "topic",
        "--original-tip",
        "refs/heads/main~1",
        "--execute",
      ];
      expect(await retire(ws, { repo }, args)).toEqual({
        status: EXIT_OK,
        stdout: lines(
          FETCH,
          BRANCH,
          LANDED,
          "landed    by ancestry, the pre-rebase tip is contained in <sha1>",
          NO_TREE,
          HELD,
          DELETED,
          RETIRED,
        ),
        stderr: "",
        branch: "absent",
        tree: "none",
      });
    },
  );

  scenario(
    "REFUSE: a bisect of a branch literally named refs/heads/feature holds feature too, as git's guard reads BISECT_START",
    async (ws) => {
      const { repo } = await buildRepo(ws, "brboth");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await commitOnBranch(repo, "topic", "t2.txt", "more\n");
      await landTopic(repo);
      await git(repo, "branch", "feature", "topic");
      await git(repo, "branch", "refs/heads/feature", "topic");
      const tree = join(ws, "brboth-tree");
      await git(repo, "worktree", "add", "-q", tree, "refs/heads/feature");
      await git(tree, "bisect", "start", "HEAD", "HEAD~2");
      // Controls: the bisect is of the literal branch, and git's guard refuses to delete `feature`.
      const recorded = readFileSync(
        join(repo, ".git", "worktrees", "brboth-tree", "BISECT_START"),
        "utf-8",
      );
      const guard = await gitStatus(repo, "branch", "-D", "feature");
      const args = ["--repo-root", repo, "--branch", "feature", "--execute"];
      expect({
        recorded,
        guard,
        ...(await retire(ws, { repo, tree, branch: "feature" }, args)),
      }).toEqual({
        recorded: "refs/heads/feature\n",
        guard: 1,
        status: EXIT_REFUSED,
        stdout: lines(
          FETCH,
          "branch    refs/heads/feature is at <sha2>",
          "landed    by ancestry, feature is contained in <sha1>",
        ),
        stderr:
          "refused: <ws>/brboth-tree holds refs/heads/feature through an operation in progress\n  the operation: BISECT_LOG\n  its HEAD is detached\nnext: finish or abort the operation, then rerun",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE: a bisected branch literally named refs/heads/feature is read from BISECT_START as the short name it is",
    async (ws) => {
      const name = "refs/heads/feature";
      const { repo } = await buildRepo(ws, "brliteral");
      await commitOnBranch(repo, "topic", "t.txt", "topic\n");
      await commitOnBranch(repo, "topic", "t2.txt", "more\n");
      await landTopic(repo);
      await git(repo, "branch", name, "topic");
      const tree = join(ws, "brliteral-tree");
      await git(repo, "worktree", "add", "-q", tree, name);
      await git(tree, "bisect", "start", "HEAD", "HEAD~2");
      const recorded = readFileSync(
        join(repo, ".git", "worktrees", "brliteral-tree", "BISECT_START"),
        "utf-8",
      );
      const args = ["--repo-root", repo, "--branch", name, "--execute"];
      expect({ recorded, ...(await retire(ws, { repo, tree, branch: name }, args)) }).toEqual({
        recorded: `${name}\n`,
        status: EXIT_REFUSED,
        stdout: lines(
          FETCH,
          `branch    refs/heads/${name} is at <sha2>`,
          `landed    by ancestry, ${name} is contained in <sha1>`,
        ),
        stderr:
          "refused: <ws>/brliteral-tree holds refs/heads/refs/heads/feature through an operation in progress\n  the operation: BISECT_LOG\n  its HEAD is detached\nnext: finish or abort the operation, then rerun",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE: a holder that detaches and commits during the final checks is caught by the closing holder re-read",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "brdetachlate", "landed");
      // Built here and only HEAD moves inside the shim (the script strips GIT_* from its
      // children, so a commit made there would need the host's identity).
      const late = (
        await git(repo, "commit-tree", "topic^{tree}", "-p", "topic", "-m", "late draft")
      ).trim();
      // The second `stash list` is the final judgement's; the tree detaches there.
      const env = afterGates(
        ws,
        "brdetachlate",
        2,
        `"${REAL_GIT}" -C "${tree}" update-ref --no-deref HEAD ${late}`,
      );
      const args = ["--repo-root", repo, "--branch", "topic", "--execute"];
      const outcome = await retire(ws, { repo, tree }, args, { env });
      expect({ ...outcome, detachedAt: await rev(tree, "HEAD") }).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH, LANDED, clean("<ws>/brdetachlate-tree"), HELD),
        stderr:
          "refused: <ws>/brdetachlate-tree no longer holds refs/heads/topic on its own\n  held now by:\n    nobody\nnext: rerun",
        branch: "unchanged",
        tree: "present",
        detachedAt: late,
      });
    },
  );

  scenario(
    "REFUSE: a locked holder whose directory is gone names the lock before the prune guidance",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "brlockedgone", "landed");
      await git(repo, "worktree", "lock", "--reason", "on removable media", tree);
      rmSync(tree, { recursive: true });
      const args = ["--repo-root", repo, "--branch", "topic", "--execute"];
      expect(await retire(ws, { repo, tree }, args)).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, BRANCH, LANDED),
        stderr: block(
          "refused",
          "the worktree <ws>/brlockedgone-tree cannot be measured",
          [
            "<ws>/brlockedgone-tree no longer exists, its recorded HEAD is <sha2>",
            "it is locked, on removable media, which a prune skips, so unlock it",
            ...PRUNE_LINES,
          ],
          PRUNE_NEXT_LINE,
        ),
        branch: "unchanged",
        tree: "absent",
      });
    },
  );
});

describe("retire-branch.mts usage", () => {
  scenario(
    "USAGE: --help answers from any position, first on the line before anything after it is parsed",
    async (ws) => {
      const { repo } = await buildRepo(ws, "helpfirst");
      // First on the line it answers before the parse, later it is one option among the others.
      for (const args of [
        ["--help", "--branch"],
        ["--branch", "topic", "--help"],
      ]) {
        const run = await spawnText([process.execPath, SCRIPT, ...args], {
          cwd: repo,
          timeoutMs: 60_000,
        });
        expect({ status: run.status, stdout: run.stdout.trimEnd(), stderr: run.stderr }).toEqual({
          status: EXIT_OK,
          stdout: await help(),
          stderr: "",
        });
      }
    },
  );

  const lossy = (flag: string): Usage => ({
    fact: `${flag} holds U+FFFD`,
    detail: [
      "U+FFFD also stands for bytes the runtime could not decode, so the spelling is ambiguous",
    ],
    next: "give a spelling without it, a directory through a symbolic link with a plain name",
  });
  interface Usage {
    fact: string;
    detail?: string[];
    next?: string;
  }
  const usageCases: Array<{ id: string; args: string[]; reason: Usage }> = [
    {
      id: "a flag without a value",
      args: ["--branch"],
      reason: { fact: "--branch needs a value" },
    },
    {
      id: "a value that is really the next flag",
      args: ["--branch", "--execute"],
      reason: {
        fact: "--branch needs a value, the word after it is an option",
        next: "pass a value that starts with a dash as --branch=<value>",
      },
    },
    {
      id: "no branch at all",
      args: ["--execute"],
      reason: { fact: "--branch or --worktree is required" },
    },
    {
      id: "an empty value",
      args: ["--worktree", ""],
      reason: { fact: "--worktree needs a value" },
    },
    {
      id: "an empty value shadowed by a later one",
      args: ["--worktree", "", "--worktree", "tree"],
      reason: { fact: "--worktree needs a value" },
    },
    {
      id: "both forms at once",
      args: ["--branch", "topic", "--worktree", "tree"],
      reason: {
        fact: "--branch and --worktree are two forms of one command",
        next: "pass one of them",
      },
    },
    {
      id: "a branch-only flag under --worktree",
      args: ["--worktree", "tree", "--original-tip", "abc"],
      reason: { fact: "--original-tip applies to the --branch form only" },
    },
    {
      id: "--pushed under --worktree",
      args: ["--worktree", "tree", "--pushed"],
      reason: { fact: "--pushed applies to the --branch form only" },
    },
    {
      id: "--pushed with a pre-rebase tip",
      args: ["--branch", "topic", "--pushed", "--original-tip", "abc"],
      reason: {
        fact: "--original-tip and --pushed do not combine",
        detail: ["a pre-rebase tip is proven against the mainline, which --pushed never consults"],
      },
    },
    {
      id: "--pushed with a mainline",
      args: ["--branch", "topic", "--pushed", "--mainline", "develop"],
      reason: {
        fact: "--mainline and --pushed do not combine",
        detail: ["--pushed judges the branch against its remote ref, never the mainline"],
      },
    },
    {
      id: "an unknown option",
      args: ["--branch", "topic", "--nope"],
      reason: { fact: "unknown option: --nope" },
    },
    {
      id: "a positional argument",
      args: ["--worktree", "tree", "extra words"],
      reason: { fact: "unexpected argument: extra words" },
    },
    {
      id: "an unknown option holding a quote",
      args: ["--worktree", "tree", "--don't"],
      reason: { fact: "unknown option: --don't" },
    },
    {
      id: "an unknown option holding a newline",
      args: ["--worktree", "tree", "--don't\nme"],
      reason: { fact: "unknown option: --don't\nme" },
    },
    {
      id: "a positional holding a quote",
      args: ["--worktree", "tree", "don't"],
      reason: { fact: "unexpected argument: don't" },
    },
    {
      id: "branch and mainline naming the same ref",
      args: ["--branch", "main", "--mainline", "main", "--execute"],
      reason: {
        fact: "--branch and --mainline are both main",
        detail: ["that would judge the mainline against itself, then delete it"],
      },
    },
    // The runtime replaces a byte it cannot decode with U+FFFD, so the character names
    // two things at once: the spelled name, and a lossy reading of a sibling.
    {
      id: "a worktree path holding U+FFFD",
      args: ["--worktree", "tree\uFFFD"],
      reason: lossy("--worktree"),
    },
    {
      id: "a branch name holding U+FFFD",
      args: ["--branch", "topic\uFFFD"],
      reason: lossy("--branch"),
    },
    {
      id: "a repo root holding U+FFFD",
      args: ["--repo-root", "/repo\uFFFD", "--branch", "topic"],
      reason: lossy("--repo-root"),
    },
    {
      id: "a mainline holding U+FFFD",
      args: ["--branch", "topic", "--mainline", "main\uFFFD"],
      reason: lossy("--mainline"),
    },
    {
      id: "a remote holding U+FFFD",
      args: ["--branch", "topic", "--remote", "origin\uFFFD"],
      reason: lossy("--remote"),
    },
    {
      id: "an original tip holding U+FFFD",
      args: ["--branch", "topic", "--original-tip", "abc\uFFFD"],
      reason: lossy("--original-tip"),
    },
  ];

  scenario(
    "USAGE: every mistake exits 2 on a usage block, the fact, the three forms, and the next step, before the repository is read",
    async (ws) => {
      // One repository for every row, and a root that is no repository: a run that read its root
      // before its arguments would end broken there, so the usage block proves the order.
      const { repo } = await buildRepo(ws, "usage");
      const nowhere = join(ws, "nowhere");
      mkdirSync(nowhere);
      const outcomes = await Promise.all(
        usageCases.map(async (row) => ({
          id: row.id,
          ...(await retire(ws, { repo, branch: "main" }, ["--repo-root", nowhere, ...row.args])),
        })),
      );
      expect(outcomes).toEqual(
        usageCases.map((row) => ({
          id: row.id,
          status: EXIT_USAGE,
          stdout: "",
          stderr: block(
            "usage",
            row.reason.fact,
            [...(row.reason.detail ?? []), ...USAGE_FORMS],
            row.reason.next ?? "rerun with --help",
          ),
          branch: "unchanged",
          tree: "none",
        })),
      );
    },
  );
});

describe("retire-branch.mts process discipline", () => {
  const source = MODULES.map((file) => readFileSync(file, "utf-8")).join("\n");
  // Whole-line comments are dropped first: the script explains the `jobs -p`
  // trap in prose, and a guard that fired on its own explanation would have to
  // be weakened to pass.
  const code = source
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");

  test("never asks a shell which jobs are running", () => {
    // `jobs -p` is empty in a non-interactive shell, so a cleanup loop built on
    // it kills nothing while reporting success.
    expect({
      jobsLookup: /\bjobs\s+-p\b/.test(code),
      entry: code.includes("function retire(options: Options)"),
    }).toEqual({ jobsLookup: false, entry: true });
  });

  test("every spawn carries an explicit timeout", () => {
    // Call sites come from an AST, never from scanning text: a `(` inside a string
    // argument would close a scanned call early and let another call's timeout count.
    const unbounded: string[] = [];
    let sites = 0;
    for (const file of MODULES) {
      const program = parse(readFileSync(file, "utf-8"), {
        sourceType: "module",
        plugins: ["typescript"],
      });
      traverseFast(program, (node: Node) => {
        if (node.type !== "CallExpression") return;
        if (node.callee.type !== "Identifier" || node.callee.name !== "spawnSync") return;
        sites += 1;
        const options = node.arguments[2];
        const bounded =
          options?.type === "ObjectExpression" &&
          options.properties.some(
            (property) =>
              property.type === "ObjectProperty" &&
              property.key.type === "Identifier" &&
              property.key.name === "timeout",
          );
        if (!bounded) unbounded.push(`${file}:${node.loc?.start.line ?? "?"}`);
      });
    }
    expect({ sites: sites > 0, unbounded }).toEqual({ sites: true, unbounded: [] });
  });
});
