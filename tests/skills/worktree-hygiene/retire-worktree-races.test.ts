import { describe, expect } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REMOVE_SAFETY } from "../../../skills/worktree-hygiene/scripts/retire/capture.mts";
import {
  buildRepo,
  clean,
  detachedAt,
  EXIT_BROKEN,
  EXIT_OK,
  EXIT_REFUSED,
  git,
  gitShim,
  gitStatus,
  holds,
  holdsWork,
  lines,
  type Outcome,
  onNth,
  onPath,
  REAL_GIT,
  REAL_LSOF,
  reachable,
  rehearsedTree,
  removed,
  removedTree,
  retire,
  retireHarness,
  shimDir,
  step,
  topicInTree,
  wouldRemove,
} from "./harness";

const { scenario } = retireHarness();

const oneIgnored = (tree: string): string =>
  lines(
    step(
      "worktree",
      "1 ignored entry will be destroyed with the tree, a nested repository counting once",
    ),
    step(
      "worktree",
      `list them with: git -C '${tree}' -c core.ignoreCase=false -c core.fsmonitor=false status --porcelain -uall --ignore-submodules=none --ignored`,
    ),
  );

// Every state the judge reads can change while it runs: these pins write during a read
// and show which read sees it. The writer probe is the first read; every working-tree
// measurement runs again as the last reads, ending in the closing listing, which is
// compared whole; after it only git's own check stands.
describe("retire-branch.mts --worktree form, writes during the run", () => {
  scenario(
    "REFUSE (--worktree): a commit made during the closing listing is caught by that listing, the last read before the removal",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtlatecommit", "unlanded");
      await git(tree, "checkout", "-q", "--detach");
      const late = (
        await git(repo, "commit-tree", "topic^{tree}", "-p", "topic", "-m", "late work")
      ).trim();
      // The third root-ref listing is the closing one, after the HEAD re-read, the
      // judged listing, and the anchor reads; HEAD moves as it runs, so only it can see the move.
      const env = gitShim(
        ws,
        "wtlatecommit",
        `  *"for-each-ref --include-root-refs"*)\n${onNth(join(ws, "wtlatecommit-seen"), 3, `"${REAL_GIT}" -C "${tree}" update-ref HEAD ${late}`)}\n;;`,
      );
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args, { env })).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(detachedAt("<ws>/wtlatecommit-tree"), reachable("refs/heads/topic")),
        stderr:
          "refused: <ws>/wtlatecommit-tree committed while the final checks ran\n  HEAD is now at <sha2>, judged at <sha1>\nnext: rerun",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a commit made during the anchor reads of the private refs is caught by the closing listing",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtlateanchor", "unlanded");
      await git(tree, "checkout", "-q", "--detach");
      await git(tree, "update-ref", "refs/worktree/note", "HEAD");
      const late = (
        await git(repo, "commit-tree", "topic^{tree}", "-p", "topic", "-m", "late work")
      ).trim();
      // The fifth anchor read is the private ref's, in the final judgement; HEAD moves
      // as it runs, so only a listing taken after it can see the move.
      const env = gitShim(
        ws,
        "wtlateanchor",
        `  *"for-each-ref --contains"*)\n${onNth(join(ws, "wtlateanchor-seen"), 5, `"${REAL_GIT}" -C "${tree}" update-ref HEAD ${late}`)}\n;;`,
      );
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args, { env })).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(detachedAt("<ws>/wtlateanchor-tree"), reachable("refs/heads/topic")),
        stderr:
          "refused: <ws>/wtlateanchor-tree committed while the final checks ran\n  HEAD is now at <sha2>, judged at <sha1>\nnext: rerun",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): an anchor deleted after the anchor read is caught by the closing listing",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtlatetag", "unlanded");
      await git(tree, "checkout", "-q", "--detach");
      await git(tree, "commit", "-q", "--allow-empty", "-m", "only tagged");
      await git(tree, "tag", "keep", "HEAD");
      // The second root-ref listing is the judged one, after the anchor read; the tag
      // goes as it runs, so only the closing listing can see the loss.
      const env = gitShim(
        ws,
        "wtlatetag",
        `  *"for-each-ref --include-root-refs"*)\n${onNth(join(ws, "wtlatetag-seen"), 2, `"${REAL_GIT}" -C "${repo}" update-ref -d refs/tags/keep`)}\n;;`,
      );
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args, { env })).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(detachedAt("<ws>/wtlatetag-tree"), reachable("refs/tags/keep")),
        stderr:
          "refused: refs/tags/keep vanished while the final checks ran\n  HEAD <sha1> was reachable from it\nnext: rerun",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a private ref's anchor deleted during a later anchor read is caught by the closing listing",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtlateprivanchor", "unlanded");
      // refs/worktree/a holds a sibling commit only refs/tags/keep reaches; refs/worktree/b holds HEAD.
      const sibling = (
        await git(repo, "commit-tree", "topic^{tree}", "-p", "topic^", "-m", "sibling")
      ).trim();
      await git(repo, "tag", "keep", sibling);
      await git(tree, "update-ref", "refs/worktree/a", sibling);
      await git(tree, "update-ref", "refs/worktree/b", "HEAD");
      // The seventh anchor read is b's, in the final private-ref judgement after a's;
      // the tag goes as it runs, so only the closing listing can see the loss.
      const env = gitShim(
        ws,
        "wtlateprivanchor",
        `  *"for-each-ref --contains"*)\n${onNth(join(ws, "wtlateprivanchor-seen"), 7, `"${REAL_GIT}" -C "${repo}" update-ref -d refs/tags/keep`)}\n;;`,
      );
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args, { env })).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(holds("<ws>/wtlateprivanchor-tree"), reachable("refs/heads/topic")),
        stderr:
          "refused: refs/tags/keep vanished while the final checks ran\n  refs/worktree/a at <sha2> was reachable from it\nnext: rerun",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a repository nested in a tracked directory after the capture's reads is seen by the second measurement",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtnestedlate", "unlanded");
      mkdirSync(join(tree, "dir"));
      writeFileSync(join(tree, "dir", "file.txt"), "tracked\n");
      await git(tree, "add", "dir/file.txt");
      await git(tree, "commit", "-qm", "a tracked directory");
      const env = gitShim(
        ws,
        "wtnestedlate",
        `  *"for-each-ref --include-root-refs"*)\n${onNth(join(ws, "wtnestedlate-seen"), 1, `"${REAL_GIT}" -C "${tree}/dir" init -q`)}\n;;`,
      );
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args, { env })).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(holds("<ws>/wtnestedlate-tree"), reachable("refs/heads/topic")),
        stderr: holdsWork(
          "<ws>/wtnestedlate-tree",
          [
            "a repository is nested at dir\n  its .git directory, with its history and stashes, dies with the tree",
          ],
          " while the final checks ran",
        ),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REHEARSE (--worktree): a first anchor created while the writer probe runs is named by the verdict as a change from none",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtunanchored", "unlanded");
      await git(tree, "checkout", "-q", "--detach");
      await git(tree, "commit", "-q", "--allow-empty", "-m", "unanchored");
      const head = (await git(tree, "rev-parse", "HEAD")).trim();
      const tag = `"${REAL_GIT}" -C "${repo}" tag late ${head}`;
      const env = onPath(shimDir(ws, "wtunanchored", "lsof", `${tag}\nexec "${REAL_LSOF}" "$@"`));
      const args = ["--repo-root", repo, "--worktree", tree];
      expect(await retire(ws, { repo, tree }, args, { env })).toEqual({
        status: EXIT_OK,
        stdout: lines(
          detachedAt("<ws>/wtunanchored-tree"),
          "head      <sha1> is now reachable from refs/tags/late, it was unanchored",
          clean("<ws>/wtunanchored-tree"),
          wouldRemove("<ws>/wtunanchored-tree"),
          rehearsedTree("<ws>/wtunanchored-tree"),
        ),
        stderr: "",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REHEARSE (--worktree): a sole anchor swapped while the writer probe runs is named by the verdict, not the opening read",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtanchorswap", "unlanded");
      await git(tree, "checkout", "-q", "--detach");
      await git(tree, "commit", "-q", "--allow-empty", "-m", "only tagged");
      await git(tree, "tag", "old", "HEAD");
      const head = (await git(tree, "rev-parse", "HEAD")).trim();
      const swap = `"${REAL_GIT}" -C "${repo}" tag new ${head} && "${REAL_GIT}" -C "${repo}" tag -d old >/dev/null`;
      const env = onPath(shimDir(ws, "wtanchorswap", "lsof", `${swap}\nexec "${REAL_LSOF}" "$@"`));
      const args = ["--repo-root", repo, "--worktree", tree];
      expect(await retire(ws, { repo, tree }, args, { env })).toEqual({
        status: EXIT_OK,
        stdout: lines(
          detachedAt("<ws>/wtanchorswap-tree"),
          reachable("refs/tags/old"),
          "head      <sha1> is now reachable from refs/tags/new, it was reachable from refs/tags/old",
          clean("<ws>/wtanchorswap-tree"),
          wouldRemove("<ws>/wtanchorswap-tree"),
          rehearsedTree("<ws>/wtanchorswap-tree"),
        ),
        stderr: "",
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a lock taken while the writer probe runs is in the rehearsal's verdict",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtlatelock", "unlanded");
      const lock = `"${REAL_GIT}" -C "${repo}" worktree lock --reason active "${tree}"`;
      const env = onPath(shimDir(ws, "wtlatelock", "lsof", `${lock}\nexec "${REAL_LSOF}" "$@"`));
      const args = ["--repo-root", repo, "--worktree", tree];
      expect(await retire(ws, { repo, tree }, args, { env })).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(holds("<ws>/wtlatelock-tree"), reachable("refs/heads/topic")),
        stderr: holdsWork("<ws>/wtlatelock-tree", ["the worktree is locked: active"]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a flagged edit written after the capture's index pass is seen by the second measurement",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtmidhidden", "unlanded");
      await git(tree, "update-index", "--assume-unchanged", "t.txt");
      // The first root-ref listing ends the capture: a write during it follows the
      // capture's status and index reads, and only the second measurement can see it.
      const env = gitShim(
        ws,
        "wtmidhidden",
        `  *"for-each-ref --include-root-refs"*)\n${onNth(join(ws, "wtmidhidden-seen"), 1, `printf draft > "${tree}/t.txt"`)}\n;;`,
      );
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      const outcome = await retire(ws, { repo, tree }, args, { env });
      // Control: status reports nothing for the edit the run refused.
      const hidden = (await git(tree, "status", "--porcelain")).trim() === "";
      expect({ ...outcome, hidden }).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(holds("<ws>/wtmidhidden-tree"), reachable("refs/heads/topic")),
        stderr: holdsWork(
          "<ws>/wtmidhidden-tree",
          ["1 change hidden from status:", "  t.txt, assume-unchanged, edited"],
          " while the final checks ran",
        ),
        branch: "unchanged",
        tree: "present",
        hidden: true,
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a case-folded file written after the capture's status reads is seen by the second measurement",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtmidcase", "unlanded");
      await git(repo, "config", "core.ignoreCase", "true");
      writeFileSync(join(tree, ".gitignore"), "*.txt\n!important.txt\n");
      await git(tree, "add", ".gitignore");
      await git(tree, "commit", "-qm", "ignore rules");
      // Control: git's own removal under the case-sensitive switches deletes a tree holding it.
      const sibling = join(ws, "wtmidcase-sibling");
      await git(repo, "worktree", "add", "-q", "-b", "other", sibling, "topic");
      writeFileSync(join(sibling, "IMPORTANT.txt"), "unsaved\n");
      const control = await gitStatus(repo, ...REMOVE_SAFETY, "worktree", "remove", "--", sibling);
      const env = gitShim(
        ws,
        "wtmidcase",
        `  *"for-each-ref --include-root-refs"*)\n${onNth(join(ws, "wtmidcase-seen"), 1, `: > "${tree}/IMPORTANT.txt"`)}\n;;`,
      );
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect({ control, outcome: await retire(ws, { repo, tree }, args, { env }) }).toEqual({
        control: 0,
        outcome: {
          status: EXIT_REFUSED,
          stdout: lines(
            holds("<ws>/wtmidcase-tree"),
            reachable("refs/heads/other, refs/heads/topic"),
          ),
          stderr: holdsWork(
            "<ws>/wtmidcase-tree",
            ["1 uncommitted change:", "  ?? IMPORTANT.txt"],
            " while the final checks ran",
          ),
          branch: "unchanged",
          tree: "present",
        },
      });
    },
  );

  scenario(
    "BROKEN (--worktree): a file written during the closing listing stops git's own removal, whatever status.showUntrackedFiles says",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtlatefile", "unlanded");
      await git(repo, "config", "status.showUntrackedFiles", "no");
      // Control: under that config git's own removal deletes a tree holding an untracked file.
      const sibling = join(ws, "wtlatefile-sibling");
      await git(repo, "worktree", "add", "-q", "-b", "other", sibling);
      writeFileSync(join(sibling, "draft.txt"), "unsaved\n");
      const control = await gitStatus(repo, "worktree", "remove", "--", sibling);
      // The third root-ref listing is the closing one, the last read: a file landing
      // during it is seen by nothing but git's own check, which the removal runs with -uall.
      const env = gitShim(
        ws,
        "wtlatefile",
        `  *"for-each-ref --include-root-refs"*)\n${onNth(join(ws, "wtlatefile-seen"), 3, `: > "${tree}/late.txt"`)}\n;;`,
      );
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      const outcome = await retire(ws, { repo, tree }, args, { env });
      expect({
        control,
        status: outcome.status,
        refused:
          outcome.stderr.includes("git worktree remove") &&
          outcome.stderr.includes("contains modified or untracked files"),
        kept: existsSync(join(tree, "late.txt")),
        tree: outcome.tree,
      }).toEqual({ control: 0, status: EXIT_BROKEN, refused: true, kept: true, tree: "present" });
    },
  );

  scenario(
    "REFUSE (--worktree): a flagged edit written while the writer probe runs is seen, the probe being the first read",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtlatehidden", "unlanded");
      const file = join(tree, "t.txt");
      // The shim edits a tracked file during the probe; status and git's own check at
      // the removal skip an entry flagged assume-unchanged or skip-worktree.
      const env = onPath(
        shimDir(ws, "wtlatehidden", "lsof", `printf draft > "${file}"\nexec "${REAL_LSOF}" "$@"`),
      );
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      const outcomes: Record<string, Outcome | boolean> = {};
      for (const flag of ["assume-unchanged", "skip-worktree"]) {
        await git(tree, "update-index", `--${flag}`, "t.txt");
        outcomes[flag] = await retire(ws, { repo, tree }, args, { env });
        // Control: status reports nothing for the edit the run just refused.
        outcomes[`${flag} hidden`] = (await git(tree, "status", "--porcelain")).trim() === "";
        await git(tree, "update-index", `--no-${flag}`, "t.txt");
        writeFileSync(file, "topic\n");
      }
      const refused = (flag: string): Outcome => ({
        status: EXIT_REFUSED,
        stdout: lines(holds("<ws>/wtlatehidden-tree"), reachable("refs/heads/topic")),
        stderr: holdsWork("<ws>/wtlatehidden-tree", [
          "1 change hidden from status:",
          `  t.txt, ${flag}, edited`,
        ]),
        branch: "unchanged",
        tree: "present",
      });
      expect(outcomes).toEqual({
        "assume-unchanged": refused("assume-unchanged"),
        "assume-unchanged hidden": true,
        "skip-worktree": refused("skip-worktree"),
        "skip-worktree hidden": true,
      });
    },
  );

  scenario(
    "REFUSE (--worktree): a file written into an uninitialized submodule directory, during the probe or after the capture's reads, is seen",
    async (ws) => {
      // A fresh tree checks the gitlink out as an empty directory; status never looks inside.
      const submoduleTree = async (name: string) => {
        const { repo } = await buildRepo(ws, name);
        await git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", repo, "sub");
        await git(repo, "commit", "-qm", "a submodule");
        const tree = join(ws, `${name}-tree`);
        await git(repo, "worktree", "add", "-q", "-b", "other", tree);
        return { repo, tree, branch: "other" };
      };
      const rows = [
        {
          name: "wtsubprobe",
          late: "",
          env: (tree: string) =>
            onPath(
              shimDir(
                ws,
                "wtsubprobe",
                "lsof",
                `: > "${tree}/sub/draft.txt"\nexec "${REAL_LSOF}" "$@"`,
              ),
            ),
        },
        {
          name: "wtsublisting",
          late: " while the final checks ran",
          env: (tree: string) =>
            gitShim(
              ws,
              "wtsublisting",
              `  *"for-each-ref --include-root-refs"*)\n${onNth(join(ws, "wtsublisting-seen"), 1, `: > "${tree}/sub/draft.txt"`)}\n;;`,
            ),
        },
      ];
      const outcomes: Record<string, Outcome> = {};
      const expected: Record<string, Outcome> = {};
      for (const row of rows) {
        const site = await submoduleTree(row.name);
        const args = ["--repo-root", site.repo, "--worktree", site.tree, "--execute"];
        outcomes[row.name] = await retire(ws, site, args, { env: row.env(site.tree) });
        // Control: the empty directory alone passes, and the tree is removed.
        rmSync(join(site.tree, "sub", "draft.txt"));
        outcomes[`${row.name} emptied`] = await retire(ws, site, args);
        const shown = `<ws>/${row.name}-tree`;
        const holdsOther = `worktree  ${shown} holds refs/heads/other at <sha1>, the branch stays`;
        expected[row.name] = {
          status: EXIT_REFUSED,
          stdout: lines(holdsOther, reachable("refs/heads/main, refs/heads/other")),
          stderr: holdsWork(
            shown,
            [
              "the submodule directory sub is not initialized yet holds 1 file, which status never looks at",
            ],
            row.late,
          ),
          branch: "unchanged",
          tree: "present",
        };
        expected[`${row.name} emptied`] = {
          status: EXIT_OK,
          stdout: lines(
            holdsOther,
            reachable("refs/heads/main, refs/heads/other"),
            clean(shown),
            removed(shown),
            removedTree(shown, "refs/heads/main, refs/heads/other"),
          ),
          stderr: "",
          branch: "unchanged",
          tree: "absent",
        };
      }
      expect(outcomes).toEqual(expected);
    },
  );

  scenario(
    "REFUSE (--worktree): a case-folded file written while the writer probe runs is seen by the native reading",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtlatecase", "unlanded");
      await git(repo, "config", "core.ignoreCase", "true");
      writeFileSync(join(tree, ".gitignore"), "*.txt\n!important.txt\n");
      await git(tree, "add", ".gitignore");
      await git(tree, "commit", "-qm", "ignore rules");
      // Control: the negation matches IMPORTANT.txt only case-folded, so the native
      // reading calls it untracked, the case-sensitive one ignored, and git's own removal
      // under the case-sensitive switches deletes a tree holding it.
      const sibling = join(ws, "wtlatecase-sibling");
      await git(repo, "worktree", "add", "-q", "-b", "other", sibling, "topic");
      writeFileSync(join(sibling, "IMPORTANT.txt"), "unsaved\n");
      const control = {
        native: (await git(sibling, "status", "--porcelain")).trim(),
        exact: (
          await git(sibling, "-c", "core.ignoreCase=false", "status", "--porcelain", "--ignored")
        ).trim(),
        removal: await gitStatus(repo, ...REMOVE_SAFETY, "worktree", "remove", "--", sibling),
      };
      const env = onPath(
        shimDir(ws, "wtlatecase", "lsof", `: > "${tree}/IMPORTANT.txt"\nexec "${REAL_LSOF}" "$@"`),
      );
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect({ control, outcome: await retire(ws, { repo, tree }, args, { env }) }).toEqual({
        control: { native: "?? IMPORTANT.txt", exact: "!! IMPORTANT.txt", removal: 0 },
        outcome: {
          status: EXIT_REFUSED,
          stdout: lines(
            holds("<ws>/wtlatecase-tree"),
            reachable("refs/heads/other, refs/heads/topic"),
          ),
          stderr: holdsWork("<ws>/wtlatecase-tree", [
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
    "REFUSE (--worktree): a worktree registered inside the tree while the writer probe runs is seen, lock and all",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtlatenested", "unlanded");
      // The nested path is ignored in the parent, so status says nothing about it.
      writeFileSync(join(tree, ".gitignore"), "child/\n");
      await git(tree, "add", ".gitignore");
      await git(tree, "commit", "-qm", "ignore child");
      const add = `"${REAL_GIT}" -C "${repo}" worktree add -q --lock --reason active -b inner "${tree}/child" HEAD`;
      const env = onPath(
        shimDir(
          ws,
          "wtlatenested",
          "lsof",
          `${add} && : > "${tree}/child/draft.txt"\nexec "${REAL_LSOF}" "$@"`,
        ),
      );
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      const outcome = await retire(ws, { repo, tree }, args, { env });
      expect({ ...outcome, draft: existsSync(join(tree, "child", "draft.txt")) }).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(
          holds("<ws>/wtlatenested-tree"),
          reachable("refs/heads/topic"),
          oneIgnored("<ws>/wtlatenested-tree"),
        ),
        stderr: holdsWork("<ws>/wtlatenested-tree", [
          "another worktree lies inside this tree, <ws>/wtlatenested-tree/child, remove it first",
        ]),
        branch: "unchanged",
        tree: "present",
        draft: true,
      });
    },
  );

  scenario(
    "REFUSE (--worktree): an operation started while the writer probe runs is seen",
    async (ws) => {
      const { repo, tree } = await topicInTree(ws, "wtlatebisect", "unlanded");
      const env = onPath(
        shimDir(
          ws,
          "wtlatebisect",
          "lsof",
          `"${REAL_GIT}" -C "${tree}" bisect start >/dev/null 2>&1\nexec "${REAL_LSOF}" "$@"`,
        ),
      );
      const args = ["--repo-root", repo, "--worktree", tree, "--execute"];
      expect(await retire(ws, { repo, tree }, args, { env })).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(holds("<ws>/wtlatebisect-tree"), reachable("refs/heads/topic")),
        stderr: holdsWork("<ws>/wtlatebisect-tree", [
          "an operation is in progress, BISECT_LOG is present",
        ]),
        branch: "unchanged",
        tree: "present",
      });
    },
  );
});
