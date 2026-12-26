#!/usr/bin/env bun
/**
 * Launch a read-only cross-model reviewer and print its verdict as one JSON report.
 * Each reviewer CLI has a trap the launch retires; the usage text is USAGE in usage.mts.
 *
 *   prompt through a shell       -> backticks and $(...) expand: spawn from an argv array
 *   stdin left open              -> a CLI reviewer blocks forever: 'ignore' for copilot, the protocol for an adapter
 *   a reviewer narrates first    -> an empty verdict reads as clean: a tool call must precede it
 *   a reviewer asks to write     -> the review refuses, the adapter ends the turn: the refusal is the failure's reason
 *   a refused read went on       -> claude's turn ran on and the read counted at its announcement: a read counts once completed unrefused
 *   a named page went unread     -> the criteria rode in unapplied: each page's section lines must appear in a counted read's output first
 *   predictable prompt path      -> one agent overwrites another's: prepare mints a private dir
 *   prompt dir outlives launch   -> launched prompt dirs piled up under tmp: the launch removes the one it accepted once read, prepare and a launch sweep minted ones past an hour, never the launch's own
 *   shared tmp dir               -> captures pile up: rubber-duck-* dirs older than 24 h are purged, and past 100 finished reviews the oldest go too
 *   bwrap denied in a container  -> codex's sandbox cannot start: review an unsandboxed snapshot copy
 *   cp -a of the checkout        -> venvs and nested worktrees weigh gigabytes: snapshot HEAD, the refs, the index
 *   codex reconnects mid-stream  -> an error event precedes the verdict: only a verdict-less capture fails
 *   the stream goes silent       -> a stuck child held one run for hours: --stall kills the reviewer's process group
 *   criteria pasted by hand      -> thirty rounds passed what the house rules forbid: the launcher names this collection's pages
 *   the bundle runs from .build/ -> paths off import.meta would miss scripts/: the skill root is two levels up either way
 *   the probe found its own codex -> PATH's codex answered for the one the adapter runs: the probe goes through codex-acp cli
 *   a fact lives on a provider's page -> review rounds passed a header-case bug: every codex launch asks for its live web search, --network opens its shell
 *   codex trusts the copy's directory -> one trust table per review piled up in config.toml: the launcher removes its own on exit
 *   the template denies the shell network -> a codex with no web search tool never asks for it in the copy: the copy-mode prompt says how, by why the copy was taken
 *   a named page outside the checkout -> copilot and claude could not read it unasked: each page's skill dir joins their readable dirs
 */

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { removeTree } from "./copy-mode.mts";
import type { CompanionPage } from "./criteria.mts";
import type { Launch, Reviewer, Rules } from "./launch.mts";
import type { Scratch } from "./scratch.mts";
import { reportUsage, SilentExit, USAGE, usageError } from "./usage.mts";
import type { Tool } from "./verdict.mts";

if (import.meta.main && (process.argv[2] === "--help" || process.argv[2] === "-h")) {
  process.stdout.write(`${USAGE}\n`);
  process.exit(0);
}

// --- Self-build: as source, bundle into <skill>/.build/ and run it; as the bundle, do nothing.
// template/scripts/self-build.mts owns this block; the smoke test keeps every copy identical.

function bundleFingerprint(scripts: string, manifest: string): string {
  // What the build reads, by relative path and bytes: every script and the manifest. The names
  // are the same read from the skill and read from a scratch copy of it.
  const inputs = readdirSync(scripts, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".mts"))
    .sort()
    .map((name): [string, string] => [join("scripts", name), join(scripts, name)]);
  inputs.push(["package.json", manifest]);
  const hash = createHash("sha256");
  for (const [name, path] of inputs) {
    hash.update(name).update("\0").update(readFileSync(path)).update("\0");
  }
  return hash.digest("hex").slice(0, 12);
}

