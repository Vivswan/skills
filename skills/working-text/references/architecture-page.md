# The Architecture Page

The page kind with the most to rot: one layering declaration, the lint and the renderer that read it, one page whose boxes name real code. The declaration cannot rot because a lint fails in both directions. The page cannot rot because a test checks every path and symbol its diagram boxes name, and every demonstration link.

## The specimen

`architecture.yml` at the repository root. An example, from one repository's page (Vivswan/github-settings-as-code):

```yaml
layers:
  main: [src/main.ts]
  engine: [src/engine/]
  sections: [src/sections/]
  schema: [src/schema.ts]
  types: [src/types.ts]

exclude:
  - src/sections/*/mock.ts
  - "src/**/*.test.ts"

# from -> the layers it may import; a layer absent here imports nothing outside itself.
edges:
  main: [engine]
  engine: [schema, sections, types]
  sections: [engine, schema, types]
  schema: [sections, types]
```

One concept diagram from that same example page, with the fact it cannot show and its demonstration line. The `Demonstrated by:` links are that repository's own tests:

````markdown
## The mode ladder

```mermaid
flowchart LR
  merge["mode: merge<br>src/engine/layers.ts mergeLayers()"]
  check["mode: check<br>src/engine/orchestrate.ts runForRepo()"]
  apply["mode: apply<br>src/engine/execute.ts executePlan()"]
  merge -->|writes merged-file, no token, no API call| check
  check -->|the same document, plans and diffs only, exit 1 on drift| apply
```

Each rung is safe to run before the next, and moving a file up the ladder changes nothing
about the file.

- Apply executes the plan. Under the default `on-missing-permission: fail`, a read-only preflight
  over the active sections runs first and refuses to write anything when one is denied.

