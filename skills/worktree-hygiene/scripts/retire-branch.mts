#!/usr/bin/env bun
// One gated removal in two forms. --branch retires a branch whose work is proven
// preserved: landed on the mainline, on its own or through the descendant --landed-via
// names, or under --pushed held by <remote>/<name>, the remote being where git push
// sends the branch. Fetch, prove it, judge the worktree,
// remove it, delete the ref pinned to the judged sha. --worktree removes one tree by
// path, landed or not, and deletes no ref.
// Every destructive call is unreachable from a failed gate.

import { isAbsolute, sep } from "node:path";
import { parseArgs } from "node:util";
import { REMOVE_SAFETY } from "./retire/capture.mts";
import {
  cleanVerdict,
  containment,
  descendantOf,
  type Gates,
  judgeWorktree,
  originalTipNext,
  type Removal,
  type Retiring,
  refuse,
  requireLanded,
  requirePushed,
  reverify,
  step,
  UNLANDED_NEXT,
  type Via,
  viaLanding,
} from "./retire/judge.mts";
import { isShallow } from "./retire/landing.mts";
import {
  armTeardown,
  type Block,
  broken,
  closing,
  emit,
  exitWith,
  FETCH_TIMEOUT_MS,
  git,
  NOT_UTF8,
  type Options,
  type Proof,
  physicalPath,
  type RemoteBranch,
  runTeardown,
  short,
  sublist,
  type Target,
} from "./retire/read.mts";
import {
  COMMIT_ID,
  fetchRemoteBranch,
  pushRemoteOf,
  refsContaining,
  resolveCommit,
  resolveRef,
  resolveRevisionCommit,
  stashesOnBranch,
} from "./retire/refs.mts";
import {
  holdsBranch,
  listWorktrees,
  PRUNE_POINTER,
  type Worktree,
  ZERO_HEAD,
} from "./retire/worktrees.mts";

const EXIT_USAGE = 2;

const SYNOPSIS = [
  "retire-branch.mts --branch <name> [options]",
  "retire-branch.mts --branch <name> --pushed [options]",
  "retire-branch.mts --worktree <path> [options]",
];
const USAGE = [
  `usage: ${SYNOPSIS[0]}`,
  ...SYNOPSIS.slice(1).map((form) => `       ${form}`),
  "  --branch <name>       retire this branch once its work is proven landed, worktree then ref",
  "  --pushed              with --branch: prove the tip held by <remote>/<name>, the remote ref stays",
  "  --worktree <path>     remove this one worktree, landed or not, its branch stays",
  "  --repo-root <path>    the repository to operate in (default: cwd)",
  "  --remote <name>       with --branch: the mainline's remote (default: origin)",
  "                        under --pushed the branch's remote (default: where git push sends it)",
  "  --mainline <name>     with --branch: the branch the work must have landed on (default: main)",
  "                        not with --pushed",
  "  --original-tip <sha>  with --branch: a pre-rebase tip to prove landed too, not with --pushed",
  "  --landed-via <ref>    with --branch: a descendant the same gates prove landed, which then",
  "                        proves a tip it contains, not with --pushed",
  "  --no-writer-check     skip the live-writer probe, its cwd scan and its command-line scan",
  "  --execute             remove the worktree and, under --branch, delete the ref",
  "  --help, -h            this help, from any position on the line",
  "prints: one line per gate step, its label first",
  "        without --execute the destructive steps read would ..., and the run closes on ok:",
  "exits:  0  every requested step passed",
  "        1  a gate refused on the evidence",
  "        2  usage",
  "        3  broken, the question was never answered",
].join("\n");

// The usage block: the fact, any detail, the three forms, and the way out.
function usage(fact: string, block: Block = {}): never {
  return exitWith(
    EXIT_USAGE,
    closing("usage", fact, {
      detail: [...(block.detail ?? []), ...SYNOPSIS],
      next: block.next ?? "rerun with --help",
    }),
  );
}