function buildPaths(source: string) {
  // An entry may sit below scripts/: the skill root is the parent of the scripts/ with the
  // manifest beside it. Every ancestor of a running script is a directory, so ENOENT is the one
  // absence. A manifest that cannot be read (EACCES, ELOOP) is thrown, never walked past.
  let scripts = dirname(source);
  while (
    basename(scripts) !== "scripts" ||
    statSync(join(dirname(scripts), "package.json"), { throwIfNoEntry: false }) === undefined
  ) {
    if (dirname(scripts) === scripts) {
      console.error(`broken: no scripts/ directory with a package.json beside it above ${source}`);
      console.error("next: reinstall the skill");
      process.exit(2);
    }
    scripts = dirname(scripts);
  }
  const skill = dirname(scripts);
  // The bundle is named by the fingerprint of its inputs, so an edit builds a new file beside the
  // old one and a published bundle is never replaced.
  const stem = join(skill, ".build", relative(scripts, source).replace(/\.mts$/, "."));
  const fingerprint = bundleFingerprint(scripts, join(skill, "package.json"));
  return { scripts, skill, stem, built: `${stem}${fingerprint}.js` };
}

/** Runs bun with `args`: null once it exits 0, else the broken block's detail lines and next step. */
function bunFailure(args: string[]): { detail: string[]; next: string } | null {
  const step = spawnSync("bun", args, { stdio: ["ignore", "ignore", "pipe"] });
  if (step.error !== undefined) {
    return { detail: [`bun could not run, ${step.error.message}`], next: "put bun on PATH" };
  }
  if (step.status === 0) return null;
  const words = step.stderr.toString().trimEnd();
  const ended =
    step.status === null
      ? `bun ${args[0]} was killed by ${step.signal ?? "a signal"}`
      : `bun ${args[0]} exited ${step.status}`;
  return {
    detail: [ended, ...words.split("\n").filter(Boolean)],
    next: "fix what bun names, then rerun",
  };
}

function touched(built: string): boolean {
  // A start is a touch, so a bundle's age counts from its last use. ENOENT is the one absence.
  try {
    const now = new Date();
    utimesSync(built, now, now);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return false;
  }
}

function publish(bundle: string, built: string): void {
  // One link, which fails once another run has published this fingerprint: that bundle may be
  // starting, so it stays, and this start is a use of it like any other. One pruned between the
  // two calls gives way to the link.
  try {
    linkSync(bundle, built);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (!touched(built)) publish(bundle, built);
  }
}

