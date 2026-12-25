// How a source file is read: its module record (imports, exports, re-exports)
// and every relative specifier it names, resolved to a file. lint.mts walks the
// import graph through it; check-page.mts reads a file's exported names.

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
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { ParserPlugin } from "@babel/parser";
import type { ExportNamedDeclaration, Node, Program } from "@babel/types";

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

const { parse } = await import("@babel/parser");
const { isFile } = await import("./paths.mts");

export const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

/**
 * One export of a module: `name` as an importer sees it, and `from` when the binding is another
 * module's (`export { a as b } from "./m"`, or `import { a } from "./m"; export { a as b }`).
 */
export interface ExportEntry {
  readonly name: string;
  readonly from?: { readonly request: string; readonly imported: string };
}

export interface ModuleRecord {
  /** The whole tree, for importSpecifiers to walk: `import()`, `require()`, and type-position imports are not in `requests`. */
  readonly program: Program;

  /** The module requests of the static imports and re-exports, in source order. */
  readonly requests: readonly string[];

  /** The exports in source order; check-page.mts follows each one's `from` to its binding. */
  readonly exports: readonly ExportEntry[];

  /** The module requests of `export * from`, in source order. */
  readonly stars: readonly string[];
}

/** The string an export or import name is: `export { a as "b c" }` names "b c". */
function moduleExportName(node: Node): string {
  if (node.type === "Identifier") return node.name;
  if (node.type === "StringLiteral") return node.value;
  return "";
}

/** The identifiers a declaration binds: `export const { a, b: [c] } = x` exports a and c. */
function* boundNames(node: Node | null | undefined): Generator<string> {
  if (!node) return;
  switch (node.type) {
    case "Identifier":
      yield node.name;
      return;
    case "VariableDeclaration":
      for (const declarator of node.declarations) yield* boundNames(declarator.id);
      return;
    case "ObjectPattern":
      for (const property of node.properties) {
        yield* boundNames(property.type === "RestElement" ? property.argument : property.value);
      }
      return;
    case "ArrayPattern":
      for (const element of node.elements) yield* boundNames(element);
      return;
    case "AssignmentPattern":
      yield* boundNames(node.left);
      return;
    case "RestElement":
      yield* boundNames(node.argument);
      return;
    case "FunctionDeclaration":
    case "ClassDeclaration":
    case "TSDeclareFunction":
    case "TSTypeAliasDeclaration":
    case "TSInterfaceDeclaration":
    case "TSEnumDeclaration":
    case "TSImportEqualsDeclaration":
      yield* boundNames(node.id);
      return;
    case "TSModuleDeclaration":
      // `declare module "x"` is ambient and binds no name here.
      if (node.id.type === "Identifier") yield node.id.name;
      return;
    default:
      return;
  }
}

/**
 * The grammar follows the extension, as oxc's did: a .js file has no TypeScript syntax, so `a < b > (c)`
 * is a comparison there, not a call with type arguments. tsc owns binding checks, so an export ahead of
 * its import parses, and a CommonJS file may return at top level; .cjs is a script, where `package` is a
 * plain name, and .js is a module unless only script syntax parses it.
 */
function parseProgram(file: string, text: string): Program {
  const plugins: ParserPlugin[] = ["decorators", "decoratorAutoAccessors"];
  if (!/\.[mc]?jsx?$/.test(file)) plugins.push("typescript");
  if (/\.[jt]sx$|\.[mc]?js$/.test(file)) plugins.push("jsx");
  const options = {
    plugins,
    attachComment: false,
    allowUndeclaredExports: true,
    allowReturnOutsideFunction: true,
  };
  if (file.endsWith(".cjs")) return parse(text, { ...options, sourceType: "script" }).program;
  try {
    return parse(text, { ...options, sourceType: "module" }).program;
  } catch (error) {
    if (!/\.jsx?$/.test(file)) throw error;
    try {
      return parse(text, { ...options, sourceType: "script" }).program;
    } catch {
      throw error;
    }
  }
}

function importedBindings(program: Program): Map<string, { request: string; imported: string }> {
  const imported = new Map<string, { request: string; imported: string }>();
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration") continue;
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportSpecifier") {
        imported.set(specifier.local.name, {
          request: statement.source.value,
          imported: moduleExportName(specifier.imported),
        });
      } else if (specifier.type === "ImportDefaultSpecifier") {
        imported.set(specifier.local.name, {
          request: statement.source.value,
          imported: "default",
        });
      }
    }
  }
  return imported;
}

function namedExports(
  statement: ExportNamedDeclaration,
  imported: ReadonlyMap<string, { request: string; imported: string }>,
): ExportEntry[] {
  const request = statement.source?.value;
  const entries: ExportEntry[] = [];
  for (const name of boundNames(statement.declaration)) entries.push({ name });
  for (const specifier of statement.specifiers) {
    if (specifier.type === "ExportNamespaceSpecifier") {
      entries.push({ name: moduleExportName(specifier.exported) });
    } else if (specifier.type === "ExportSpecifier") {
      const local = moduleExportName(specifier.local);
      const from = request === undefined ? imported.get(local) : { request, imported: local };
      entries.push({ name: moduleExportName(specifier.exported), from });
    }
  }
  return entries;
}

