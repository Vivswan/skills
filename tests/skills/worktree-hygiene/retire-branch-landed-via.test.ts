// --landed-via names a descendant: a tip the three mainline gates refuse is proven landed by
// being contained in that descendant, once the same gates prove the descendant landed. Without
// it a lower layer of a stack squashed as one commit, its lines rewritten by a later layer,
// refuses on every gate and is retired by hand, with the `git branch -D` the skill forbids.

import { describe, expect } from "bun:test";
import { join } from "node:path";
import {
  afterGates,
  block,
  buildRepo,
  commitOnBranch,
  commitOnMain,
  EXIT_BROKEN,
  EXIT_OK,
  EXIT_REFUSED,
  EXIT_USAGE,
  FETCH,
  git,
  HELD,
  LANDED_VIA_HINT,
  landedBySquash,
  lines,
  MOVED,
  noSquash,
  notContained,
  REAL_GIT,
  retire,
  retireHarness,
  rev,
  step,
  UNLANDED_NEXT,
  USAGE_FORMS,
} from "./harness";

const { scenario } = retireHarness();

const LINES = (last: string): string => `one\ntwo\nthree\nfour\n${last}\n`;
const branchAt = (branch: string, sha: string): string =>
  step("branch", `refs/heads/${branch} is at ${sha}`);
const topSquashed = landedBySquash("top", "<squash>");
const byDescendant = (label: string, via = "top"): string =>
  step("landed", `by descendant ${via}, ${label} is contained in <top>`);
const noTree = (branch: string): string =>
  step("worktree", `no worktree holds refs/heads/${branch}`);
const retired = (branch: string, sha: string): string =>
  lines(
    step("delete", `deleted refs/heads/${branch}, it was at ${sha}`),
    block("ok", `${branch} retired at ${sha}, it landed on origin/main`),
  );
const CONFLICTS_ON_F = ["merging it there conflicts on 1 path", "  F"];
const topUnlanded = (reference: string, base: string, merge: string[]): string =>
  block(
    "refused",
    notContained("top", "<top>", reference),
    [...merge, noSquash(base)],
    "land top first, or name another landed descendant with --landed-via",
  );

/**
 * Three layers over F's last line, low under mid under top, each rewriting the line the one below
 * changed, then a mainline rewrite of the same line: the shape that was retired by hand. With
 * `squashed`, top lands on main as one commit before that rewrite; without, nothing of the stack
 * lands and the rewrite makes every layer's merge conflict.
 */
async function stack(
  ws: string,
  name: string,
  squashed: boolean,
): Promise<{ repo: string; origin: string; squash: string; top: string }> {
  const { repo, origin } = await buildRepo(ws, name);
  await commitOnMain(repo, "F", LINES("five"));
  await git(repo, "push", "-q", "origin", "main");
  await git(repo, "branch", "low", "main");
  await commitOnBranch(repo, "low", "F", LINES("five-low"));
  await git(repo, "branch", "mid", "low");
  await commitOnBranch(repo, "mid", "F", LINES("five-mid"));
  await git(repo, "branch", "top", "mid");
  await commitOnBranch(repo, "top", "F", LINES("five-top"));
  if (squashed) {
    await git(repo, "merge", "-q", "--squash", "top");
    await git(repo, "commit", "-qm", "squash top");
  }
  const squash = await rev(repo, "main");
  await commitOnMain(repo, "F", LINES("cinq"));
  await git(repo, "push", "-q", "origin", "main");
  return { repo, origin, squash, top: await rev(repo, "top") };
}

