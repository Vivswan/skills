// The scripted ACP reviewers run-review's tests launch: the verdicts a stub returns, the turns it
// plays per STUB_MODE, and the fake CLI reviewer and git beside them, shared by the test files
// that pin what the launcher prints for each.

import { CLAUDE_MODES, CODEX_MODES } from "./run-review-harness";

export const BIG_VERDICT_BYTES = 262144;

/** The verdict object the report format asks for, as each stub reviewer reports it. */
function verdictFor(reviewer: string) {
  return {
    blocking: [],
    non_blocking: [
      { where: "src/a.ts:3", claim: "misleading name", evidence: `${reviewer} read it` },
    ],
    unverified: [
      {
        where: "src/a.ts:12",
        claim: "the default page size of the provider is 50",
        evidence: `${reviewer} found no page that states it`,
      },
    ],
    recorded_not_built: ["a bound for a caller that does not exist"],
    summary: `${reviewer.toUpperCase()} VERDICT: correct, no blocking findings`,
  };
}
export const CODEX_VERDICT = verdictFor("codex");
export const CLAUDE_VERDICT = verdictFor("claude");
export const COPILOT_VERDICT = verdictFor("copilot");

/** One line of the capture acp.mts writes for a session update. */
export function acpUpdate(update: Record<string, unknown>): string {
  return JSON.stringify({ event: "update", update });
}

/** A codex read, as the capture holds it: announced, then completed. */
export const ACP_TOOL_LINE = `${acpUpdate({
  sessionUpdate: "tool_call",
  toolCallId: "call-1",
  title: "cat src/a.ts",
  kind: "read",
  status: "in_progress",
})}\n${acpUpdate({ sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "completed" })}`;

/** The verdict as one message chunk. */
export const ACP_VERDICT_LINE = acpUpdate({
  sessionUpdate: "agent_message_chunk",
  content: { type: "text", text: JSON.stringify(CODEX_VERDICT) },
});

/** The turn's end. */
export const ACP_STOP_LINE = JSON.stringify({ event: "stop", stopReason: "end_turn" });

/** The verdict as the stub's final message. */
export const VERDICT_TEXT = JSON.stringify(CODEX_VERDICT);

/** A file read that asks, as codex's does. */
export const READ_STEP = {
  type: "tool",
  title: "cat src/a.ts",
  kind: "read",
  permission: true,
  output: "one",
};

/** codex's verdict as its final message. */
export const VERDICT_STEP = { type: "message", text: VERDICT_TEXT };

/** codex reading every page the prompt's companion block names, in one shell command. */
export const PAGES_STEP = { type: "pages", via: "shell" };

/** claude reading every named page, one Read each. */
export const CLAUDE_PAGES_STEP = { type: "pages" };

/** A command that asks: allowed inside the snapshot copy, refused under codex's own sandbox. */
const EXEC_STEP = {
  type: "tool",
  title: "git --no-pager diff --cached",
  kind: "execute",
  permission: true,
};

/** The hosted web search as codex-acp reports it: a search whose rawInput carries codex's item, never asking. */
const WEB_SEARCH_STEP = {
  type: "tool",
  title: "Web search",
  kind: "search",
  rawInput: {
    type: "webSearch",
    id: "ws-1",
    query: "",
    action: { type: "search", query: null, queries: ["example provider default page size"] },
  },
};

/** codex's request_permissions grant as codex-acp reports it: kind other, the profile in rawInput, continuing on refusal. */
const GRANT_STEP = {
  type: "tool",
  title: "Additional sandbox permissions",
  kind: "other",
  permission: true,
  onReject: "continue",
  rawInput: {
    permissions: { network: { enabled: true }, fileSystem: null },
    cwd: "/repo",
    environmentId: "env-1",
  },
};

/** The same grant with a filesystem part on a literal path, which the locations name. */
const GRANT_PATH_STEP = {
  ...GRANT_STEP,
  locations: [{ path: "src/a.ts" }],
  rawInput: {
    permissions: {
      network: { enabled: true },
      fileSystem: { read: null, write: ["src/a.ts"] },
    },
    cwd: "/repo",
    environmentId: "env-1",
  },
};

