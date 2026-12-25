#!/usr/bin/env bun
// The module-order check of the Python shape standard: the two readings a
// reviewer otherwise takes by scrolling, made exact.
//   a module-level assignment below the first def        -> finding
//   a function naming a function defined below it         -> finding
//   a statement after the if __name__ == "__main__" block -> finding
// The order is a default, not a law, so a finding is a warning: printed, and
// under GitHub Actions also a ::warning annotation, with exit 0 either way.
// Python's own ast and symtable modules read the files, so the parse and the
// scope rules are the interpreter's, not a port: the program below runs under
// python3 with -I, and a file Python cannot parse is an unreadable input
// (exit 2), never a finding.

import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

const SELF = basename(import.meta.path).replace(/\.js$/, ".mts");
const SYNOPSIS = `${SELF} [--python <exe>] <path>...`;
const USAGE = [
  `usage: ${SYNOPSIS}`,
  "  <path>    a .py file, or a directory walked for .py files",
  "            hidden directories, node_modules, venv, and __pycache__ are skipped",
  "  --python  the interpreter that parses the files (default: python3)",
  "prints: one line per finding, file:line: what sits out of order",
  "        a closing block on stderr: the count, the rule behind each kind found, the next step",
  "        under GitHub Actions, each finding is also a ::warning annotation",
  "exits:  0  the files were read, findings or none: a finding warns, never fails the run",
  "        2  usage, an interpreter that could not run or failed, or a file that could not be read",
].join("\n");

const SKIPPED_DIRS = new Set(["node_modules", "venv", "__pycache__"]);
const NEXT_STEP = "reorder where it reads better, readability and beauty come first";

const ANALYSIS = `
"""The analysis: file paths arrive one per line on stdin, findings leave as JSON lines.

symtable decides what a function reads from the module, through every scope nested in it, so a
comprehension variable, a local import, or a parameter of the same name is not a reference to a
later def. A finding sits at the function's own def line: hunting the use's line through the ast
re-derives Python's scope rules, and review kept finding a scope that walk resolved wrongly.
"""
import ast, json, symtable, sys, tokenize

DEFS = (ast.FunctionDef, ast.AsyncFunctionDef)
SCOPES = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)
ASSIGNMENTS = (ast.Assign, ast.AnnAssign, ast.AugAssign, ast.NamedExpr)


def read_source(path):
    with tokenize.open(path) as source:
        return source.read()


def is_main_guard(node):
    if not isinstance(node, ast.If) or not isinstance(node.test, ast.Compare):
        return False
    test = node.test
    if len(test.ops) != 1 or not isinstance(test.ops[0], ast.Eq):
        return False

    left, right = test.left, test.comparators[0]
    names_module = isinstance(left, ast.Name) and left.id == "__name__"
    is_main = isinstance(right, ast.Constant) and right.value == "__main__"

    return names_module and is_main


def module_statements(nodes):
    for node in nodes:
        yield node
        if isinstance(node, SCOPES):
            continue
        if is_main_guard(node):
            yield from module_statements(node.orelse)
            continue

        yield from module_statements(ast.iter_child_nodes(node))


def assigned_name(node):
    target = node.targets[0] if isinstance(node, ast.Assign) else node.target
    if isinstance(target, ast.Name):
        return target.id

    return ast.unparse(target)


def late_assignments(statements, functions):
    if not functions:
        return

    first_def_line = functions[0].lineno
    for node in statements:
        if isinstance(node, ASSIGNMENTS) and node.lineno > first_def_line:
            yield node.lineno, f"{assigned_name(node)} is assigned below the first def", "module constants sit in one block after the imports"


def function_table(children, name, lineno):
    # A generic def's table sits inside a type-parameter table, whose type name differs across Python versions.
    for child in children:
        if child.get_lineno() != lineno or child.get_name() != name:
            continue
        if child.get_type() == "function":
            return child

        return function_table(child.get_children(), name, lineno)

    return None


def module_reads(table):
    names = {symbol.get_name() for symbol in table.get_symbols() if symbol.is_global() and symbol.is_referenced()}
    for child in table.get_children():
        names |= module_reads(child)

    return names


def forward_references(functions, module_table):
    defined_at = {}
    for function in functions:
        defined_at.setdefault(function.name, function.lineno)

    for function in functions:
        table = function_table(module_table.get_children(), function.name, function.lineno)
        if table is None:
            continue

        for name in sorted(module_reads(table)):
            if name in defined_at and defined_at[name] > function.lineno:
                yield function.lineno, f"{function.name} uses {name}, defined below", "a function sits above its callers"


def after_main_guard(body):
    for index, node in enumerate(body[:-1]):
        if is_main_guard(node):
            yield body[index + 1].lineno, 'a statement follows the if __name__ == "__main__": block', "the guard closes the module"


def check(path):
    source = read_source(path)
    body = ast.parse(source, filename=path).body
    statements = list(module_statements(body))
    functions = [node for node in statements if isinstance(node, DEFS)]
    module_table = symtable.symtable(source, path, "exec")

    findings = [*late_assignments(statements, functions), *forward_references(functions, module_table), *after_main_guard(body)]
    for line, message, rule in sorted(findings):
        print(json.dumps({"file": path, "line": line, "message": message, "rule": rule}))


def main():
    for path in sys.stdin.read().splitlines():
        try:
            check(path)
        except (SyntaxError, ValueError, OSError) as error:
            # a parse error or a bad coding cookie (SyntaxError), undecodable bytes past the first line
            # (a ValueError), or a file the OS refused; the row names the file, so an OSError keeps
            # its reason alone
            message = error
            if isinstance(error, SyntaxError):
                message = error.msg
            elif isinstance(error, OSError) and error.strerror:
                message = error.strerror
            line = getattr(error, "lineno", None) or 0
            print(json.dumps({"file": path, "line": line, "unreadable": str(message)}))


main()
`;

