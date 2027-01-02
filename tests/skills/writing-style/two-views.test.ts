import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "../../../scripts/lib.mts";
import {
  body,
  diagramSource,
  fenced,
  isFencedList,
  loadParser,
  render,
  resolvedBeside,
  scan,
  viewStem,
} from "../../../skills/writing-style/scripts/two-views.mts";
import { tempDirs } from "../../helpers/temp-dirs";

// The command as a user runs it: the source path, so a spawn's first run self-builds.
const SCRIPT = join(ROOT, "skills", "writing-style", "scripts", "two-views.mts");

// A spawned run's first call installs and bundles, which passes bun's 5 s default under a loaded machine.
const CLI_TIMEOUT = 120_000;

// The command cases spawn the script, and the first spawn of a cold checkout installs and bundles, which
// passes bun's 5 s default under a loaded machine: the file's default is what the cases give their CLI.
setDefaultTimeout(CLI_TIMEOUT);

// The command form every usage block prints under its fact.
const SYNOPSIS = "two-views.mts [--out <dir>] [--show] <page.md>...";

// Called at top level: bun:test binds the afterAll that removes the fixtures to the registering file.
const temp = tempDirs();

// The parser the unit cases share, loaded once.
const parse = await loadParser();

// Renderers the unit cases use, deterministic and dependency-free: the command loads the real ones.
const fake = {
  svg: async (source: string) => {
    if (!/^(flowchart|graph)\b/.test(source))
      throw new Error(`Invalid mermaid header: "${source.split("\n")[0]}"`);
    return `<svg data-source="${source.length}"></svg>`;
  },
  ascii: (source: string) => `[ascii ${source.split("\n").length} lines]`,
  tex: (source: string, display: boolean) => {
    if (source.includes("\\bad"))
      throw new Error("KaTeX parse error: Undefined control sequence\n  \\bad\n  ^");
    return `<span class="katex${display ? "-display" : ""}">${source}</span>`;
  },
};

// The shape of a replacement token, which no view may leak.
const TOKEN = /TV[0-9a-f]{8}[DM]\d+X/;