const OPTIONS = {
  branch: { type: "string" },
  worktree: { type: "string" },
  "repo-root": { type: "string" },
  remote: { type: "string" },
  mainline: { type: "string" },
  "original-tip": { type: "string" },
  "landed-via": { type: "string" },
  pushed: { type: "boolean" },
  "no-writer-check": { type: "boolean" },
  execute: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

interface Holding {
  readonly holder: Worktree | undefined;
  readonly survivor: string;
}

// Strict: an unknown option, a missing value, a value that is itself an option,
// and a positional are parseArgs's own usage errors.
function parsed(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      options: OPTIONS,
      strict: true,
      allowPositionals: false,
      tokens: true,
    });
  } catch (error) {
    const fault = argumentFault(error instanceof Error ? error.message : String(error));
    return usage(fault.fact, fault.next === undefined ? {} : { next: fault.next });
  }
}

// parseArgs's four faults in the block's own words; any other message is passed on by its first sentence,
// since the usage contract is parseArgs's grammar.
function argumentFault(message: string): { fact: string; next?: string } {
  const missing = /^Option '(--[^ ']+)[^']*' argument missing/.exec(message);
  if (missing?.[1] !== undefined) return { fact: `${missing[1]} needs a value` };
  const dashed = /^Option '(--[^']+)' argument is ambiguous/.exec(message);
  if (dashed?.[1] !== undefined) {
    return {
      fact: `${dashed[1]} needs a value, the word after it is an option`,
      next: `pass a value that starts with a dash as ${dashed[1]}=<value>`,
    };
  }
  const unknown = /^Unknown option '(.+)'$/s.exec(message);
  if (unknown?.[1] !== undefined) return { fact: `unknown option: ${unknown[1]}` };
  const positional = /^Unexpected argument '(.+)'\. This command/s.exec(message);
  if (positional?.[1] !== undefined) return { fact: `unexpected argument: ${positional[1]}` };
  return { fact: message.split(". ")[0]?.replace(/\.$/, "") ?? message };
}

type Values = ReturnType<typeof parsed>["values"];

// The runtime hands this process its arguments and its cwd as strings, each byte it
// could not decode replaced by U+FFFD. A name holding that character is ambiguous
// between the name as spelled and a lossy reading of another, and a physical match or
// a ref lookup would then select the other, so every value is refused at the boundary.
function spellable(value: string, what: string): string {
  if (value.includes("\uFFFD"))
    usage(`${what} holds U+FFFD`, {
      detail: [
        "U+FFFD also stands for bytes the runtime could not decode, so the spelling is ambiguous",
      ],
      next: "give a spelling without it, a directory through a symbolic link with a plain name",
    });
  return value;
}

// --pushed judges the branch against its remote ref, so the mainline flags have
// nothing to say under it.
function parseProof(values: Values): Proof {
  if (values.pushed === true) {
    if (values["original-tip"] !== undefined)
      usage("--original-tip and --pushed do not combine", {
        detail: ["a pre-rebase tip is proven against the mainline, which --pushed never consults"],
      });
    if (values["landed-via"] !== undefined)
      usage("--landed-via and --pushed do not combine", {
        detail: ["a descendant is proven landed on the mainline, which --pushed never consults"],
      });
    if (values.mainline !== undefined)
      usage("--mainline and --pushed do not combine", {
        detail: ["--pushed judges the branch against its remote ref, never the mainline"],
      });
    return { kind: "pushed", remote: values.remote ?? null };
  }
  const mainline: RemoteBranch = {
    remote: values.remote ?? "origin",
    branch: values.mainline ?? "main",
  };
  if (values.branch === mainline.branch)
    usage(`--branch and --mainline are both ${values.branch}`, {
      detail: ["that would judge the mainline against itself, then delete it"],
    });
  return {
    kind: "landed",
    mainline,
    originalTip: values["original-tip"] ?? null,
    landedVia: values["landed-via"] ?? null,
  };
}

