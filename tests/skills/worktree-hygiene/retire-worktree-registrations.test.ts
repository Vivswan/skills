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
  holds,
  holdsWork,
  lines,
  listIgnored,
  type Outcome,
  PRUNE_LINES,
  PRUNE_NEXT_LINE,
  reachable,
  rehearsedTree,
  removed,
  removedTree,
  retire,
  retireHarness,
  rev,
  sh,
  topicInTree,
  UNANCHORED,
  USAGE_FORMS,
  wouldRemove,
  writerAt,
} from "./harness";

const { scenario, rootless } = retireHarness();

describe("retire-branch.mts --worktree form, registrations and ref stores", () => {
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