/** The same grant with a filesystem part on a special path, which the locations never name. */
const GRANT_TOKEN_STEP = {
  ...GRANT_STEP,
  rawInput: {
    permissions: {
      network: { enabled: true },
      fileSystem: {
        read: null,
        write: null,
        entries: [
          {
            path: { type: "special", value: { kind: "project_roots", subpath: null } },
            access: "write",
          },
        ],
      },
    },
    cwd: "/repo",
    environmentId: "env-1",
  },
};

/** An MCP tool call as codex-acp reports it: an execute whose rawInput names the server and the tool. */
const MCP_STEP = {
  type: "tool",
  title: "mcp.docs.lookup",
  kind: "execute",
  rawInput: { server: "docs", tool: "lookup", arguments: { query: "page size" } },
};

/** The same lookup as claude-agent-acp reports it: kind other, the tool's own arguments as rawInput. */
const CLAUDE_MCP_STEP = {
  type: "tool",
  title: "mcp__docs__lookup",
  kind: "other",
  rawInput: { query: "page size" },
};

/** Any other request of kind other, which no confinement allows. */
const OTHER_STEP = { type: "tool", title: "Generate image", kind: "other", permission: true };

/** A file edit that asks: refused under every confinement. */
const EDIT_STEP = {
  type: "tool",
  title: "apply_patch",
  kind: "edit",
  permission: true,
  locations: [{ path: "src/a.ts" }],
};

/** The same edit, its permission request naming the call by id alone. */
const BARE_EDIT_STEP = { ...EDIT_STEP, askBare: true };

/** The turn's end. */
export const END = { type: "stop", reason: "end_turn" };

/** A reasoning chunk. */
const THINK = { type: "thought", text: "still reading" };

/** One scripted turn under an adapter's modes, codex's unless `extra` says otherwise, whose current mode is never the
 * one the review needs, so the launch must set it. CODEX_SCENARIOS and CLAUDE_SCENARIOS key these by the STUB_MODE a
 * run names; the stub plays one per session/prompt. */
export function acpScenario(turn: unknown[], extra: Record<string, unknown> = {}): unknown {
  return { modes: CODEX_MODES, expectMode: "read-only", turns: [turn], ...extra };
}