// The one place a form is chosen: exactly one of --branch and --worktree, and
// the proof flags only under --branch, so no later step asks which form it is in.
function parseTarget(values: Values): Target {
  if (values.branch !== undefined && values.worktree !== undefined)
    usage("--branch and --worktree are two forms of one command", { next: "pass one of them" });
  if (values.worktree !== undefined) {
    const branchOnly = {
      "--remote": values.remote,
      "--mainline": values.mainline,
      "--original-tip": values["original-tip"],
      "--landed-via": values["landed-via"],
      "--pushed": values.pushed,
    };
    const stray = Object.entries(branchOnly).find(([, value]) => value !== undefined)?.[0];
    if (stray !== undefined) usage(`${stray} applies to the --branch form only`);
    return { kind: "worktree", path: values.worktree };
  }
  if (values.branch === undefined) usage("--branch or --worktree is required");
  return { kind: "branch", name: values.branch, proof: parseProof(values) };
}

function parseOptions(argv: string[]): Options {
  // Help as the first argument answers before anything after it is parsed; later on the line,
  // the parser accepts it among the options.
  if (argv[0] === "--help" || argv[0] === "-h") {
    emit(1, USAGE);
    process.exit(0);
  }
  const { values, tokens } = parsed(argv);
  if (values.help === true) {
    emit(1, USAGE);
    process.exit(0);
  }
  // parseArgs takes "" as a value, and a later occurrence hides an earlier one; an unset
  // shell variable would name the cwd as the target.
  for (const token of tokens) {
    if (token.kind !== "option" || typeof token.value !== "string") continue;
    if (token.value === "") usage(`--${token.name} needs a value`);
    spellable(token.value, `--${token.name}`);
  }
  return {
    target: parseTarget(values),
    repoRoot:
      values["repo-root"] ?? spellable(process.cwd(), "the current directory as --repo-root"),
    wantWriterCheck: values["no-writer-check"] !== true,
    execute: values.execute === true,
  };
}

function requireWorkTree(root: string): void {
  // A bare repository, and a root inside a .git directory, answer "false" on a ZERO exit; the
  // answer is the stdout, and the second question tells the two apart.
  const inside = git(root, ["rev-parse", "--is-inside-work-tree", "--is-bare-repository"]);
  if (inside.status !== 0) broken(`${root} is not a git working tree`, { detail: [inside.err] });
  const [inWorkTree = "", bare = ""] = inside.text.trim().split("\n");
  if (inWorkTree === "true") return;
  const what = bare === "true" ? "a bare repository" : "inside a git directory";
  broken(`${root} is ${what}, a working tree is needed`, {
    next: "pass a working tree as --repo-root",
  });
}

// `root` honours --repo-root for every gate; the survivor is a directory this run
// can never remove, used only for the commands that outlive the removal.
function survivorFor(root: string, tree: Worktree | undefined, worktrees: Worktree[]): string {
  const mainWorktree = worktrees[0];
  if (mainWorktree === undefined) broken(`git worktree list reported no worktrees for ${root}`);
  // Physical: a root spelled through the tree (`<tree>/..`) stops resolving once the
  // tree is gone, and the survivor outlives the removal. A root this process cannot
  // resolve (a link to a directory whose name is not UTF-8) is no survivor: the
  // commands after the removal would run nowhere, so nothing is judged.
  const physical = physicalPath(root);
  if (physical.kind === "unresolved")
    broken(`${root} cannot be resolved to a physical path, ${physical.reason}`, {
      detail: ["the commands after the removal would run there, so nothing is judged"],
    });
  const survivor = physical.path;
  // A tree whose path does not resolve (gone, pruned) contains nothing, root included.
  if (tree === undefined || tree.isMain || containment(root, tree.path).kind !== "within")
    return survivor;
  step(
    "anchor",
    `--repo-root is inside the tree being removed, the removal and later steps run from ${mainWorktree.path}`,
  );
  return mainWorktree.path;
}

function findHolder(root: string, branchRef: string): Holding {
  // ALL holders: forced checkouts defeat git's one-branch-one-worktree guard.
  const worktrees = listWorktrees(root);
  const holders = worktrees.filter((tree) => holdsBranch(tree, branchRef));
  if (holders.length > 1)
    refuse(`${branchRef} is checked out in ${holders.length} worktrees at once`, {
      next: "release all but one, then rerun",
    });
  const holder = holders[0];
  return { holder, survivor: survivorFor(root, holder, worktrees) };
}