function build(source: string, scripts: string, skill: string, stem: string): string | null {
  // bun build resolves installed packages only, from a node_modules beside the entry, and two
  // first runs at once must never share one: each build gets its own scratch under .build/.
  mkdirSync(join(skill, ".build"), { recursive: true });
  const scratch = mkdtempSync(join(skill, ".build", "scratch-"));
  try {
    cpSync(scripts, join(scratch, "scripts"), { recursive: true });
    copyFileSync(join(skill, "package.json"), join(scratch, "package.json"));
    // The name comes from the copy the build reads, so an edit landing between the lookup and
    // the copy still publishes the bundle under the fingerprint of what is in it.
    const fingerprint = bundleFingerprint(join(scratch, "scripts"), join(scratch, "package.json"));
    const built = `${stem}${fingerprint}.js`;
    const entry = join(scratch, "scripts", relative(scripts, source));
    const bundle = join(scratch, "bundle.js");
    const failed =
      bunFailure(["install", "--production", "--no-save", "--cwd", scratch]) ??
      bunFailure(["build", entry, "--target", "bun", "--outfile", bundle]);
    if (failed !== null) {
      console.error("broken: the skill's bundle did not build");
      for (const line of failed.detail) console.error(`  ${line}`);
      console.error(`next: ${failed.next}`);
      return null;
    }
    mkdirSync(dirname(built), { recursive: true });
    publish(bundle, built);
    return built;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function pruneBundles(stem: string, built: string): void {
  // A bundle of another fingerprint is one an edit left behind. One no run has started for an
  // hour goes, and never by the run that built the current one.
  const name = basename(stem);
  for (const entry of readdirSync(dirname(stem))) {
    const path = join(dirname(stem), entry);
    const sibling = entry.startsWith(name) && /^[0-9a-f]{12}\.js$/.test(entry.slice(name.length));
    if (!sibling || path === built) continue;
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat !== undefined && Date.now() - stat.mtimeMs > 3_600_000) rmSync(path, { force: true });
  }
}

function ensureBuilt(source: string): Promise<boolean> {
  if (!source.endsWith(".mts")) return Promise.resolve(false);
  const paths = buildPaths(source);
  let built = paths.built;
  if (touched(built)) {
    pruneBundles(paths.stem, built);
  } else {
    const published = build(source, paths.scripts, paths.skill, paths.stem);
    if (published === null) process.exit(2);
    built = published;
  }
  // The bundle runs on this process's stdio, and a signal to this process goes on to it; this
  // process then ends as the bundle did, by its status, or by the same signal once the forwarding
  // is off and the signal's default is back.
  const run = spawn("bun", [built, ...process.argv.slice(2)], { stdio: "inherit" });
  const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
  const forward = (signal: NodeJS.Signals) => {
    run.kill(signal);
  };
  for (const signal of signals) process.on(signal, forward);
  return new Promise((resolve) => {
    const settle = (status: number | null, signal: NodeJS.Signals | null) => {
      for (const name of signals) process.off(name, forward);
      if (signal !== null) {
        process.kill(process.pid, signal);
        return;
      }
      process.exitCode = status ?? 1;
      resolve(true);
    };
    run.on("exit", settle);
    // A bundle that never started (no bun on PATH) emits error and no exit: that is the run's
    // failure.
    run.on("error", (error) => {
      console.error(`broken: the bundle did not start, ${error.message}`);
      console.error("next: put bun on PATH");
      settle(1, null);
    });
  });
}

// Only the command builds; a test or a sibling importing this file must not.
if (import.meta.main && (await ensureBuilt(import.meta.path))) process.exit();

// Loaded below the guard: a static import is hoisted above it and would resolve on the source path.

// The companion block and the selection, and the refusal the catch at the end reports as a usage error.
const { CriteriaError, companionBlock, noneNotice, selectCriteria } = await import(
  "./criteria.mts"
);

// The plan, the kill forwarding, codex's config, the prompt and delivery the reviewer gets, and the run.
const {
  binaryMissing,
  codexConfig,
  deliveryFor,
  forwardSignals,
  planLaunch,
  reviewPrompt,
  runReviewer,
  stepLine,
} = await import("./launch.mts");

// The verdict report and the failure block, from a foreground run or from a recorded one.
const {
  STALL_STATUS,
  extractAfterWait,
  extractRecorded,
  failureReason,
  reportVerdict,
  reviewFailed,
  spawnFailure,
} = await import("./report.mts");

// The minted prompt dir and its sweep, the capture dir and its launch record.
const {
  SCRATCH_PREFIX,
  consumeMintedPrompt,
  ownPromptDir,
  preparePrompt,
  purgeStaleScratch,
  readPrompt,
  recordStatus,
  recordedLaunch,
  scratchPaths,
} = await import("./scratch.mts");

// The verdict read from a capture, and the guards on a tool name, a record, and a missing binary.
const { extractVerdict, isEnoent, isRecord, isTool } = await import("./verdict.mts");

/** How long `--extract --wait` polls before it gives up, unless `--timeout` says otherwise. */
const DEFAULT_WAIT_TIMEOUT_SECONDS = 3600;

/** How long the stream may stay silent before the reviewer is killed, unless `--stall` says otherwise. */
const DEFAULT_STALL_SECONDS = 900;

/** The shape of a seconds argument: whole and positive. */
const WHOLE_SECONDS = /^[1-9][0-9]*$/;

/** The longest delay a timer takes, a 32-bit count of milliseconds; past it the timer fires at once. */
const MAX_TIMER_SECONDS = 2147483;

/** Every flag of both forms, parsed together so a flag of the other form is refused by name, never as unknown. */
const FLAGS = {
  background: { type: "boolean" },
  capture: { type: "string" },
  network: { type: "boolean" },
  stall: { type: "string" },
  criteria: { type: "string" },
  wait: { type: "boolean" },
  timeout: { type: "string" },
} as const;

/** The flags a launch takes. */
const LAUNCH_FLAGS = ["background", "capture", "network", "stall", "criteria"] as const;

/** The flags `--extract` takes. */
const EXTRACT_FLAGS = ["wait", "timeout"] as const;

/** The `criteria` subcommand: the same block for a review run through a dedicated tool, which the
 * launcher never sees, so that path cannot omit the companion criteria either. Its closing block on
 * stderr counts the pages, or says why there are none. */
function printCriteria(args: string[]): void {
  let spec: string | null = null;
  if (args.length === 2 && args[0] === "--criteria") spec = args[1] ?? null;
  else if (args.length !== 0)
    usageError("criteria takes at most --criteria <name>[,<name>] or none");
  const { criteria, none } = selectCriteria(spec);
  process.stdout.write(companionBlock(criteria));
  const pages = criteria.length === 1 ? "1 companion page" : `${criteria.length} companion pages`;
  process.stderr.write(`ok: ${criteria.length === 0 ? "no companion criteria" : pages}\n`);
  if (none !== null) process.stderr.write(`  ${none}\n`);
}

function runForeground(
  reviewer: Reviewer,
  scratch: Scratch,
  rules: Rules,
): ReturnType<typeof spawn> | null {
  const { tool, launch } = reviewer;
  return runReviewer(reviewer, scratch, rules, {
    onLife: () => process.stderr.write(`${stepLine("stream", "alive")}\n`),
    onSpawnError: (error) => {
      // Nothing was captured; a retained empty scratch dir would be noise.
      removeTree(scratch.dir, (line) => process.stderr.write(`${line}\n`));
      if (isEnoent(error)) {
        process.stderr.write(binaryMissing(tool));
        process.exitCode = 2;
        return;
      }
      process.stderr.write(reviewFailed(spawnFailure(error)));
      process.exitCode = 1;
    },
    onDone: (status) => {
      const killed = status === "signal" || STALL_STATUS.test(status);
      process.stderr.write(`${stepLine("reviewer", killed ? "killed" : `exited ${status}`)}\n`);
      let extraction = extractVerdict(tool, readFileSync(scratch.outFile, "utf-8"), rules.criteria);
      if (STALL_STATUS.test(status) || (status !== "0" && extraction.ok)) {
        const fact = failureReason(status, `reviewer status: ${status}`);
        extraction = { ok: false, reason: `${fact}\nstderr kept at ${scratch.errFile}` };
      }
      // The capture stays on success too: the printed report names it, so a
      // surprising verdict can be traced to the exact reviewer message.
      reportVerdict(
        extraction,
        scratch.outFile,
        launch.sandbox === "copy" ? "copy" : undefined,
        rules.criteria,
      );
    },
  });
}

/** Detached monitor: capture the stream and record the exit status, silently. */
function runCapture(
  reviewer: Reviewer,
  scratch: Scratch,
  rules: Rules,
): ReturnType<typeof spawn> | null {
  return runReviewer(reviewer, scratch, rules, {
    onSpawnError: (error) => {
      recordStatus(scratch, reviewer.tool, {
        criteria: rules.criteria,
        status: isEnoent(error) ? "not-found" : spawnFailure(error),
      });
    },
    onDone: () => {},
  });
}

function runBackground(
  tool: Tool,
  launch: Launch,
  prompt: string,
  rules: Rules,
  options: LaunchOptions,
): void {
  const scratch = scratchPaths(mkdtempSync(join(tmpdir(), SCRATCH_PREFIX)), tool);
  // Snapshot the prompt: the minted file is already gone, so the detached
  // monitor reads a copy the launch owns.
  const promptSnapshot = join(scratch.dir, "prompt.txt");
  writeFileSync(promptSnapshot, prompt);
  // The launch record is what lets the monitor's --capture prove its
  // provenance (and what --extract reads while the run is still pending).
  recordStatus(scratch, tool, {
    criteria: rules.criteria,
    sandbox: launch.sandbox === "copy" ? "copy" : undefined,
  });
  // The monitor re-reads the snapshot and the pages this record names, and plans the launch itself, so it takes
  // the same selection and the same confinement.
  const monitorArgs = [
    fileURLToPath(import.meta.url),
    tool,
    promptSnapshot,
    "--capture",
    scratch.dir,
    "--stall",
    String(rules.stallSeconds),
  ];
  if (options.network) monitorArgs.push("--network");
  const monitor = spawn(process.execPath, monitorArgs, { detached: true, stdio: "ignore" });
  monitor.on("error", (error) => {
    process.stderr.write(reviewFailed(`failed to detach monitor: ${String(error)}`));
    process.exitCode = 1;
  });
  monitor.on("spawn", () => {
    monitor.unref();
    process.stdout.write(`output-file: ${scratch.outFile}\npid: ${monitor.pid}\n`);
  });
}

/** A whole number of seconds up to MAX_TIMER_SECONDS: a timer's delay is a 32-bit count of milliseconds, and
 * past it the timer fires at once. */
function secondsArg(flag: string, value: string | undefined): number {
  if (value === undefined || !WHOLE_SECONDS.test(value) || Number(value) > MAX_TIMER_SECONDS) {
    usageError(`${flag} requires a whole number of seconds, 1 to ${MAX_TIMER_SECONDS}`);
  }
  return Number(value);
}

type FlagForm = "launch" | "extract";

/** The other form's flags, which this form refuses by name. */
function foreignFlags(form: FlagForm): readonly (keyof typeof FLAGS)[] {
  return form === "launch" ? EXTRACT_FLAGS : LAUNCH_FLAGS;
}

function refuseForeignFlag(flag: string, form: FlagForm): never {
  const belongsTo = form === "launch" ? "--extract" : "a launch";
  return usageError(`--${flag} applies only to ${belongsTo}`);
}

/** node's refusal of the argv as this tool's own usage error, which the tests pin, with the flag read out of
 * node's message. A refusal of another kind is rethrown. */
function refuseArgv(error: unknown, form: FlagForm): never {
  const message = isRecord(error) ? String(error.message) : String(error);
  const flag = /'(-[^ ']+)/.exec(message)?.[1] ?? "";
  const code = isRecord(error) ? error.code : undefined;
  if (code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") usageError(`unknown flag: ${flag}`);
  if (code !== "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") throw error;

  const name = flag.slice(2);
  if (foreignFlags(form).some((foreign) => foreign === name)) refuseForeignFlag(name, form);
  if (flag === "--capture") usageError("--capture requires a directory");
  if (flag === "--criteria") usageError("--criteria requires <name>[,<name>] or none");
  if (flag === "--timeout" || flag === "--stall") secondsArg(flag, undefined);
  usageError(message);
}