describe("retire-branch.mts --landed-via", () => {
  scenario(
    "ALLOW (--landed-via): a lower layer of a stack squashed as one, refused by every gate on its own, is proven through the top",
    async (ws) => {
      const { repo, squash, top } = await stack(ws, "stack", true);
      const known = { squash, top };
      const lowAlone = await retire(ws, { repo, branch: "low" }, [
        "--repo-root",
        repo,
        "--branch",
        "low",
      ]);
      const low = await retire(
        ws,
        { repo, branch: "low" },
        ["--repo-root", repo, "--branch", "low", "--landed-via", "top", "--execute"],
        { known },
      );
      const mid = await retire(
        ws,
        { repo, branch: "mid" },
        ["--repo-root", repo, "--branch", "mid", "--landed-via", "top", "--execute"],
        { known },
      );
      expect({ lowAlone, low, mid }).toEqual({
        lowAlone: {
          status: EXIT_REFUSED,
          stdout: lines(FETCH, branchAt("low", "<sha2>")),
          stderr: block(
            "refused",
            notContained("low"),
            [...CONFLICTS_ON_F, noSquash("<sha3>"), LANDED_VIA_HINT],
            UNLANDED_NEXT,
          ),
          branch: "unchanged",
          tree: "none",
        },
        low: {
          status: EXIT_OK,
          stdout: lines(
            FETCH,
            branchAt("low", "<sha2>"),
            topSquashed,
            byDescendant("low"),
            noTree("low"),
            HELD,
            retired("low", "<sha2>"),
          ),
          stderr: "",
          branch: "absent",
          tree: "none",
        },
        mid: {
          status: EXIT_OK,
          stdout: lines(
            FETCH,
            branchAt("mid", "<sha2>"),
            topSquashed,
            byDescendant("mid"),
            noTree("mid"),
            HELD,
            retired("mid", "<sha2>"),
          ),
          stderr: "",
          branch: "absent",
          tree: "none",
        },
      });
    },
  );

  scenario(
    "ALLOW (--landed-via): FETCH_HEAD names the descendant the operator fetched, which the run's own fetch leaves alone",
    async (ws) => {
      // The run fetches the mainline into a ref of its own, and that fetch wrote FETCH_HEAD too,
      // so a descendant named that way resolved to the mainline tip and the lower layer was refused.
      const { repo, squash, top } = await stack(ws, "fetchhead", true);
      await git(repo, "push", "-q", "origin", "top");
      await git(repo, "fetch", "-q", "origin", "top");
      const outcome = await retire(
        ws,
        { repo, branch: "low" },
        ["--repo-root", repo, "--branch", "low", "--landed-via", "FETCH_HEAD", "--execute"],
        { known: { squash, top } },
      );
      expect({ fetchHeadIsTop: (await rev(repo, "FETCH_HEAD")) === top, ...outcome }).toEqual({
        fetchHeadIsTop: true,
        status: EXIT_OK,
        stdout: lines(
          FETCH,
          branchAt("low", "<sha2>"),
          landedBySquash("FETCH_HEAD", "<squash>"),
          byDescendant("low", "FETCH_HEAD"),
          noTree("low"),
          HELD,
          retired("low", "<sha2>"),
        ),
        stderr: "",
        branch: "absent",
        tree: "none",
      });
    },
  );

  scenario(
    "REFUSE (--landed-via): a descendant the gates refuse proves nothing, and its refusal names no further descendant",
    async (ws) => {
      const { repo, top } = await stack(ws, "unlanded", false);
      expect(
        await retire(
          ws,
          { repo, branch: "low" },
          ["--repo-root", repo, "--branch", "low", "--landed-via", "top", "--execute"],
          { known: { top } },
        ),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, branchAt("low", "<sha2>")),
        stderr: topUnlanded("<sha1>", "<sha3>", CONFLICTS_ON_F),
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario(
    "REFUSE (--landed-via): a landed descendant that does not contain the branch leaves it unproven, and the refusal says so",
    async (ws) => {
      const { repo, squash, top } = await stack(ws, "outside", true);
      await git(repo, "branch", "other", "main~2");
      await commitOnBranch(repo, "other", "G", "g\n");
      expect(
        await retire(
          ws,
          { repo, branch: "other" },
          ["--repo-root", repo, "--branch", "other", "--landed-via", "top", "--execute"],
          { known: { squash, top } },
        ),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(FETCH, branchAt("other", "<sha2>"), topSquashed),
        stderr: block(
          "refused",
          notContained("other"),
          [
            "merging it there would still change 1 path",
            "  G",
            noSquash("<sha3>"),
            "it is not contained in top at <top> either",
          ],
          UNLANDED_NEXT,
        ),
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario(
    "REFUSE (--landed-via): the re-check before the destructive phase re-proves the descendant against the moved mainline",
    async (ws) => {
      // The mainline is rewound past the squash while the gates run: the descendant no longer
      // landed, so the branch it proved is refused before anything is destroyed.
      const { repo, origin, squash, top } = await stack(ws, "recheck", true);
      const base = await rev(repo, "main~2");
      const other = join(ws, "recheck-other");
      await git(ws, "clone", "-q", origin, other);
      const env = afterGates(
        ws,
        "recheck",
        1,
        `"${REAL_GIT}" -C "${other}" push -q --force origin ${base}:refs/heads/main`,
      );
      expect(
        await retire(
          ws,
          { repo, branch: "low" },
          ["--repo-root", repo, "--branch", "low", "--landed-via", "top", "--execute"],
          { env, known: { squash, top } },
        ),
      ).toEqual({
        status: EXIT_REFUSED,
        stdout: lines(
          FETCH,
          branchAt("low", "<sha2>"),
          topSquashed,
          byDescendant("low"),
          noTree("low"),
          MOVED,
        ),
        stderr: topUnlanded("<sha3>", "<sha3>", [
          "merging it there would still change 1 path",
          "  F",
        ]),
        branch: "unchanged",
        tree: "none",
      });
    },
  );

  scenario(
    "ALLOW (--landed-via): a pre-rebase tip the mainline rewrote is proven through the descendant too",
    async (ws) => {
      // low's one commit and top's edit another line; the stack squash-landed, the mainline
      // rewrote low's line, and low was rebased onto the mainline, which dropped its commit. The
      // branch tip is the mainline's own, and the old tip, refused by the three gates, is
      // contained in top.
      const { repo } = await buildRepo(ws, "rebased");
      await commitOnMain(repo, "F", LINES("five"));
      await git(repo, "push", "-q", "origin", "main");
      await git(repo, "branch", "low", "main");
      await commitOnBranch(repo, "low", "F", LINES("FIVE"));
      const originalTip = await rev(repo, "low");
      await git(repo, "branch", "top", "low");
      await commitOnBranch(repo, "top", "F", `ONE\ntwo\nthree\nfour\nFIVE\n`);
      await git(repo, "merge", "-q", "--squash", "top");
      await git(repo, "commit", "-qm", "squash top");
      const squash = await rev(repo, "main");
      await commitOnMain(repo, "F", `ONE\ntwo\nthree\nfour\ncinq\n`);
      await git(repo, "push", "-q", "origin", "main");
      await git(repo, "branch", "-f", "low", "main");
      expect(
        await retire(
          ws,
          { repo, branch: "low" },
          [
            "--repo-root",
            repo,
            "--branch",
            "low",
            "--original-tip",
            originalTip,
            "--landed-via",
            "top",
            "--execute",
          ],
          { known: { squash, top: await rev(repo, "top") } },
        ),
      ).toEqual({
        status: EXIT_OK,
        stdout: lines(
          FETCH,
          branchAt("low", "<sha1>"),
          topSquashed,
          step("landed", "by ancestry, low is contained in <sha1>"),
          byDescendant("the pre-rebase tip"),
          noTree("low"),
          HELD,
          retired("low", "<sha1>"),
        ),
        stderr: "",
        branch: "absent",
        tree: "none",
      });
    },
  );

  scenario(
    "USAGE and BROKEN (--landed-via): not with --pushed, not under --worktree, and a ref that does not resolve answers nothing",
    async (ws) => {
      const { repo } = await stack(ws, "usage", true);
      const site = { repo, branch: "low" };
      const usage = (fact: string, detail: string[]): string =>
        block("usage", fact, [...detail, ...USAGE_FORMS], "rerun with --help");
      expect({
        pushed: await retire(ws, site, [
          "--repo-root",
          repo,
          "--branch",
          "low",
          "--pushed",
          "--landed-via",
          "top",
        ]),
        worktree: await retire(ws, site, [
          "--repo-root",
          repo,
          "--worktree",
          repo,
          "--landed-via",
          "top",
        ]),
        unresolved: await retire(ws, site, [
          "--repo-root",
          repo,
          "--branch",
          "low",
          "--landed-via",
          "nope",
        ]),
      }).toEqual({
        pushed: {
          status: EXIT_USAGE,
          stdout: "",
          stderr: usage("--landed-via and --pushed do not combine", [
            "a descendant is proven landed on the mainline, which --pushed never consults",
          ]),
          branch: "unchanged",
          tree: "none",
        },
        worktree: {
          status: EXIT_USAGE,
          stdout: "",
          stderr: usage("--landed-via applies to the --branch form only", []),
          branch: "unchanged",
          tree: "none",
        },
        unresolved: {
          status: EXIT_BROKEN,
          stdout: lines(FETCH, branchAt("low", "<sha2>")),
          stderr: block(
            "broken",
            "--landed-via nope does not resolve to a commit",
            [],
            "pass a commit this repository holds",
          ),
          branch: "unchanged",
          tree: "none",
        },
      });
    },
  );
});