// The root as the filesystem spells it; requireWorkTree already proved it a checkout.
function physicalRoot(root: string): string {
  const at = physicalPath(root);
  if (at.kind !== "resolved") broken(`${root} cannot be resolved, ${at.reason}`);
  return at.path;
}

// Relative to --repo-root like a path after `git -C`, joined without normalising,
// then matched PHYSICALLY: a lexical `..` through a symlink or a missing directory
// would name another tree.
function findTree(root: string, path: string): { tree: Worktree; survivor: string } {
  const given = isAbsolute(path) ? path : `${root}${sep}${path}`;
  const physical = physicalPath(given);
  if (physical.kind === "unresolved" && physical.reason === NOT_UTF8)
    broken(`${given} resolves to a path that is not valid UTF-8`, {
      detail: ["this process cannot name it, so nothing is judged"],
    });
  // Only a path that is not there is "missing": one this process cannot reach (EACCES)
  // may well exist, and git's prune dry run lists such a tree as missing too.
  if (
    physical.kind === "unresolved" &&
    physical.reason !== "ENOENT" &&
    physical.reason !== "ENOTDIR"
  )
    broken(`${given} cannot be resolved, ${physical.reason}`, {
      detail: ["whether it exists is unknown, so nothing is judged and nothing should be pruned"],
    });
  // The registration first: a path git does not list is a mistake to refuse, not a
  // tree to prune. A path that resolves is matched physically; one that is missing
  // is matched as spelled (never collapsed: `..` through a missing directory names nothing).
  const worktrees = listWorktrees(root);
  // git lists registrations absolute, so a relative root is resolved before the
  // untouched target is appended for the as-spelled comparison.
  const spelled = isAbsolute(path) ? path : `${physicalRoot(root)}${sep}${path}`;
  const tree = worktrees.find((candidate) => {
    if (physical.kind !== "resolved") return candidate.path === spelled;
    const candidatePath = physicalPath(candidate.path);
    return candidatePath.kind === "resolved" && candidatePath.path === physical.path;
  });
  if (tree === undefined)
    refuse(`${given} is not a registered worktree of ${root}`, {
      detail: [
        "git worktree list names:",
        ...sublist(worktrees.map((candidate) => candidate.path)),
      ],
      next: "pass one of them",
    });
  if (physical.kind === "unresolved")
    broken(`${given} does not resolve to an existing directory, ${physical.reason}`, PRUNE_POINTER);
  return { tree, survivor: survivorFor(root, tree, worktrees) };
}

function requireHead(tree: Worktree): string {
  const head = tree.head;
  if (head === null || !COMMIT_ID.test(head))
    broken(`git worktree list reported no HEAD for ${tree.path}`, {
      detail: [`it printed ${head ?? "nothing"}`],
    });
  if (ZERO_HEAD.test(head))
    broken(`${tree.path} has an unborn HEAD, ${tree.branch ?? "detached"} holds no commit yet`, {
      detail: ["the gates have nothing to judge"],
    });
  return head;
}

const named = (refs: readonly string[]): string =>
  refs.slice(0, 3).join(", ") + (refs.length > 3 ? ", ..." : "");

function trackingNote(at: RemoteBranch, trackingBefore: string | null, reference: string): string {
  if (trackingBefore === null) return "no remote-tracking ref existed to compare";
  if (trackingBefore === reference) return "the remote-tracking ref was already current";
  return `the pre-fetch ${at.remote}/${at.branch} was stale at ${short(trackingBefore)}`;
}

// A remote-tracking ref is a CACHE: after a non-fast-forward rewrite it may still
// contain the branch. Read first only to show the operator; judged never.
function fetchReference(root: string, at: RemoteBranch, form: Proof["kind"]): string {
  const trackingBefore = resolveCommit(root, `refs/remotes/${at.remote}/${at.branch}`);
  const reference = fetchRemoteBranch(root, at, form);
  const note = trackingNote(at, trackingBefore, reference);
  step("fetch", `${at.remote}/${at.branch} is at ${short(reference)}, ${note}`);
  return reference;
}