export const CODEX_SCENARIOS: Record<string, unknown> = {
  ok: acpScenario([
    { type: "thought", text: "thinking" },
    { type: "message", text: "intermediate narration" },
    READ_STEP,
    PAGES_STEP,
    { type: "message", text: VERDICT_TEXT, chunks: 3 },
    END,
  ]),
  // A command: allowed inside the snapshot copy, refused under codex's own sandbox.
  execute: acpScenario([EXEC_STEP, PAGES_STEP, { type: "message", text: VERDICT_TEXT }, END]),
  // A fact that lives on a provider's page: the web search beside a read of the change, and alone.
  websearch: acpScenario([
    WEB_SEARCH_STEP,
    READ_STEP,
    PAGES_STEP,
    { type: "message", text: VERDICT_TEXT },
    END,
  ]),
  searchonly: acpScenario([WEB_SEARCH_STEP, { type: "message", text: VERDICT_TEXT }, END]),
  // An MCP lookup alone: a server answered, the change went unread.
  mcponly: acpScenario([MCP_STEP, { type: "message", text: VERDICT_TEXT }, END]),
  // A sandbox-permission grant: allowed inside the snapshot copy, refused under codex's own sandbox, the turn going on.
  grant: acpScenario([
    READ_STEP,
    PAGES_STEP,
    GRANT_STEP,
    { type: "message", text: VERDICT_TEXT },
    END,
  ]),
  // The same grant with a filesystem part: refused inside the copy too, since it would let edits through unasked.
  grantpath: acpScenario([
    READ_STEP,
    PAGES_STEP,
    GRANT_PATH_STEP,
    { type: "message", text: VERDICT_TEXT },
    END,
  ]),
  granttoken: acpScenario([
    READ_STEP,
    PAGES_STEP,
    GRANT_TOKEN_STEP,
    { type: "message", text: VERDICT_TEXT },
    END,
  ]),
  // Another request of kind other: refused everywhere.
  other: acpScenario([OTHER_STEP, { type: "message", text: VERDICT_TEXT }, END]),
  // A file edit: refused under both; the stub, like codex, ends the turn on a refusal.
  edit: acpScenario([READ_STEP, EDIT_STEP, { type: "message", text: VERDICT_TEXT }, END]),
  // The same edit, its permission request naming the call by id alone: the announcement says what it is.
  bareedit: acpScenario([READ_STEP, BARE_EDIT_STEP, { type: "message", text: VERDICT_TEXT }, END]),
  // codex without a schema puts a sentence before the object, in the same message.
  narrated: acpScenario([
    READ_STEP,
    PAGES_STEP,
    { type: "message", text: `Done reading; the change holds.${VERDICT_TEXT}` },
    END,
  ]),
  // Narration first, reasoning second: the rows keep that order.
  ordered: acpScenario([
    { type: "message", text: "I will read" },
    { type: "thought", text: "inspect a.ts" },
    READ_STEP,
    PAGES_STEP,
    { type: "message", text: VERDICT_TEXT },
    END,
  ]),
  preamble: acpScenario([{ type: "message", text: VERDICT_TEXT }, END]),
  prose: acpScenario([
    READ_STEP,
    { type: "message", text: "CODEX VERDICT: correct, no blocking findings" },
    END,
  ]),
  badshape: acpScenario([
    READ_STEP,
    { type: "message", text: JSON.stringify({ blocking: [], summary: "no non_blocking key" }) },
    END,
  ]),
  onemissing: acpScenario([
    READ_STEP,
    { type: "message", text: JSON.stringify({ ...CODEX_VERDICT, summary: undefined }) },
    END,
  ]),
  // A reviewer wrapped a well-formed verdict in an outer object.
  // The old message blamed the empty blocking array, and the builder read three captures by hand.
  wrapped: acpScenario([
    READ_STEP,
    { type: "message", text: JSON.stringify({ verdict: CODEX_VERDICT }) },
    END,
  ]),
  blank: acpScenario([READ_STEP, { type: "message", text: "" }, END]),
  big: acpScenario([
    READ_STEP,
    PAGES_STEP,
    {
      type: "message",
      text: JSON.stringify({ ...CODEX_VERDICT, summary: "x".repeat(BIG_VERDICT_BYTES) }),
      chunks: 64,
    },
    END,
  ]),
  cut: acpScenario([
    { type: "thought", text: "thinking" },
    { type: "exit", code: 0 },
  ]),
  crash: acpScenario([READ_STEP, { type: "exit", code: 7 }]),
  maxtokens: acpScenario([
    READ_STEP,
    { type: "message", text: "half a" },
    { type: "stop", reason: "max_tokens" },
  ]),
  nomodes: { modes: null, turns: [[]] },
  othermodes: {
    modes: {
      ...CODEX_MODES,
      availableModes: CODEX_MODES.availableModes.filter((mode) => mode.id !== "read-only"),
    },
    turns: [[]],
  },
  stall: acpScenario([READ_STEP, { type: "sleep", ms: 300000 }]),
  trickle: acpScenario([
    ...Array.from({ length: 6 }, () => [THINK, { type: "sleep", ms: 300 }]).flat(),
    READ_STEP,
    PAGES_STEP,
    { type: "message", text: VERDICT_TEXT },
    END,
  ]),
  slow: acpScenario([
    { type: "sleep", ms: 1000 },
    READ_STEP,
    PAGES_STEP,
    { type: "message", text: VERDICT_TEXT },
    END,
  ]),
};