/** A line of a file and what the analysis read there. */
export interface Note {
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

/** A note with the shape rule it reads against, which the closing block prints once per kind. */
export interface Finding extends Note {
  readonly rule: string;
}

/** One line of the analysis's output: a finding, or a file it could not read. */
type Row = Finding | { readonly file: string; readonly line: number; readonly unreadable: string };

/** What a run ends on. */
interface Verdict {
  fact: string;
  detail?: string[];
  next?: string;
}

/** A wrong invocation: the closing block names it, the synopsis, and --help. */
class UsageError extends Error {}

/** The interpreter never ran the analysis, or ended before answering for every file. */
class InterpreterError extends Error {
  constructor(
    readonly fact: string,
    readonly detail: string[],
    readonly next?: string,
  ) {
    super(fact);
  }
}

/** The stat of the resolved path; a path that is not there is a usage error naming the spelling given. */
function requireStat(full: string, given: string) {
  try {
    return statSync(full);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw new UsageError(`${given} does not exist`);
    throw error;
  }
}

/**
 * Every .py file under the paths, files named directly included, each once, in path order.
 * @throws {UsageError} a path that is not there, or a file named directly that is not a .py file
 */
export function pythonFiles(paths: readonly string[]): string[] {
  const out = new Set<string>();
  for (const path of paths) {
    const full = resolve(path);
    if (!requireStat(full, path).isDirectory()) {
      if (!full.endsWith(".py")) throw new UsageError(`${path} is not a .py file`);
      out.add(full);
      continue;
    }
    // Bun.Glob skips dot-directories by default, which covers .git and .venv.
    for (const found of new Bun.Glob("**/*.py").scanSync({ cwd: full, onlyFiles: true })) {
      if (!found.split(sep).some((part) => SKIPPED_DIRS.has(part))) out.add(join(full, found));
    }
  }
  return [...out].sort();
}

/** The findings, and the files Python could not read. */
export interface Report {
  readonly findings: Finding[];
  readonly unreadable: Note[];
}

/**
 * Runs the analysis once over every file; a file Python could not read is an unreadable row.
 * @throws {InterpreterError} the interpreter could not run, or ended without answering for every file
 */
export function checkFiles(files: readonly string[], python = "python3"): Report {
  if (files.length === 0) return { findings: [], unreadable: [] };
  const run = spawnSync(python, ["-I", "-c", ANALYSIS], {
    input: `${files.join("\n")}\n`,
    encoding: "utf8",
  });
  if (run.error) {
    const next = "install python3, or pass --python <exe>";
    throw new InterpreterError(`${python} could not run`, [run.error.message], next);
  }
  if (run.status !== 0) {
    const said = run.stderr.trim();
    const detail = said === "" ? ["it printed nothing on stderr"] : said.split("\n");
    const ended = run.signal === null ? `exited ${run.status}` : `was killed by ${run.signal}`;
    throw new InterpreterError(`${python} ${ended}`, detail);
  }

  const findings: Finding[] = [];
  const unreadable: Note[] = [];
  for (const line of run.stdout.split("\n").filter((l) => l.length > 0)) {
    const row = JSON.parse(line) as Row;
    if ("unreadable" in row) {
      unreadable.push({ file: row.file, line: row.line, message: row.unreadable });
    } else {
      findings.push(row);
    }
  }
  return { findings, unreadable };
}

/**
 * What parseArgs said without the explanation its error code appends: that text is fixed, so
 * cutting by it keeps a token holding any punctuation whole. Positionals are allowed here, so an
 * unknown option carries the advice to pass it after `--`, which repeats the token.
 */
function firstSentence(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : "";
  if (code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") {
    return (message.split("\n")[0] ?? message).replace(/\.$/, "");
  }
  if (code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
    return message.replace(/\. To specify a positional argument starting with a '-'.*$/s, "");
  }
  return message;
}

function readArgs(argv: readonly string[]): { python: string; paths: string[] } {
  try {
    const { values, positionals } = parseArgs({
      args: [...argv],
      options: { python: { type: "string", default: "python3" } },
      allowPositionals: true,
      strict: true,
    });
    if (values.python === "") throw new UsageError("--python needs an interpreter");
    if (positionals.length === 0) throw new UsageError("no path given");
    return { python: values.python, paths: positionals };
  } catch (error) {
    if (error instanceof UsageError) throw error;
    throw new UsageError(firstSentence(error));
  }
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function closing(word: "ok" | "broken" | "usage", verdict: Verdict): string {
  const lines = [`${word}: ${verdict.fact}`];
  for (const line of verdict.detail ?? []) lines.push(`  ${line}`);
  if (verdict.next !== undefined) lines.push(`next: ${verdict.next}`);
  return lines.join("\n");
}

/** The rule behind each kind of finding met, once each, in the order met. */
function rulesOf(findings: readonly Finding[]): string[] {
  return [...new Set(findings.map((finding) => finding.rule))];
}

/** The closing block of a run that read every file: the count and, per kind found, its rule. */
function verdictOf(files: readonly string[], findings: readonly Finding[]): string {
  if (files.length === 0) return closing("ok", { fact: "no .py file under the paths" });
  if (findings.length === 0)
    return closing("ok", { fact: `${plural(files.length, "file")} in order` });

  const count = findings.length;
  const places = count === 1 ? "a place" : "places";
  return closing("ok", {
    fact: `${plural(count, "finding")}, ${places} to look`,
    detail: rulesOf(findings),
    next: NEXT_STEP,
  });
}

/** A workflow command's message, escaped as @actions/core escapes it: `%` first, so no escape is escaped twice. */
function escapeData(text: string): string {
  return text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

/** A workflow command's property value: the message escapes, plus the two delimiters of the property list. */
export function escapeProperty(text: string): string {
  return escapeData(text).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

/**
 * The runner rewrites a path under the workspace relative to it, so a step run from a subdirectory annotates the right file.
 * `@actions/core`'s `warning(message, {file, startLine})` prints the same line, not used: a dependency costs the skill a package.json and the bundle block (CONTRIBUTING.md, Dependencies) for five replace calls.
 */
function annotation(finding: Finding): string {
  const message = `${finding.message}: ${finding.rule}`;
  return `::warning file=${escapeProperty(finding.file)},line=${finding.line}::${escapeData(message)}`;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === "--help" || args[0] === "-h") {
    console.log(USAGE);
    process.exit(0);
  }
  try {
    const { python, paths } = readArgs(args);
    const files = pythonFiles(paths);
    const report = checkFiles(files, python);
    const show = (note: Note) =>
      `${relative(process.cwd(), note.file)}:${note.line}: ${note.message}`;
    const annotate = process.env.GITHUB_ACTIONS === "true";
    for (const f of report.findings) {
      console.log(show(f));
      if (annotate) console.log(annotation(f));
    }

    // A finding warns and never fails the run. A file Python could not read left the run incomplete.
    // The findings on stdout are for a tool to collect; the closing block on stderr is for a human.
    if (report.unreadable.length > 0) {
      const count = report.unreadable.length;
      const detail = report.unreadable.map(show);
      if (report.findings.length > 0) {
        detail.push("rules behind the findings above:");
        for (const rule of rulesOf(report.findings)) detail.push(`  ${rule}`);
      }
      console.error(
        closing("broken", {
          fact: `${plural(count, "file")} could not be read, so the run is incomplete`,
          detail,
          next: "fix what each line names, then rerun",
        }),
      );
      process.exit(2);
    }
    console.error(verdictOf(files, report.findings));
    process.exit(0);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(
        closing("usage", { fact: error.message, detail: [SYNOPSIS], next: "rerun with --help" }),
      );
      process.exit(2);
    }
    if (error instanceof InterpreterError) {
      console.error(
        closing("broken", { fact: error.fact, detail: error.detail, next: error.next }),
      );
      process.exit(2);
    }
    // Anything else stopped the run before it answered: a file the filesystem refused, a bad path.
    const message = error instanceof Error ? error.message : String(error);
    console.error(closing("broken", { fact: message }));
    process.exit(2);
  }
}