/** The flags of one form, parsed by node over FLAGS, which holds both forms: a flag of the other form is
 * refused by name, never as unknown. */
function parseFlags(args: string[], form: FlagForm) {
  let parsed: ReturnType<typeof parseArgs<{ options: typeof FLAGS; allowPositionals: true }>>;
  try {
    parsed = parseArgs({ args, options: FLAGS, allowPositionals: true, strict: true });
  } catch (error) {
    refuseArgv(error, form);
  }

  for (const flag of foreignFlags(form)) {
    if (parsed.values[flag] !== undefined) refuseForeignFlag(flag, form);
  }
  return parsed;
}

/** The `--extract` form: the recorded verdict of a capture, after a wait for it under `--wait`. */
function extractCommand(tool: Tool, args: string[]): void {
  const { values, positionals } = parseFlags(args, "extract");
  const wait = values.wait === true;
  const timeoutSeconds =
    values.timeout === undefined ? null : secondsArg("--timeout", values.timeout);
  if (timeoutSeconds !== null && !wait) usageError("--timeout applies only to --extract --wait");

  const outputFile = positionals[0];
  if (outputFile === undefined || positionals.length !== 1) {
    usageError("--extract takes exactly one <output-file>");
  }
  if (wait) extractAfterWait(tool, outputFile, timeoutSeconds ?? DEFAULT_WAIT_TIMEOUT_SECONDS);
  else extractRecorded(tool, outputFile);
}