export const PLAN = { modes: CLAUDE_MODES, expectMode: "plan" };
export const CLAUDE_VERDICT_TEXT = JSON.stringify(CLAUDE_VERDICT);
export const UNASKED_READ = { type: "tool", title: "Read src/a.ts", kind: "read", output: "one" };
const PLAN_APPROVAL = {
  type: "tool",
  title: "Approve Plan",
  kind: "switch_mode",
  permission: true,
  onReject: "cancel",
};
export const CLAUDE_SCENARIOS: Record<string, unknown> = {
  // Plan mode: the read runs unasked, so no permission row precedes the verdict.
  ok: acpScenario(
    [
      { type: "message", text: "looking around" },
      UNASKED_READ,
      CLAUDE_PAGES_STEP,
      { type: "message", text: CLAUDE_VERDICT_TEXT },
      END,
    ],
    PLAN,
  ),
  // The plan approval is the one request plan mode makes; refused, claude ends the turn cancelled.
  planapproval: acpScenario(
    [UNASKED_READ, PLAN_APPROVAL, { type: "message", text: CLAUDE_VERDICT_TEXT }, END],
    PLAN,
  ),
  // claude's web tools arrive as ACP's fetch kind, its MCP tools as other: a reach for a server, no read of the change.
  fetchonly: acpScenario(
    [
      { type: "tool", title: "WebFetch https://example.com/docs", kind: "fetch", output: "page" },
      { type: "message", text: CLAUDE_VERDICT_TEXT },
      END,
    ],
    PLAN,
  ),
  mcponly: acpScenario(
    [CLAUDE_MCP_STEP, { type: "message", text: CLAUDE_VERDICT_TEXT }, END],
    PLAN,
  ),
};

export const FAKE_COPILOT = `#!/usr/bin/env bash
violate() { echo "$*" >> "\${STUB_VIOLATIONS}"; }
ro='-s --available-tools=view,rg,glob --deny-tool=write --deny-tool=shell --disable-builtin-mcps'
if [ "$1" != "-p" ] || [ "$3 $4 $5 $6 $7" != "$ro" ] || [ "$#" -lt 7 ]; then
  violate "copilot argv: $*"; exit 64
fi
printf '%s' "$2" > "\${STUB_PROMPT_COPY}"
# The rest is --add-dir pairs alone, each dir one line of STUB_ADD_DIRS.
shift 7
dirs=''
while [ "$#" -gt 0 ]; do
  if [ "$1" != "--add-dir" ] || [ "$#" -lt 2 ]; then violate "copilot argv tail: $*"; exit 64; fi
  dirs+="$2"$'\\n'; shift 2
done
if [ -n "\${STUB_ADD_DIRS:-}" ]; then printf '%s' "$dirs" > "\${STUB_ADD_DIRS}"; fi
case "\${STUB_MODE:-ok}" in
  ok) echo '${JSON.stringify(COPILOT_VERDICT)}';;
  fenced) printf '\\x60\\x60\\x60json\\n%s\\n\\x60\\x60\\x60\\n' '${JSON.stringify(COPILOT_VERDICT)}';;
  extrakey) echo '${JSON.stringify({ ...COPILOT_VERDICT, severity: "high" })}';;
  twoextra) echo '${JSON.stringify({ ...COPILOT_VERDICT, severity: "high", confidence: 1 })}';;
  extrafindingkey) echo '${JSON.stringify({ ...COPILOT_VERDICT, blocking: [{ where: "x", claim: "c", evidence: "e", severity: "high" }] })}';;
  prose) echo "COPILOT VERDICT: correct";;
  blank) printf '   \\n';;
esac
exit "\${STUB_EXIT:-0}"
`;

const REAL_GIT = Bun.which("git");
if (REAL_GIT === null) throw new Error("git is not installed");
export const FAKE_GIT = `#!/usr/bin/env bash
# The snapshot runs git through PATH, so this stub can fail the subcommand STUB_GIT_FAIL names
# midway; every other call goes to the machine's git.
for arg in "$@"; do
  if [ -n "\${STUB_GIT_FAIL:-}" ] && [ "$arg" = "\${STUB_GIT_FAIL}" ]; then echo "fatal: disk full" >&2; exit 128; fi
done
exec "${REAL_GIT}" "$@"
`;