function run(args: string[], cwd = ROOT) {
  const proc = spawnSync("bun", [SCRIPT, ...args], { encoding: "utf8", timeout: CLI_TIMEOUT, cwd });
  return { code: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

async function findingsOf(text: string) {
  return (await render(text, parse, fake)).findings;
}

describe("scan", () => {
  test("a bare tag-shaped placeholder is eaten, an escaped, backticked, linked, or HTML one is not", async () => {
    const text = [
      "Bare <n> here.",
      "Escaped \\<n>, code `<n>`, nested `` `<n> $x$` ``, a link [G](<guide>).",
      "HTML <br> and <details><summary>S</summary> stay.",
      "Both \\<n> and <n> on one line.",
      "",
      "<details>",
      "<summary>Block</summary>",
      "",
      "A bare <file> inside an HTML block.",
      "",
      "</details>",
    ].join("\n");
    expect(await findingsOf(text)).toEqual([
      { line: 1, kind: "eaten", fact: "a bare <n> is read as an HTML tag and dropped" },
      { line: 4, kind: "eaten", fact: "a bare <n> is read as an HTML tag and dropped" },
      { line: 9, kind: "eaten", fact: "a bare <file> is read as an HTML tag and dropped" },
    ]);
  });

  test("a placeholder inside a comment, an attribute value, a textarea, or a script is no tag, an unknown element with attributes or a slash is", async () => {
    expect(
      await findingsOf(
        "<textarea>Use <n> files</textarea>\n\n<script>let label = '<n>'</script>\n",
      ),
    ).toEqual([]);
    expect(
      await findingsOf(
        '<!-- use <file> -->\n\n<img src="a" alt="<n>">\n\nBare <n>, <foo/>, <foo bar="1">, </foo>.\n',
      ),
    ).toEqual([
      { line: 5, kind: "eaten", fact: "a bare <n> is read as an HTML tag and dropped" },
      { line: 5, kind: "eaten", fact: "a bare <foo> is read as an HTML tag and dropped" },
      { line: 5, kind: "eaten", fact: "a bare <foo> is read as an HTML tag and dropped" },
    ]);
  });

  test("a placeholder inside a fence, with CRLF line endings or a BOM, is not a finding", async () => {
    expect(await findingsOf("```bash\r\necho <file> $x$\r\n```\r\n")).toEqual([]);
    expect(await findingsOf("\uFEFF```bash\nrun <file>\n```\n\nBare <n>.\n")).toEqual([
      { line: 5, kind: "eaten", fact: "a bare <n> is read as an HTML tag and dropped" },
    ]);
  });

  test("reads the spans the renderers draw and typeset, with their offsets, their container's prefix, and whether they open an item", async () => {
    const text =
      "Inline $a$ and $$b$$.\n\n$$\nc\n$$\n\n> ```mermaid\n> flowchart LR\n>   a --> b\n> ```\n\n- item\n\n  $$\n  d\n  $$\n";
    const result = await scan(text, parse);
    expect(
      result.maths.map((m) => [m.line, m.display, m.source, text.slice(m.start, m.end), m.prefix]),
    ).toEqual([
      [1, false, "a", "$a$", "Inline "],
      [1, false, "b", "$$b$$", "Inline $a$ and "],
      [3, true, "c", "$$\nc\n$$", ""],
      [14, true, "d", "$$\n  d\n  $$", "  "],
    ]);
    expect(result.diagrams.map((d) => [d.line, d.source, d.prefix, d.opens])).toEqual([
      [7, "flowchart LR\n  a --> b", "> ", false],
    ]);
    const opening = "- ```mermaid\n  graph LR\n    a --> b\n  ```\n- next\n";
    expect((await scan(opening, parse)).diagrams.map((d) => [d.prefix, d.opens])).toEqual([
      ["  ", true],
    ]);
  });
});

describe("scan, raw text", () => {
  test("a placeholder inside a textarea is text wherever the parser split the source, a bare one beside it is a tag", async () => {
    expect(
      await findingsOf("<div>\n<textarea>Use <n> files</textarea>\nBare <n> here.\n</div>\n"),
    ).toEqual([{ line: 3, kind: "eaten", fact: "a bare <n> is read as an HTML tag and dropped" }]);
    expect(await findingsOf("Before <textarea>Use <n> files</textarea> after.\n")).toEqual([]);
    expect(
      await findingsOf("Before <textarea>Use <n> files</textarea> after.\n\nBare <n> here.\n"),
    ).toEqual([{ line: 3, kind: "eaten", fact: "a bare <n> is read as an HTML tag and dropped" }]);
    expect(await findingsOf("<div>\n<iframe><n></iframe>\n<n>\n</div>\n")).toEqual([
      { line: 3, kind: "eaten", fact: "a bare <n> is read as an HTML tag and dropped" },
    ]);
    expect(await findingsOf("At $5 for `<n>` files or $10.\n\nBare <n> here.\n")).toEqual([
      { line: 3, kind: "eaten", fact: "a bare <n> is read as an HTML tag and dropped" },
    ]);
    expect(
      await findingsOf("Open <textarea>\n\nInside <n> still.\n\n</textarea> done, bare <n>.\n"),
    ).toEqual([{ line: 5, kind: "eaten", fact: "a bare <n> is read as an HTML tag and dropped" }]);
    expect(await findingsOf("<!-- a <n> --!>\nBare <n> here.\n")).toEqual([
      { line: 2, kind: "eaten", fact: "a bare <n> is read as an HTML tag and dropped" },
    ]);
  });

  test("a raw-text tag or a comment opener inside a code span or a fence masks nothing", async () => {
    expect(
      await findingsOf(
        "Comments start with `<!--`.\n\nPass <file> to the command.\n\n```mermaid\nflowchart LR\n  a --> b\n```\n",
      ),
    ).toEqual([
      { line: 3, kind: "eaten", fact: "a bare <file> is read as an HTML tag and dropped" },
    ]);
    expect(
      await findingsOf("Use `<script>` to open.\n\nPass <n> here.\n\nClose with `</script>`.\n"),
    ).toEqual([{ line: 3, kind: "eaten", fact: "a bare <n> is read as an HTML tag and dropped" }]);
  });

  test("an abruptly closed comment, a self-closing raw-text tag, and an opener inside an attribute value open no span, and a formula inside a textarea is its text", async () => {
    const eaten = (line: number, name: string) => ({
      line,
      kind: "eaten" as const,
      fact: `a bare <${name}> is read as an HTML tag and dropped`,
    });
    expect(await findingsOf("Text <!--> bare <n>\n")).toEqual([eaten(1, "n")]);
    expect(await findingsOf("Text <!---> bare <n>\n")).toEqual([eaten(1, "n")]);
    expect(await findingsOf('<svg><title/><circle r="1"/></svg>\n\nPass <file> here.\n')).toEqual([
      eaten(3, "file"),
    ]);
    expect(await findingsOf('<img alt="<!--"> bare <n>\n')).toEqual([eaten(1, "n")]);
    expect(await findingsOf('<div title="<textarea>">x</div> bare <n>\n')).toEqual([eaten(1, "n")]);
    // The tag pattern owns where a tag ends: a quoted > or /> in an attribute value ends nothing.
    expect(
      await findingsOf('<svg><title aria-label="A > B"/></svg>\n\nPass <file> here.\n'),
    ).toEqual([eaten(3, "file")]);
    expect(
      await findingsOf('Before <textarea placeholder="Use <br/>">$\\bad$</textarea> and <n>.\n'),
    ).toEqual([eaten(1, "n")]);
    // An unquoted value keeps its trailing slash, and two quoted attributes need no space between.
    const framed = await render(
      "Before <iframe src=/demo/>$\\bad$ <n></iframe> after $y$.\n\nPass <n> here.\n",
      parse,
      fake,
    );
    expect(framed.findings).toEqual([eaten(3, "n")]);
    expect(framed.html).toContain('</iframe> after <span class="katex">y</span>.');
    expect(await findingsOf('<textarea name="x"rows="2">Use <n></textarea>\n\nBare <n>\n')).toEqual(
      [eaten(3, "n")],
    );
    const typed = await render("Before <textarea>$x$</textarea> after.\n", parse, fake);
    expect(typed.html).toContain("<p>Before <textarea>$x$</textarea> after.</p>");
    expect(typed.findings).toEqual([]);
    expect(await findingsOf("Before <textarea>$\\bad$</textarea> after.\n")).toEqual([]);
    expect(
      await findingsOf("Open <textarea>\n\n```mermaid\nnot a diagram\n```\n\n</textarea> done.\n"),
    ).toEqual([]);
  });
});

describe("body", () => {
  test("drops a byte-order mark and blanks the front matter line for line, so line numbers hold", () => {
    expect(body("\uFEFF# T\n")).toBe("# T\n");
    expect(body("---\nname: x\ndescription: a bare <n>\n---\n# T\n")).toBe("\n\n\n\n# T\n");
    expect(body("---\nunclosed\n# T\n")).toBe("---\nunclosed\n# T\n");
    expect(body("---\n---\n# T\n")).toBe("\n\n# T\n");
    expect(body("---\n# only a note\n---\n# T\n")).toBe("\n\n\n# T\n");
  });

  test("two thematic breaks with prose between are not front matter, a YAML mapping between them is", () => {
    expect(body("---\n\n# Section 1\n\nBare <n>.\n\n---\n\n# Section 2\n")).toBe(
      "---\n\n# Section 1\n\nBare <n>.\n\n---\n\n# Section 2\n",
    );
    expect(body("---\ntitle: T\n\ntags: [a]\n---\nBody\n")).toBe("\n\n\n\n\nBody\n");
  });

  test("an indented --- neither opens nor closes front matter", () => {
    expect(body("---\ndescription: |\n  Notes\n  ---\n  Example <n>\n---\n# Visible\n")).toBe(
      "\n\n\n\n\n\n# Visible\n",
    );
    expect(body("    ---\n    a code sample\n    ---\n\nDone\n")).toBe(
      "    ---\n    a code sample\n    ---\n\nDone\n",
    );
  });
});

describe("isFencedList", () => {
  test("a list in a text fence is one, a tree and a markdown specimen are not", () => {
    expect(isFencedList({ lang: "text", value: "- one\n- two" })).toBe(true);
    expect(isFencedList({ lang: null, value: "1. one\n2. two\nplain" })).toBe(true);
    expect(
      isFencedList({
        lang: "plaintext",
        value: "- use `--name` to name it\n- use `--help` for flags",
      }),
    ).toBe(true);
    expect(isFencedList({ lang: "TEXT", value: "- one\n- two" })).toBe(true);
    expect(isFencedList({ lang: "text", value: "cli\n|-- one\n`-- two" })).toBe(false);
    expect(isFencedList({ lang: "markdown", value: "- one\n- two" })).toBe(false);
    expect(isFencedList({ lang: "text", value: "- one" })).toBe(false);
  });
});

describe("fenced", () => {
  test("the fence outruns any backtick run in the body", () => {
    expect(fenced(["x"])).toEqual(["```text", "x", "```"]);
    expect(fenced(["$$", "```text", "x", "```", "$$"])).toEqual([
      "````text",
      "$$",
      "```text",
      "x",
      "```",
      "$$",
      "````",
    ]);
  });
});

describe("diagramSource", () => {
  test("drops a leading front matter block and keeps a diagram that has none", () => {
    expect(diagramSource("---\nconfig:\n  layout: elk\n---\ngraph LR\n  a --> b")).toBe(
      "graph LR\n  a --> b",
    );
    expect(diagramSource("graph LR\n  a --> b")).toBe("graph LR\n  a --> b");
    expect(diagramSource("---\nunclosed\ngraph LR")).toBe("---\nunclosed\ngraph LR");
  });
});

describe("render", () => {
  test("draws a mermaid fence as SVG whatever follows it, and as text in the terminal view", async () => {
    for (const tail of ["\n\nAfter.\n", "\nAfter.\n", "\n---\n", ""]) {
      const out = await render(
        `# T\n\n\`\`\`mermaid\nflowchart LR\n  a --> b\n\`\`\`${tail}`,
        parse,
        fake,
      );
      expect(out.html, JSON.stringify(tail)).toContain('<svg data-source="22"></svg>');
      expect(out.html, JSON.stringify(tail)).not.toMatch(TOKEN);
      if (tail.includes("After"))
        expect(out.html, JSON.stringify(tail)).toContain("</svg>\n<p>After.</p>");
      if (tail.includes("---")) expect(out.html, JSON.stringify(tail)).toContain("</svg>\n<hr />");
      expect(Bun.stripANSI(out.terminal), JSON.stringify(tail)).toContain("[ascii 2 lines]");
      expect(out.findings, JSON.stringify(tail)).toEqual([]);
    }
  });

  test("keeps a drawn fence or display math inside its blockquote or list item, opening the item included", async () => {
    const quoted = await render(
      "> Before\n>\n> ```mermaid\n> graph TD\n>   a --> b\n> ```\n>\n> After\n",
      parse,
      fake,
    );
    expect(quoted.html).toMatch(
      /<blockquote>[\s\S]*Before[\s\S]*<svg[\s\S]*After[\s\S]*<\/blockquote>/,
    );
    expect(quoted.html.match(/<blockquote>/g)).toHaveLength(1);
    const listed = await render(
      "- Story\n\n  ```mermaid\n  flowchart LR\n    a --> b\n  ```\n\n  Tail\n",
      parse,
      fake,
    );
    expect(listed.html).toMatch(/<li>[\s\S]*Story[\s\S]*<svg[\s\S]*Tail[\s\S]*<\/li>/);
    const listedMath = await render("- Story\n\n  $$\n  x + y\n  $$\n\n  Tail\n", parse, fake);
    expect(listedMath.html).toMatch(
      /<li>[\s\S]*Story[\s\S]*<span class="katex-display">x \+ y<\/span>[\s\S]*Tail[\s\S]*<\/li>/,
    );
    expect(listedMath.html.match(/<ul>/g)).toHaveLength(1);
    const opening = await render(
      "- ```mermaid\n  graph LR\n    a --> b\n  ```\n- next\n",
      parse,
      fake,
    );
    expect(opening.html).toMatch(
      /<li>\n?<svg[\s\S]*<\/li>\n<li>\n?(?:<p>)?next(?:<\/p>)?\n?<\/li>/,
    );
    expect(opening.html.match(/<ul>/g)).toHaveLength(1);
    expect(Bun.stripANSI(opening.terminal)).toContain("[ascii 2 lines]");
    const bare = await render(
      "-\n  ```mermaid\n  graph LR\n    a --> b\n  ```\n- next\n",
      parse,
      fake,
    );
    expect(bare.html).toMatch(/<li>\n?<svg[\s\S]*<\/li>/);
    expect(bare.html.match(/<ul>/g)).toHaveLength(1);
    const quotedMath = await render("> $$\n> x\n> - y\n> $$\n", parse, fake);
    expect(quotedMath.html).toContain(
      '<blockquote>\n<span class="katex-display">x\n- y</span>\n</blockquote>',
    );
    expect(Bun.stripANSI(quotedMath.terminal)).not.toContain("> x");
    const failed = await render("> $$\n> \\bad\n> $$\n", parse, fake);
    expect(failed.html).toContain("<blockquote>\n$$\n\\bad\n$$\n</blockquote>");
    expect(failed.html).not.toContain("&gt;");
    const fronted = await render(
      "```Mermaid\n---\nconfig:\n  layout: elk\n---\ngraph LR\n  a --> b\n```\n",
      parse,
      fake,
    );
    expect(fronted.html).toContain('<svg data-source="18"></svg>');
    expect(fronted.findings).toEqual([]);
  });

  test("typesets inline and block math, keeps the paragraph around inline math, and the terminal view as typed", async () => {
    const text =
      "$x*y*z$ begins, and $$x^2$$ here.\n\n$$\nx\n- y\n= 1\n$$\n\n$a$\n\n$b$\n\nA `$literal$` stays.\n";
    const out = await render(text, parse, fake);
    expect(out.html).toContain(
      '<p><span class="katex">x*y*z</span> begins, and <span class="katex">x^2</span> here.</p>',
    );
    expect(out.html).toContain('<span class="katex-display">x\n- y\n= 1</span>');
    expect(out.html).toContain(
      '<p><span class="katex">a</span></p>\n<p><span class="katex">b</span></p>',
    );
    expect(out.html).toContain("<code>$literal$</code>");
    const terminal = Bun.stripANSI(out.terminal);
    expect(terminal).toContain("$x*y*z$");
    expect(terminal).toContain("- y");
    expect(terminal).not.toContain("• y");
    expect(out.findings).toEqual([]);
  });

  test("leaves math inside an image's alt text, a heading, or a shortcut or collapsed reference label alone, and typesets it in a full reference", async () => {
    const out = await render(
      "![Plot of $x^2$](plot.png), [Variable $v$], [Variable $v$][], and ![Plot $p$][]\n\n[Variable $v$]: page.md\n[Plot $p$]: plot.png\n\n$$\nopen\n\nLater $\\bad$ here.\n",
      parse,
      fake,
    );
    expect(out.html).toContain('alt="Plot of $x^2$"');
    expect(out.html).toContain(
      '<a href="page.md">Variable $v$</a>, <a href="page.md">Variable $v$</a>, and <img src="plot.png" alt="Plot $p$" />',
    );
    expect(out.findings).toEqual([
      {
        line: 1,
        kind: "math",
        fact: "math not typeset inside a reference label, write the reference in full as [text][label]",
      },
      {
        line: 1,
        kind: "math",
        fact: "math not typeset inside a reference label, write the reference in full as [text][label]",
      },
      {
        line: 6,
        kind: "math",
        fact: "math not typeset, KaTeX parse error: Undefined control sequence \\bad ^",
      },
    ]);
    const full = await render("[Variable $v$][ref]\n\n[ref]: page.md\n", parse, fake);
    expect(full.html).toContain('<a href="page.md">Variable <span class="katex">v</span></a>');
    const heading = await render("## Product $x*y*z$\n", parse, fake);
    expect(heading.html).toMatch(/<h2 id="product[^"]*">Product <code>\$x\*y\*z\$<\/code><\/h2>/);
    expect(heading.html).not.toMatch(/id="[^"]*tv[0-9a-f]/);
    expect(Bun.stripANSI(heading.terminal)).toContain("$x*y*z$");
  });

  test("a price is text, display math may open on its $$ line, a generated span stays apart from a neighbouring one, and a quoted multi-line span falls back without the marker", async () => {
    const price = await render("Plans cost $5 and $10 per month, and $x$ is math.\n", parse, fake);
    expect(price.html).toContain(
      '<p>Plans cost $5 and $10 per month, and <span class="katex">x</span> is math.</p>',
    );
    expect(await findingsOf("At $5 for <n> files or $10 for unlimited files.\n")).toEqual([
      { line: 1, kind: "eaten", fact: "a bare <n> is read as an HTML tag and dropped" },
    ]);
    expect(await findingsOf("[$5 and $10][]\n\n[$5 and $10]: price.md\n")).toEqual([]);
    // A single price before a dollar in a code span, a formula, or a word is text; the code span and the formula stand.
    const coded = await render("The plan costs $5. Set `$PLAN` to `basic`.\n", parse, fake);
    expect(coded.html).toContain(
      "<p>The plan costs $5. Set <code>$PLAN</code> to <code>basic</code>.</p>",
    );
    expect(coded.findings).toEqual([]);
    const then = await render("Pay $5 and then $x$ is the rate, not $rate.\n", parse, fake);
    expect(then.html).toContain(
      '<p>Pay $5 and then <span class="katex">x</span> is the rate, not $rate.</p>',
    );
    const spaced = await render("a $b $ c and $ d$ e\n", parse, fake);
    expect(spaced.html).toContain("<p>a $b $ c and $ d$ e</p>");
    const linked = await render(
      "Each call costs $5. [$C(n)$](cost.md) gives the total.\n",
      parse,
      fake,
    );
    expect(linked.html).toContain(
      '<p>Each call costs $5. <a href="cost.md"><span class="katex">C(n)</span></a> gives the total.</p>',
    );
    const bracketed = await render("It costs $5 ($x$ per unit).\n", parse, fake);
    expect(bracketed.html).toContain('<p>It costs $5 (<span class="katex">x</span> per unit).</p>');
    // One parse reads the page, so a reference label holding a price still matches its definition.
    const labelled = await render(
      "[$5 for $x$ units][] and $10.\n\n[$5 for $x$ units]: plan.md\n",
      parse,
      fake,
    );
    expect(labelled.html).toContain('<p><a href="plan.md">$5 for $x$ units</a> and $10.</p>');
    expect(labelled.findings).toEqual([
      {
        line: 1,
        kind: "math",
        fact: "math not typeset inside a reference label, write the reference in full as [text][label]",
      },
    ]);
    expect(
      await findingsOf("[$5 for <n> files or $10][]\n\n[$5 for <n> files or $10]: plan.md\n"),
    ).toEqual([{ line: 1, kind: "eaten", fact: "a bare <n> is read as an HTML tag and dropped" }]);
    // A square bracket facing outward with no space on its outer side is interval notation.
    const interval = await render("For $x\\in[0,1[$ and $]0,1]$, compute $f(x)$.\n", parse, fake);
    expect(interval.html).toContain(
      '<p>For <span class="katex">x\\in[0,1[</span> and <span class="katex">]0,1]</span>, compute <span class="katex">f(x)</span>.</p>',
    );
    const escaped = await render("$$50\\% + 1\n$$\n", parse, fake);
    expect(escaped.html).toContain('<span class="katex-display">50\\% + 1</span>');
    const doubled = await render("See $$a$$ today.\n", parse, fake);
    expect(Bun.stripANSI(doubled.terminal)).toContain("$$a$$");
    const quotedBare = await render("> -\n>   $$\n>   x\n>   $$\n> - next\n", parse, fake);
    expect(quotedBare.html).toMatch(
      /<blockquote>\n<ul>\n<li>\n?<span class="katex-display">x<\/span>[\s\S]*<\/li>\n<li>[\s\S]*next[\s\S]*<\/li>\n<\/ul>\n<\/blockquote>/,
    );
    const opening = await render("$$ E = mc^2\n$$\n", parse, fake);
    expect(opening.html).toContain('<span class="katex-display">E = mc^2</span>');
    const adjacent = await render("Use `x`$^2$ here and $y$`ms`.\n", parse, fake);
    const terminal = Bun.stripANSI(adjacent.terminal);
    expect(terminal).toContain("x");
    expect(terminal).toContain("$^2$");
    expect(terminal).not.toContain("``");
    const quoted = await render("> $a +\n> \\bad$\n", parse, fake);
    expect(quoted.html).toContain("<blockquote>\n<p>$a +\n\\bad$</p>\n</blockquote>");
    expect(quoted.html).not.toContain("&gt;");
  });

  test("names what the rendering changed, each at its line, and escapes the math it could not typeset", async () => {
    const text = [
      "# T",
      "",
      "A bare <n> placeholder.",
      "",
      "```text",
      "- one",
      "- two",
      "```",
      "",
      "```mermaid",
      "nonsense diagram",
      "```",
      "",
      "Broken $\\bad{<term>}$ math.",
      "",
    ].join("\n");
    const out = await render(text, parse, fake);
    expect(out.findings).toEqual([
      { line: 3, kind: "eaten", fact: "a bare <n> is read as an HTML tag and dropped" },
      { line: 5, kind: "fenced-list", fact: "a list inside a text fence renders as code" },
      {
        line: 10,
        kind: "mermaid",
        fact: 'mermaid not drawn, Invalid mermaid header: "nonsense diagram"',
      },
      {
        line: 14,
        kind: "math",
        fact: "math not typeset, KaTeX parse error: Undefined control sequence \\bad ^",
      },
    ]);
    expect(out.html).toContain("$\\bad{&lt;term&gt;}$");
    expect(out.html).not.toContain("<term>");
  });

  test("front matter is not rendered and a page's own token-shaped words are left alone", async () => {
    const out = await render(
      "---\ndescription: a bare <n>\n---\n# T\n\nSee MATHTOKEN0X and $x^2$ and TV0D0X.\n",
      parse,
      fake,
    );
    expect(out.findings).toEqual([]);
    expect(out.html).not.toContain("<hr");
    expect(out.html).toContain('See MATHTOKEN0X and <span class="katex">x^2</span> and TV0D0X.');
  });

  test("a heading carries its id, so an in-page link lands; an SVG element is one inside <svg> alone, a bare <path> outside is a placeholder", async () => {
    const out = await render(
      '[Go](#steps)\n\n## Steps\n\n<svg width="10" height="10"><circle cx="5" cy="5" r="4"/></svg>\n',
      parse,
      fake,
    );
    expect(out.html).toContain('<a href="#steps">Go</a>');
    expect(out.html).toContain('<h2 id="steps">Steps</h2>');
    expect(out.findings).toEqual([]);
    expect(await findingsOf("Pass <path> and <text> to the command.\n")).toEqual([
      { line: 1, kind: "eaten", fact: "a bare <path> is read as an HTML tag and dropped" },
      { line: 1, kind: "eaten", fact: "a bare <text> is read as an HTML tag and dropped" },
    ]);
    // The HTML parser owns the drawing: a bare <svg> placeholder opens one, a code span or the next
    // paragraph leaves it, and a placeholder after that is in the HTML namespace again; with nothing
    // between to break out, the placeholder stays inside the drawing.
    const names = (findings: { line: number; fact: string }[]) =>
      findings.map((f) => [f.line, f.fact.split(" ")[2]]);
    expect(
      names(
        await findingsOf(
          "Run `convert` <svg> `--out` <file>.\n\nThen copy <source-file> to <dest>.\n",
        ),
      ),
    ).toEqual([
      [1, "<file>"],
      [3, "<source-file>"],
      [3, "<dest>"],
    ]);
    expect(
      names(
        await findingsOf("Run convert <svg> --out <file>.\n\nThen copy <source-file> to <dest>.\n"),
      ),
    ).toEqual([
      [3, "<source-file>"],
      [3, "<dest>"],
    ]);
    // SVG's desc and foreignObject are read as HTML inside a drawing and are no placeholders.
    expect(
      await findingsOf(
        '<svg width="40" height="40"><desc>A status dot</desc><foreignObject><b>x</b></foreignObject><circle r="10"/></svg>\n',
      ),
    ).toEqual([]);
    expect(await findingsOf("<svg><foreignObject><b>x</b></foreignObject></svg>\n")).toEqual([]);
    // A placeholder that begins with a raw-text element's name opens no mask.
    expect(
      (await findingsOf("Run <script-name> on <dest>.\n\nThen <style-file> copies <file>.\n")).map(
        (f) => [f.line, f.fact.split(" ")[2]],
      ),
    ).toEqual([
      [1, "<script-name>"],
      [1, "<dest>"],
      [3, "<style-file>"],
      [3, "<file>"],
    ]);
    // A heading's formula stays as typed and is still checked.
    expect((await findingsOf("## Broken $\\bad$\n")).map((f) => [f.line, f.kind])).toEqual([
      [1, "math"],
    ]);
  });
});

describe("resolvedBeside", () => {
  test("a relative src or href resolves beside the source page; an empty one, a fragment, a root path, a URL, or an example in text stays", async () => {
    const html = `<img src='fig.svg'><a href="#steps">s</a><a href="/root.md">r</a><a href="https://x.test/p">u</a><a href="../up.md">up</a><a href="">e</a><pre>src="fig.svg"</pre>`;
    expect(await resolvedBeside(html, "/repo/docs")).toBe(
      '<img src="file:///repo/docs/fig.svg"><a href="#steps">s</a><a href="/root.md">r</a><a href="https://x.test/p">u</a><a href="file:///repo/docs/../up.md">up</a><a href="">e</a><pre>src="fig.svg"</pre>',
    );
    expect(await resolvedBeside('<img src="f.png">', "/re po/d#1")).toBe(
      `<img src="${pathToFileURL("/re po/d#1").href}/f.png">`,
    );
  });
});

describe("viewStem", () => {
  test("a page below the working directory keeps its path, any other its absolute path under _outside", () => {
    expect(viewStem("docs/page.md", "/views", "/repo")).toBe("/views/docs/page.md");
    expect(viewStem("/repo/docs/page.md", "/views", "/repo")).toBe("/views/docs/page.md");
    expect(viewStem("../a/README.md", "/views", "/repo")).toBe("/views/_outside/a/README.md");
    expect(viewStem("../b/README.md", "/views", "/repo")).toBe("/views/_outside/b/README.md");
    expect(viewStem("tmp/page.md", "/views", "/repo")).not.toBe(
      viewStem("/tmp/page.md", "/views", "/repo"),
    );
  });
});

describe("two-views.mts", () => {
  test("--help prints the usage block, exit 0, nothing on stderr", () => {
    const r = run(["--help"]);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout.startsWith(`usage: ${SYNOPSIS}\n`)).toBe(true);
  });

  test("no page, or an unknown flag, is a usage error in the parser's own words", () => {
    const r = run([]);
    expect(r.code).toBe(2);
    expect(r.stderr).toBe(
      ["usage: no page to render", `  ${SYNOPSIS}`, "next: rerun with --help", ""].join("\n"),
    );
    expect(r.stdout).toBe("");
    const flag = run(["--bogus", "page.md"]);
    expect(flag.code).toBe(2);
    expect(flag.stderr.split("\n")[0]).toBe("usage: Unknown option '--bogus'");
    expect(flag.stderr).not.toContain("positional argument");
  });

  test("a page that does not exist, an out directory that is a file, and a view that cannot be written are each broken", () => {
    const dir = temp.dir("two-views-");
    const missing = run(["--out", dir, join(dir, "missing.md")]);
    expect(missing.code).toBe(3);
    expect(missing.stderr).toContain(`broken: cannot read ${join(dir, "missing.md")}`);
    expect(missing.stderr).toContain("next: pass a page that exists");
    writeFileSync(join(dir, "file"), "");
    writeFileSync(join(dir, "page.md"), "# P\n");
    const blocked = run(["--out", join(dir, "file"), join(dir, "page.md")]);
    expect(blocked.code).toBe(3);
    expect(blocked.stderr).toContain("broken: the out directory cannot be written");
    expect(blocked.stderr).toContain("next: pass a writable --out <dir>");
    const out = join(dir, "views");
    mkdirSync(join(out, "page.md.html"), { recursive: true });
    const unwritable = run(["--out", out, "page.md"], dir);
    expect(unwritable.code).toBe(3);
    expect(unwritable.stderr).toContain(`broken: cannot write ${join(out, "page.md.html")}`);
    expect(unwritable.stderr).toContain("next: pass a writable --out <dir>");
  });

  test("two pages that would write one pair of views are a usage error, and no view is written", () => {
    const dir = temp.dir("two-views-collide-");
    const outside = temp.dir("two-views-outside-");
    const other = join(outside, "page.md");
    writeFileSync(other, "# A\n");
    const inside = join(dir, "_outside", outside.replace(/^[/\\]+/, ""), "page.md");
    mkdirSync(dirname(inside), { recursive: true });
    writeFileSync(inside, "# B\n");
    const out = join(dir, "views");
    const stem = join(out, "_outside", outside.replace(/^[/\\]+/, ""), "page.md");
    const collide = run(["--out", out, inside, other], dir);
    expect([collide.code, collide.stdout]).toEqual([2, ""]);
    expect(collide.stderr.split("\n")[0]).toBe(
      `usage: ${inside} and ${other} would both write ${stem}.html`,
    );
    expect(existsSync(out)).toBe(false);
    const twice = run(["--out", out, "page.md", "./page.md"], outside);
    expect(twice.code).toBe(2);
    expect(twice.stderr.split("\n")[0]).toBe(
      `usage: page.md and ./page.md would both write ${join(out, "page.md")}.html`,
    );
    expect(existsSync(out)).toBe(false);
    const untold = run(["page.md", "./page.md"], outside);
    expect(untold.code).toBe(2);
    expect(untold.stderr.split("\n")[0]).toBe(
      "usage: page.md and ./page.md would both write <out>/page.md.html",
    );
  });

  test("renders both views with the real renderers, reports the findings, and keeps two pages of one name apart", () => {
    const dir = temp.dir("two-views-");
    for (const sub of ["a", "b"]) mkdirSync(join(dir, sub));
    writeFileSync(
      join(dir, "a", "README.md"),
      [
        "# A",
        "",
        "A bare <n>, a kept `<n>`, $x^2$, a figure ![f](fig.svg), and a jump [go](#steps).",
        "",
        "## Steps",
        "",
        "```mermaid",
        "flowchart LR",
        "  a --> b",
        "```",
        "",
      ].join("\n"),
    );
    writeFileSync(join(dir, "b", "README.md"), "# B\n\nOnly prose.\n");
    const out = join(dir, "views");
    const r = run(["--out", out, "a/README.md", "b/README.md"], dir);
    expect(r.stderr).toBe("");
    expect(r.code).toBe(1);
    expect(r.stdout.trimEnd().split("\n")).toEqual([
      `html     ${join(out, "a", "README.md")}.html`,
      `terminal ${join(out, "a", "README.md")}.txt`,
      "a/README.md:3: eaten: a bare <n> is read as an HTML tag and dropped",
      `html     ${join(out, "b", "README.md")}.html`,
      `terminal ${join(out, "b", "README.md")}.txt`,
      "refused: 1 finding",
      "  2 pages rendered",
      "next: judge each finding on its page",
    ]);
    const html = readFileSync(join(out, "a", "README.md.html"), "utf8");
    expect(html).toContain("<svg");
    expect(html).toContain('class="katex"');
    expect(html).toContain('<span class="katex-mathml"><math');
    expect(html).toContain(
      ".katex .katex-mathml{border:0;-webkit-clip-path:inset(50%);clip-path:inset(50%);",
    );
    expect(html).toContain("<code>&lt;n&gt;</code>");
    expect(html).toContain(`src="${pathToFileURL(join(dir, "a")).href}/fig.svg"`);
    expect(html).toContain('href="#steps"');
    expect(html).toContain('<h2 id="steps">Steps</h2>');
    expect(readFileSync(join(out, "a", "README.md.txt"), "utf8")).toContain("►");
    expect(readFileSync(join(out, "b", "README.md.html"), "utf8")).toContain("Only prose.");
  });

  test("a clean page exits 0 with the ok line, and --show prints the terminal view", () => {
    const dir = temp.dir("two-views-");
    const page = join(dir, "clean.md");
    writeFileSync(page, "# Clean\n\nOne `<n>` kept.\n");
    const r = run(["--out", dir, "--show", page]);
    expect(r.code).toBe(0);
    expect(Bun.stripANSI(r.stdout)).toContain("Clean");
    expect(r.stdout.trimEnd().split("\n").at(-1)).toBe(
      "ok: 1 page rendered, nothing changed in the rendering",
    );
  });
});