function requireBranchTip(root: string, branchRef: string): string {
  const branchTip = resolveCommit(root, branchRef);
  if (branchTip === null)
    broken(`${branchRef} does not resolve to a commit`, {
      detail: ["an unanswered question, not a passed gate"],
    });
  // `update-ref -d` dereferences by default: deleting a symbolic refs/heads/topic
  // that points at main deletes MAIN while every gate passes (verified).
  const symbolic = git(root, ["symbolic-ref", "-q", "--", branchRef]);
  if (symbolic.status === 0)
    refuse(`${branchRef} is a symbolic ref to ${symbolic.text.trim()}`, {
      detail: ["deleting it would delete that target"],
      next: "resolve the symbolic ref, then rerun",
    });
  if (symbolic.status !== 1)
    broken(`git symbolic-ref could not say whether ${branchRef} is symbolic`, {
      detail: [symbolic.err],
    });
  step("branch", `${branchRef} is at ${short(branchTip)}`);
  return branchTip;
}

// The descendant --landed-via names, resolved here and proven landed by the three mainline
// gates alone, so a tip it contains is proven through it and never through a chain.
function landedVia(
  retiring: Retiring,
  proof: Proof & { kind: "landed" },
  reference: string,
): Via | null {
  const { root, shallow } = retiring;
  const given = proof.landedVia;
  if (given === null) return null;
  const commit = resolveRevisionCommit(root, given);
  if (commit === null)
    broken(`--landed-via ${given} does not resolve to a commit`, {
      next: "pass a commit this repository holds",
    });
  const via = { given, commit };
  step("landed", requireLanded(viaLanding({ root, shallow, at: proof.mainline, reference }, via)));
  return via;
}

function landedOriginalTip(
  retiring: Retiring,
  proof: Proof & { kind: "landed" },
  judged: { reference: string; branchTip: string; via: Via | null },
): string | null {
  const { root, shallow } = retiring;
  const { reference, branchTip, via } = judged;
  const given = proof.originalTip;
  if (given === null) return null;
  const originalTip = resolveRevisionCommit(root, given);
  if (originalTip === null)
    broken(`--original-tip ${given} does not resolve to a commit`, {
      next: "pass a commit this repository holds",
    });
  step(
    "landed",
    requireLanded({
      root,
      shallow,
      label: "the pre-rebase tip",
      subject: originalTip,
      at: proof.mainline,
      reference,
      next: originalTipNext(root, originalTip, branchTip),
      descendant: descendantOf(via),
    }),
  );
  return originalTip;
}

// Each proof returns what the destructive phase re-proves.
function proveLanded(retiring: Retiring, proof: Proof & { kind: "landed" }): Gates {
  const { root, branch, shallow, branchRef } = retiring;
  const reference = fetchReference(root, proof.mainline, "landed");
  const branchTip = requireBranchTip(root, branchRef);
  const via = landedVia(retiring, proof, reference);
  step(
    "landed",
    requireLanded({
      root,
      shallow,
      label: branch,
      subject: branchTip,
      at: proof.mainline,
      reference,
      next: UNLANDED_NEXT,
      descendant: descendantOf(via),
    }),
  );
  const originalTip = landedOriginalTip(retiring, proof, { reference, branchTip, via });
  return {
    ...retiring,
    branchTip,
    at: proof.mainline,
    reference,
    proven: { kind: "landed", originalTip, via },
  };
}

function provePushed(retiring: Retiring, proof: Proof & { kind: "pushed" }): Gates {
  const { root, branch, shallow, branchRef } = retiring;
  // The local listing first, override or not: it is also where an unknown branch stops.
  const pushedTo = pushRemoteOf(root, branch);
  const at: RemoteBranch = { remote: proof.remote ?? pushedTo, branch };
  const reference = fetchReference(root, at, "pushed");
  const branchTip = requireBranchTip(root, branchRef);
  step(
    "pushed",
    requirePushed({ root, shallow, label: branch, subject: branchTip, at, reference }),
  );
  return { ...retiring, branchTip, at, reference, proven: { kind: "pushed" } };
}

// The last line names the proof: a skim of exit 0 must not read a pushed branch as landed.
function verdict(gates: Gates): string {
  const { branch, branchTip, at, proven } = gates;
  const tip = short(branchTip);
  if (proven.kind === "landed") {
    return closing("ok", `${branch} retired at ${tip}, it landed on ${at.remote}/${at.branch}`);
  }
  return closing("ok", `${branch} retired at ${tip}, ${at.remote}/${at.branch} holds it`);
}