interface LaunchOptions {
  background: boolean;
  captureDir: string | null;
  network: boolean;
  stallSeconds: number;
  criteriaSpec: string | null;
  promptFile: string;
}

function launchOptions(args: string[]): LaunchOptions {
  const { values, positionals } = parseFlags(args, "launch");
  const background = values.background === true;
  const captureDir = values.capture ?? null;
  const stallSeconds =
    values.stall === undefined ? DEFAULT_STALL_SECONDS : secondsArg("--stall", values.stall);
  if (background && captureDir !== null) {
    usageError("--background and --capture are mutually exclusive");
  }
  if (captureDir !== null && values.criteria !== undefined) {
    usageError(
      "--criteria applies to a launch\n--capture reviews the pages its launch record names",
    );
  }

  const promptFile = positionals[0];
  if (promptFile === undefined || positionals.length !== 1) {
    usageError("expected exactly one <prompt-file>");
  }

  return {
    background,
    captureDir,
    network: values.network === true,
    stallSeconds,
    criteriaSpec: values.criteria ?? null,
    promptFile,
  };
}

/** The monitor's prompt and pages: the snapshot beside its launch record, which the capture dir owns and keeps, and
 * the pages that record names. */
function snapshotLaunch(
  tool: Tool,
  promptFile: string,
  captureDir: string,
): { prompt: string; criteria: CompanionPage[] } {
  const criteria = recordedLaunch(tool, promptFile, captureDir);
  return { prompt: readPrompt(promptFile), criteria };
}

