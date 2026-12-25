// The shapes every stage of the sweep hands on: what was closed upstream, how it closed, where the
// fix ships, where it is traced in our own code, and what a repository pins. Kept in one module so
// the collectors, the printers, and the tests read one definition.

/** One closed pull request or issue of ours in a repository we do not own. */
export interface Item {
  /** A pull request or an issue; the view and the close reason differ by it. */
  readonly kind: "pr" | "issue";

  /** The repository, as `owner/repo`. */
  readonly repo: string;

  /** The item's number in that repository. */
  readonly number: number;

  /** The title, as the search returned it. */
  readonly title: string;

  /** The item's page on GitHub. */
  readonly url: string;

  /** When it closed, as GitHub records it. */
  readonly closedAt: string;

  /** Read again from the watermark's waiting list, whatever the window. */
  readonly carried: boolean;
}

/** A merge, as the repository recorded it. */
export interface Merge {
  readonly mergedAt: string;
  readonly sha: string;
  readonly base: string;
}

/** A pull request GitHub names as closing an issue, and what its view said. */
export interface ClosingPr {
  readonly repo: string;
  readonly number: number;
  readonly url: string;
  readonly state:
    | { readonly kind: "merged"; readonly merge: Merge | null }
    | { readonly kind: "unmerged" }
    | { readonly kind: "unreadable"; readonly why: string };
}

/**
 * Why an item is closed, read from the pull request or the issue and its timeline. A merge is null
 * when GitHub named none for a merged pull request; references are null when the timeline failed;
 * `reopened` is an item open again since the search found it closed.
 */
export type CloseReason =
  | { readonly kind: "merged"; readonly merge: Merge | null }
  | { readonly kind: "closed"; readonly by: string | null; readonly references: readonly string[] }
  | { readonly kind: "completed"; readonly closingPrs: readonly ClosingPr[] }
  | { readonly kind: "not planned" | "duplicate"; readonly references: readonly string[] | null }
  | { readonly kind: "reopened" }
  | { readonly kind: "unreadable"; readonly why: string };

/** How a release holds a merge: GitHub's compare contains it, or only the release notes name the pull request. */
export type ShipHow = "contains" | "notes";

/** Where a merge ships: a release that holds it, a pre-release alone, nothing yet, or no answer. */
export type Ship =
  | {
      readonly kind: "released";
      readonly tag: string;
      readonly publishedAt: string;
      readonly how: ShipHow;
    }
  | {
      readonly kind: "pre-release only";
      readonly tag: string;
      readonly publishedAt: string;
      readonly how: ShipHow;
    }
  | { readonly kind: "unreleased"; readonly base: string; readonly compared: readonly string[] }
  | { readonly kind: "no releases"; readonly base: string }
  | { readonly kind: "blind"; readonly why: string };

/** A line of our own code or text that names an item. */
export interface Trace {
  readonly where: string;
  readonly line: number;
  readonly text: string;
}

/** A file of one of our repositories that code search found naming an item. */
export interface CodeHit {
  readonly repo: string;
  readonly path: string;
}

/** One item with every reading taken for it. */
export interface ItemReport {
  /** The closed pull request or issue. */
  readonly item: Item;

  /** Why it closed. */
  readonly reason: CloseReason;

  /** Where its fix ships, or null when nothing merged. */
  readonly ship: Ship | null;

  /** Files of the account's repositories that name it, or null when code search did not answer. */
  readonly code: readonly CodeHit[] | null;

  /** Lines of the `--trace` trees that name the item, or null when no tree was given. */
  readonly local: readonly Trace[] | null;
}

/** One branch of a fork against its upstream counterpart. */
export interface ForkBranch {
  /** The branch's name in the fork. */
  readonly name: string;

  /** Commits the branch holds that its upstream counterpart lacks; null when the compare could not be read. */
  readonly aheadBy: number | null;

  /** The upstream branch compared against, or why the compare could not be read. */
  readonly note: string | null;
}

/** One fork of the account, branch by branch. */
export interface ForkReport {
  /** The fork, as `owner/repo`. */
  readonly fork: string;

  /** The repository it was forked from, or null when the parent was not readable. */
  readonly upstream: string | null;

  /** The upstream's default branch: the compare base for a branch with no upstream namesake. */
  readonly upstreamDefault: string | null;

  /** The fork's own default branch, which stays whatever its reading. */
  readonly forkDefault: string | null;

  /** `passed`, or `failed` with why, in which case no branch reading is evidence. */
  readonly control: string;

  /** `all`, `first 100` for a fork with more branches than one read lists, or `unread`. */
  readonly branchesRead: string;

  /** Each branch read, against its upstream counterpart. */
  readonly branches: readonly ForkBranch[];
}

/** The `upstream` command's whole reading. */
export interface UpstreamDocument {
  /** The window's start. */
  readonly since: string;

  /** The window's end when `--until` gave one, the value the next mark then takes, else null. */
  readonly until: string | null;

  /** The `--trace` trees the run read, resolved, carried onto the halves of a cut window. */
  readonly trace: readonly string[];

  /** Whether a pre-release counted as shipping a fix, carried onto the halves of a cut window. */
  readonly preRelease: boolean;

  /** When the run started, the value the next mark takes once a window with no end is read whole. */
  readonly start: string;

  /** Whether a search hit its cap: the window may hold items the run did not read, so it is split, not marked. */
  readonly cut: boolean;

  /** The control behind the window: what read, or why an empty window is evidence. */
  readonly control: string;

  /** Every item in the window and every carried item, with its readings. */
  readonly items: readonly ItemReport[];

  /** Every live fork of the account, or null when the fork list could not be read. */
  readonly forks: readonly ForkReport[] | null;

  /** Every read that could not be taken. */
  readonly blind: readonly string[];
}

/** One thing a repository pins: a platform, a dependency, a flake input, an image, a declared wrap. */
export interface Pin {
  /** What the pin is: the pin's line names it, and the patch-gap cut reads it. */
  readonly kind: "engine" | "dependency" | "flake input" | "image" | "wrap" | "platform";

  /** `owner/repo` on GitHub, `npm:<name>`, or `pypi:<name>`. */
  readonly upstream: string;

  /** The version, tag, range, or commit the repository names. */
  readonly pinned: string;

  /** The file the pin was read from. */
  readonly where: string;

  /** The branch a flake input follows, when it names one. */
  readonly ref?: string;
}

/** The gap from the pin to the latest: a version step, or `newer` where only commits compare. */
export type Gap = "major" | "minor" | "patch" | "same" | "ahead" | "newer" | "unknown";

/** One pin against its latest. */
export interface PinReport {
  readonly pin: Pin;
  readonly latest: string | null;
  readonly publishedAt: string | null;
  readonly gap: Gap;
  readonly notes: string | null;
}

/** An upstream item a comment in the repository names, with the state the item has today; a closed pull request says merged or not merged. */
export interface CommentReport {
  readonly repo: string;
  readonly number: number;
  readonly url: string;
  readonly where: string;
  readonly state: "open" | "closed" | "unreadable";
  readonly closedAt: string | null;
  readonly stateReason: string | null;
}

/** The `repo` command's whole reading. */
export interface RepoDocument {
  readonly root: string;
  readonly pins: readonly PinReport[];
  readonly patchGaps: number;
  readonly comments: readonly CommentReport[];
  readonly scanned: number;
  readonly blind: readonly string[];
}