function removeTree(survivor: string, path: string): void {
  // git's own cleanliness check runs under the capture's switches: a file written
  // between the capture and here must stop it, whatever status.showUntrackedFiles,
  // core.fsmonitor, or core.ignoreCase would hide from it. It reads case-sensitively
  // and skips flagged entries: what only the capture sees was measured again as the
  // last reads before this call, and after them only this check stands.
  const removed = git(
    survivor,
    [...REMOVE_SAFETY, "worktree", "remove", "--", path],
    FETCH_TIMEOUT_MS,
  );
  if (removed.status !== 0) broken(`git worktree remove ${path} failed`, { detail: [removed.err] });
  // The postcondition, checked rather than inferred from the exit code: the path must
  // be gone (ENOENT), not merely out of reach.
  const left = physicalPath(path);
  if (left.kind === "resolved")
    broken(`git worktree remove reported success but ${path} still exists`);
  if (left.reason !== "ENOENT" && left.reason !== "ENOTDIR")
    broken(`git worktree remove reported success but whether ${path} is gone cannot be confirmed`, {
      detail: [left.reason],
    });
  if (listWorktrees(survivor).some((tree) => tree.path === path))
    broken(`git worktree remove reported success but ${path} is still registered`);
  step("worktree", `removed ${path}`);
}

function deletePinned(gates: Gates, survivor: string): void {
  const { branchRef, branchTip } = gates;
  // Pinned to the judged sha: `branch -D` deletes whatever the name points at now;
  // this refuses a push that landed between the gate and the deletion. --no-deref:
  // a ref that turned symbolic since the check can only delete ITSELF.
  const deleted = git(survivor, [
    "update-ref",
    "-d",
    "--no-deref",
    "--end-of-options",
    branchRef,
    branchTip,
  ]);
  if (deleted.status !== 0) {
    const nowAt = resolveRef(survivor, branchRef);
    if (nowAt.kind === "broken")
      broken(`${branchRef} could not be deleted, and could not be re-read`, {
        detail: [deleted.err, nowAt.reason],
      });
    if (nowAt.kind === "resolved" && nowAt.sha === branchTip)
      broken(`${branchRef} is still at the verified ${short(branchTip)}, but the deletion failed`, {
        detail: [deleted.err, "the lease held, the write did not"],
      });
    const now = nowAt.kind === "absent" ? "the ref is gone" : `it is now at ${short(nowAt.sha)}`;
    refuse(`${branchRef} was not deleted, it is no longer at the verified ${short(branchTip)}`, {
      detail: [now, "something landed between the gate and the deletion"],
      next: "rerun",
    });
  }
  // The postcondition, checked rather than inferred: only ABSENT confirms it.
  const afterDelete = resolveRef(survivor, branchRef);
  if (afterDelete.kind === "broken")
    broken(`update-ref reported success but ${branchRef} could not be re-read to confirm it`, {
      detail: [afterDelete.reason],
    });
  if (afterDelete.kind === "resolved")
    broken(
      `update-ref reported success but ${branchRef} still resolves to ${short(afterDelete.sha)}`,
    );
}