/** A launch's prompt and the pages it selects, in that order: a selection refused after the prompt is read still
 * removes its minted directory. */
function mintedLaunch(
  promptFile: string,
  criteriaSpec: string | null,
): { prompt: string; criteria: CompanionPage[] } {
  const prompt = consumeMintedPrompt(promptFile);
  const { criteria, none } = selectCriteria(criteriaSpec);
  // Said where it was noted, so an empty list is never silent, and the launch goes on without companion pages.
  if (none !== null) process.stderr.write(noneNotice(none));
  return { prompt, criteria };
}

/** The reviewer run in this process: the foreground run that prints the verdict, or under `--capture` the
 * detached monitor's silent one. */
function runInThisProcess(
  tool: Tool,
  launch: Launch,
  options: LaunchOptions,
  prompt: string,
  rules: Rules,
): ReturnType<typeof spawn> | null {
  const scratch = scratchPaths(
    options.captureDir ?? mkdtempSync(join(tmpdir(), SCRATCH_PREFIX)),
    tool,
  );
  // The snapshot lives and dies with the capture; the minted prompt file is already gone.
  const fullPrompt = reviewPrompt(prompt, launch, rules.criteria);
  const promptSnapshot = join(scratch.dir, "prompt.txt");
  writeFileSync(promptSnapshot, fullPrompt);
  const reviewer: Reviewer = {
    tool,
    launch,
    delivery: deliveryFor(tool, fullPrompt, rules.criteria),
    prompt: fullPrompt,
  };
  if (options.captureDir === null) return runForeground(reviewer, scratch, rules);

  return runCapture(reviewer, scratch, rules);
}

function launchCommand(tool: Tool, args: string[]): void {
  // Every process forwards its kill to the reviewer it is about to launch,
  // listening from here so the prompt read, the probe, and the snapshot
  // below are covered too; with no reviewer yet, the signal ends the launcher.
  const forwarded = forwardSignals();
  const options = launchOptions(args);
  const { background, captureDir, criteriaSpec, network, promptFile } = options;
  // Swept once the flags parse, ahead of anything that can refuse the launch, so every launch
  // sweeps whatever it exits with; the dir of the prompt it was asked to read is never swept.
  purgeStaleScratch({ except: ownPromptDir(promptFile) });
  // Selected once, by the launching process, so an unknown name is its usage error and a --background monitor never
  // parses a page again. A CODEX_CONFIG the adapter would die on is the parent's usage error too.
  const { prompt, criteria } =
    captureDir === null
      ? mintedLaunch(promptFile, criteriaSpec)
      : snapshotLaunch(tool, promptFile, captureDir);
  const rules: Rules = {
    stallSeconds: options.stallSeconds,
    criteria,
    codexConfig: tool === "codex" ? codexConfig() : null,
  };

  // Settled in every process, parent and monitor alike, so a --background
  // launch outside a repository is the parent's usage error, not a monitor
  // that dies silently with the record left pending.
  const launch = planLaunch(tool, network);
  if (background) {
    runBackground(tool, launch, prompt, rules, options);
    return;
  }

  forwarded.child = runInThisProcess(tool, launch, options, prompt, rules);
}

function main(): void {
  const argv = process.argv.slice(2);
  if (argv[0] === "--help" || argv[0] === "-h") {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  if (argv[0] === "prepare") {
    const section = argv[1];
    if (section === undefined || argv.length !== 2)
      usageError("prepare takes exactly one <section>");
    preparePrompt(section);
    return;
  }
  if (argv[0] === "criteria") {
    printCriteria(argv.slice(1));
    return;
  }

  const toolArg = argv[0];
  if (toolArg === undefined || !isTool(toolArg)) {
    usageError(
      toolArg === undefined ? "no reviewer or subcommand given" : `unknown reviewer: ${toolArg}`,
    );
  }
  const rest = argv.slice(1);
  if (rest[0] === "--extract") {
    extractCommand(toolArg, rest.slice(1));
    return;
  }

  launchCommand(toolArg, rest);
}

try {
  main();
} catch (error) {
  // A page, a record, or a name the criteria refused is this command's usage error.
  if (error instanceof CriteriaError) reportUsage(error.message);
  else if (!(error instanceof SilentExit)) throw error;
}