function programOf(file: string, text: string): Program {
  try {
    return parseProgram(file, text);
  } catch (error) {
    const line = (error as { loc?: { line?: number } }).loc?.line ?? 1;
    throw new Error(
      `${file}:${line} does not parse: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * The module record of `text`: its static imports and exports, read from the TypeScript AST. A file
 * that does not parse throws naming the line.
 */
export function parseModule(file: string, text: string): ModuleRecord {
  const program = programOf(file, text);
  // Bindings first, since `export { v }` may precede `import { v } from "./a"` and still forward it.
  const imported = importedBindings(program);
  const requests: string[] = [];
  const exports: ExportEntry[] = [];
  const stars: string[] = [];
  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration") {
      requests.push(statement.source.value);
    } else if (statement.type === "ExportAllDeclaration") {
      requests.push(statement.source.value);
      stars.push(statement.source.value);
    } else if (statement.type === "ExportDefaultDeclaration") {
      exports.push({ name: "default" });
    } else if (statement.type === "ExportNamedDeclaration") {
      const request = statement.source?.value;
      if (request !== undefined) requests.push(request);
      exports.push(...namedExports(statement, imported));
    }
  }
  return { program, requests, exports, stars };
}

/** Every AST node under `value`, in source order. */
export function* nodesOf(value: unknown): Generator<Node> {
  if (Array.isArray(value)) {
    for (const item of value) yield* nodesOf(item);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  if ("type" in value && typeof value.type === "string") yield value as Node;
  for (const [key, child] of Object.entries(value)) {
    if (key !== "loc") yield* nodesOf(child);
  }
}

/** `node` without its parentheses and `!` wrappers: `(require)("./m")` and `require!("./m")` load like `require("./m")`. */
function unwrapped(node: Node): Node {
  let current = node;
  while (current.type === "ParenthesizedExpression" || current.type === "TSNonNullExpression") {
    current = current.expression;
  }
  return current;
}

/** The string a literal or substitution-free template specifier holds, else undefined. */
function literalSpecifier(node: Node | null | undefined): string | undefined {
  if (node?.type === "StringLiteral") return node.value;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join("");
  }
  return undefined;
}

/**
 * Every relative specifier `text` names, runtime and type-level alike. A
 * computed `import(x)` or `require(x)` throws, naming file and line: a missing
 * edge is the one failure this lint exists to catch, so the file is rewritten, not skipped.
 */
export function importSpecifiers(text: string, file: string): string[] {
  const { program, requests } = parseModule(file, text);
  const found = new Set<string>(requests);
  const computed = (node: Node): never => {
    throw new Error(
      [
        `${file}:${node.loc?.start.line ?? 0} loads a module through a computed specifier`,
        "  the import graph cannot follow it",
        "next: use a string literal",
      ].join("\n"),
    );
  };
  for (const node of nodesOf(program)) {
    if (node.type === "ImportExpression") {
      found.add(literalSpecifier(node.source) ?? computed(node));
    } else if (node.type === "CallExpression" || node.type === "OptionalCallExpression") {
      if (isRequireCallee(unwrapped(node.callee))) {
        found.add(literalSpecifier(node.arguments[0]) ?? computed(node));
      }
    } else if (node.type === "TSImportType") {
      found.add(node.source.value);
    } else if (node.type === "TSExternalModuleReference") {
      found.add(node.expression.value);
    }
  }
  return [...found].filter((specifier) => /^\.\.?\//.test(specifier));
}

/** `require(...)` and CommonJS's `module.require(...)` load, through `?.` too; `require.resolve(...)` does not. */
function isRequireCallee(callee: Node): boolean {
  if (callee.type === "Identifier") return callee.name === "require";
  if (callee.type !== "MemberExpression" && callee.type !== "OptionalMemberExpression")
    return false;
  if (callee.computed) return false;
  const { object, property } = callee;
  return (
    object.type === "Identifier" &&
    object.name === "module" &&
    property.type === "Identifier" &&
    property.name === "require"
  );
}

/** The file `specifier` names from `importer`, trying the source extensions and index files; nothing found throws. */
export function resolveImport(importer: string, specifier: string): string {
  const target = resolve(dirname(importer), specifier);
  if (isFile(target)) return target;
  const stem = target.replace(/\.(?:[mc]?[jt]sx?)$/, "");
  const candidates = [
    ...SOURCE_EXTENSIONS.map((ext) => `${stem}${ext}`),
    ...SOURCE_EXTENSIONS.map((ext) => join(target, `index${ext}`)),
  ];
  const found = candidates.find(isFile);
  if (found === undefined) {
    throw new Error(
      [
        `${importer} imports "${specifier}", which resolves to no file`,
        `  tried ${stem} with ${SOURCE_EXTENSIONS.join(", ")}`,
        `  tried ${join(target, "index")} with the same`,
        "next: fix the specifier, or add the file it names",
      ].join("\n"),
    );
  }
  return found;
}