function retireBranch(options: Options, target: Target & { kind: "branch" }): void {
  const root = options.repoRoot;
  const { name, proof } = target;
  const branchRef = `refs/heads/${name}`;
  const { holder, survivor } = findHolder(root, branchRef);
  const retiring: Retiring = { root, branch: name, shallow: isShallow(root), branchRef };
  armTeardown(survivor);

  const gates =
    proof.kind === "landed" ? proveLanded(retiring, proof) : provePushed(retiring, proof);
  const { branchTip } = gates;
  const removal: Removal | null =
    holder === undefined
      ? null
      : {
          root,
          survivor,
          tree: holder,
          pin: { kind: "branch", name, ref: branchRef, tip: branchTip },
          wantWriterCheck: options.wantWriterCheck,
        };

  if (removal === null) {
    step("worktree", `no worktree holds ${branchRef}`);
    const stashes = stashesOnBranch(root, name, branchTip);
    if (stashes.length > 0)
      refuse(`${name} has unfinished stashed work`, {
        detail: stashes,
        next: "pop or drop each stash, then rerun",
      });
  } else {
    judgeWorktree(removal, "first");
    step("worktree", cleanVerdict(removal.tree.path, options.wantWriterCheck));
    if (!options.execute) step("worktree", `would remove ${removal.tree.path}`);
  }

  if (!options.execute) {
    step("delete", `would delete ${branchRef} at ${short(branchTip)}`);
    runTeardown();
    const removes = removal === null ? "" : `remove ${removal.tree.path} and `;
    emit(
      1,
      closing("ok", `every gate passed for ${name}, nothing was destroyed`, {
        next: `add --execute to ${removes}delete ${branchRef}`,
      }),
    );
    return;
  }
  // Every network read and content gate runs BEFORE the removal; between the
  // removal and the pinned deletion only the holder re-scan and the lease refuse.
  reverify(gates);
  if (removal !== null) {
    judgeWorktree(removal, "final");
    // Removal BEFORE deletion: `worktree remove` refuses a tree whose branch ref
    // is gone (HEAD stops resolving, every file reads as untracked).
    removeTree(survivor, removal.tree.path);
  }
  const holdersNow = listWorktrees(survivor).filter((tree) => holdsBranch(tree, branchRef));
  if (holdersNow.length > 0)
    refuse(`${branchRef} acquired a worktree while the gates ran`, {
      detail: holdersNow.map((tree) => tree.path),
      next: "rerun",
    });
  deletePinned(gates, survivor);
  step("delete", `deleted ${branchRef}, it was at ${short(branchTip)}`);
  runTeardown();
  emit(1, verdict(gates));
}

// No fetch sits between this judgement and the removal, so one pass is the final one.
function removeWorktree(options: Options, path: string): void {
  const root = options.repoRoot;
  const { tree, survivor } = findTree(root, path);
  const head = requireHead(tree);
  if (tree.branch === null) step("worktree", `${tree.path} is detached at ${short(head)}`);
  else {
    // Only a branch is a ref of the shared store; HEAD symbolic to a per-worktree ref dies with it.
    const stays = tree.branch.startsWith("refs/heads/") ? ", the branch stays" : "";
    step("worktree", `${tree.path} holds ${tree.branch} at ${short(head)}${stays}`);
  }

  // Read from the survivor, never from inside the tree: a ref that lives only
  // there (refs/worktree/*, or a branch symbolic to one) dies with it and anchors nothing.
  const reachedFrom = refsContaining(survivor, head).map((ref) => ref.name);
  if (reachedFrom.length > 0)
    step("head", `${short(head)} is reachable from ${named(reachedFrom)}`);
  const removal: Removal = {
    root,
    survivor,
    tree,
    pin: { kind: "head", sha: head },
    wantWriterCheck: options.wantWriterCheck,
  };
  const anchors = judgeWorktree(removal, "first");
  // The opening read preceded the writer probe; the verdict rests on the judge's anchors.
  if (anchors.join(",") !== reachedFrom.join(","))
    step(
      "head",
      `${short(head)} is now reachable from ${named(anchors)}, it was ${reachedFrom.length > 0 ? `reachable from ${named(reachedFrom)}` : "unanchored"}`,
    );
  step("worktree", cleanVerdict(tree.path, options.wantWriterCheck));

  if (!options.execute) {
    step("worktree", `would remove ${tree.path}`);
    emit(
      1,
      closing("ok", `every gate passed for ${tree.path}, nothing was destroyed`, {
        next: "add --execute to remove it",
      }),
    );
    return;
  }
  removeTree(survivor, tree.path);
  emit(
    1,
    closing(
      "ok",
      `removed ${tree.path}, its HEAD ${short(head)} stays reachable from ${named(anchors)}`,
    ),
  );
}

function retire(options: Options): void {
  requireWorkTree(options.repoRoot);
  const { target } = options;
  if (target.kind === "branch") retireBranch(options, target);
  else removeWorktree(options, target.path);
}

retire(parseOptions(process.argv.slice(2)));