Demonstrated by: [test/engine/check-purity.test.ts](https://github.com/Vivswan/github-settings-as-code/blob/main/test/engine/check-purity.test.ts), [test/engine/layers.test.ts](https://github.com/Vivswan/github-settings-as-code/blob/main/test/engine/layers.test.ts).
````

The page header says what the checks prove: existence only. A caption-only box (`mode`, `merged-file`) names no file and is checked only for looking like code. A demonstration link is checked to resolve, not to test the claim above it.

## The recipe

The three commands ship with the `/working-text` skill under `scripts/architecture/`, beside the readers they share, and are called at that path: `<skill-dir>` below is the installed skill's folder, and nothing is copied into the repository. On first run each command bundles itself with its dependencies into the skill's own `.build` folder, so the repository's tree and its `node_modules` stay untouched.

Each run ends on a closing block, except `--help` and the `--mermaid` map, which print their text alone:

- `ok:` with the fact.
- `refused:` after the problems, one per line, or with the fact and a `next:` step.
- `broken:` when the command could not complete, exit 2.
- `usage:` for a wrong invocation, with the synopsis under it.

Each command lists its flags and exit codes on `--help`, for example `bun <skill-dir>/scripts/architecture/lint.mts --help`.

Run the commands from the repository root: `--root` defaults to the current directory. The commands below use `<docs>/architecture.md` for the page. Put it wherever the repository keeps its pages.

### 1. Declare the layers, then make the lint pass

- Write `architecture.yml`: `layers` (name to paths, a trailing slash marking a directory), `exclude` (test fragments, fixtures), `edges` (from-layer to the layers it may import).
- **What counts as an edge:**
  - Type-only imports count as edges.
  - So does any `require(...)` call, including one bound locally as `createRequire(import.meta.url)`, which does load modules.
  - Imports inside one layer are not edges.
- `exclude` removes a file as a source only. An import into an excluded file is still an edge.
- Only relative specifiers are read. A path alias is invisible to the lint, so declare the tree, not the alias.
- Run the lint and fix until it prints the match line:

```bash
bun <skill-dir>/scripts/architecture/lint.mts --root .
```

The match line, on exit 0:

```text
ok: imports under src match architecture.yml
```

The lint's messages, each followed by what to do:

```text
forbidden import from a to b
  src/a/x.ts imports src/b/y.ts
  move it or declare the edge
```

Move the import, or add `b` under `edges.a` when the dependency is right.

```text
stale allowance from a to b: no file draws it
  remove it from architecture.yml
```

Delete `b` from `edges.a`. The declaration lists only edges the code draws.

```text
src/z.ts belongs to no layer in architecture.yml
```

Add the file to a layer or to `exclude`. Nothing is silently dropped.

```text
broken: src/a/x.ts:12 loads a module through a computed specifier
  the import graph cannot follow it
next: use a string literal
```

Rewrite `import(name)` with a string literal. The graph cannot follow a variable. This message exits 2.

### 2. Give the page a generated region and render the map

Put this under the page's last heading. The markers stay, the body is the script's:

```markdown
## The module map

Each node is one layer, labelled with the paths it owns; an arrow means the layer imports the
other. Rendered from `architecture.yml`; the lint keeps that declaration equal to the import
graph.

<!-- BEGIN GENERATED: architecture-map (bun render-map.mts; derived from architecture.yml) -->
<!-- END GENERATED: architecture-map -->
```

```bash
bun <skill-dir>/scripts/architecture/render-map.mts --page <docs>/architecture.md
bun <skill-dir>/scripts/architecture/render-map.mts --page <docs>/architecture.md --check
```

The first command writes the fence. The second, with `--check`, exits 1 on drift, before a change lands.

### 3. Author the concept diagrams, box by box, against real symbols

One hand-authored mermaid flowchart per concept, above the module map. Rules per box and per diagram:

- **Per box:**
  - A box that names a file lists the exported symbols it means: `src/engine/layers.ts<br>stripNulls() mergeLayers()`. Open the file and copy the names, never write one from memory.
  - The check reads a box whose id is letters, digits, underscores, and dashes starting with a letter or underscore, and whose label is a quoted string right after the shape bracket, as in `a["..."]` or `a(("..."))`.
  - Each `<br>` segment's first word is a path when it is made of letters, digits, dots, dashes, underscores, and slashes, and starts with a top-level directory or is a root-level file with a source, `.md`, `.yml`, `.yaml`, or `.json` extension.
  - The exported name counts, so `export { oldName as newName }` exports `newName`, a default export is `default()`, and `export * from` carries the target's names, except its default, and only from a relative target.
  - A caption-only box is allowed (`mode`, `the live repository`), as long as it carries no slash and no `()`, which read as code. A box that mixes prose after a path is read as symbols and fails.
  - Quote every node label. The check cannot read an unquoted one and says so.
- **Per diagram:**
  - An edge label that carries brackets or parentheses (`run()`) is quoted, in either form: `-- "run()" -->` or `-->|"run()"|`.
  - Under a diagram, only what it cannot show (the reason, the invariant, the consequence), in whatever form carries it. A diagram that says everything gets nothing.
  - A bullet that restates an arrow is deleted. It fails the test `/code-standards` applies to comments: what does this say that the picture does not?
  - Close with `Demonstrated by:` and links to the test or e2e scenario that covers the concept, as repository URLs or paths relative to the page.

### 4. Add the page test

Run the check with the diagram count pinned, where `<n>` is the number of concept diagrams on the page. The count changes only when a diagram is added or removed on purpose:

```bash
bun <skill-dir>/scripts/architecture/check-page.mts --page <docs>/architecture.md \
  --repo-url https://github.com/<owner>/<repo>/blob/main/ --expect-diagrams <n>
```

The match line, on exit 0:

```text
ok: <docs>/architecture.md names real code
  <n> concept diagrams
```

The check's messages, each followed by what to do:

```text
"<label>": src/engine/nowhere.ts does not exist
```

The file moved or the path is mistyped. Fix the box.

```text
"<label>": src/engine/layers.ts exports no foldAll
```

The symbol was renamed or never exported. Fix the box, not the file.

```text
"<label>": "srcc/engine/x.ts" looks like code but reads as a caption
  a code segment starts with a path under docs, src, test
```

The first path segment is not a top-level directory, or a caption carries a slash or a `()`. Fix the typo, or reword the caption.

```text
line 41: the diagram has no "Demonstrated by:" line before the next heading
```

Add the line with a link to the covering test.

```text
expected <n> concept diagrams, found <n-1>
  change --expect-diagrams only when a diagram was added or removed on purpose
```

You added or removed a diagram on purpose: update `--expect-diagrams` in the same change. Otherwise a diagram vanished or slipped in by accident: restore it, or remove it.

### 5. Wire the gates

The three commands are the agent's instruments, called at their installed path while the page is authored and before a change to the layering or the page lands. Where the repository publishes a docs site, the page is part of it.

A gate the repository runs in its own check command is a published package or the repository's own code, never the skill's scripts or a copy of them. `render-map.mts --check` and `check-page.mts` above show what such a gate proves: no drift inside the generated region, and every file and symbol a box names real.

## Maintaining the page after a change

- **Code moved across layers:** run the lint, which names the edge to declare or the import to move. Then re-render the map and commit both.
- **A symbol renamed:** the page check names the box. Fix the box in the same change as the rename.
- **A concept added:** a new H2, its diagram, its demonstration line, and `--expect-diagrams` plus one.
- **Never edit between the GENERATED markers.** The drift check rejects it and the next render overwrites it.

## What a review checks

- A box names a symbol its file does not export, or a path that does not exist (run `check-page.mts` rather than trusting the diff).
- The module map shows an edge the code does not draw, or was edited by hand inside the GENERATED region (run `lint.mts` and `render-map.mts --check`).
- A concept diagram has no `Demonstrated by:` line, or its link does not resolve to a test or scenario.
- Bullets under a diagram restate the arrows instead of stating what the diagram cannot show.
- The change moved code across layers without touching `architecture.yml`, or added an allowance no import draws.
- The page header no longer says the checks prove existence only.
