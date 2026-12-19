import { expect, test } from "bun:test"
import type {
  SessionInfo,
  SessionMessageAssistant,
  SessionMessageAssistantTool,
  SessionMessageInfo,
} from "@opencode/client/promise"
import { dict } from "@/runtime/i18n/en"
import { sessionMarkdown } from "./export-markdown"

const strings: Record<string, string> = dict

const fill = (key: string, params: Record<string, string | number> = {}) =>
  (strings[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params[name]))

// SAFETY: sessionMarkdown reads only the language's intl(), t() and plural(), backed here by the English strings.
const language = {
  intl: () => "en-US",
  t: fill,
  plural: (key: string, count: number) => fill(`${key}.${count === 1 ? "one" : "other"}`, { count }),
} as Parameters<typeof sessionMarkdown>[1]

// SAFETY: sessionMarkdown reads only the session's id, title and times.
const info = { id: "ses_1", title: "Fix the build", time: { created: 0, updated: 0 } } as SessionInfo

const step = (content: SessionMessageAssistant["content"], error?: string): SessionMessageAssistant => ({
  id: "msg_step",
  type: "assistant",
  agent: "build",
  model: { id: "model", providerID: "provider" },
  time: { created: 0 },
  content,
  error: error === undefined ? undefined : { type: "unknown", message: error },
})

// Only the name may reach the transcript: the input, output and error below must not.
const tool = (name: string, status: "completed" | "error"): SessionMessageAssistantTool => ({
  type: "tool",
  id: `call_${name}`,
  name,
  time: { created: 0 },
  state:
    status === "completed"
      ? { status, input: { filePath: "secret-input.ts" }, content: [{ type: "text", text: "secret output" }] }
      : { status, input: { command: "bun build" }, error: { type: "unknown", message: "secret failure" } },
})

test("writes prompts and replies, with thinking in full and tool calls by name only, in collapsed blocks", () => {
  const messages: SessionMessageInfo[] = [
    { id: "msg_1", type: "user", time: { created: 0 }, text: "Why does the build fail?" },
    step([
      { type: "reasoning", text: "Check the config first." },
      tool("read", "completed"),
      tool("grep", "completed"),
    ]),
    // A step whose thinking stayed private continues the same block of tool calls.
    step([{ type: "reasoning", text: "" }, tool("bash", "error")]),
    { id: "msg_2", type: "idle", time: { created: 0 }, outcome: "succeeded" },
    step([{ type: "text", text: "The `outDir` is missing." }]),
    {
      id: "msg_3",
      type: "shell",
      shellID: "sh_1",
      time: { created: 0 },
      command: "cat notes.md",
      status: "exited",
      output: { output: "```ts\nx\n```\n", cursor: 0, size: 0, truncated: false },
    },
    {
      id: "msg_4",
      type: "user",
      time: { created: 0 },
      text: "Fix it, see @a.ts",
      files: [
        { data: "", mime: "image/png", source: { type: "inline" }, name: "screenshot.png" },
        {
          data: "",
          mime: "text/plain",
          source: { type: "inline" },
          name: "a.ts",
          mention: { start: 12, end: 17, text: "@a.ts" },
        },
      ],
    },
    step([], "Rate limited\nretry later"),
  ]

  const markdown = sessionMarkdown({ info, messages }, language)
  const separator = "\n\n---\n\n"

  expect(markdown.slice(0, markdown.indexOf(separator))).toStartWith(
    "# Fix the build\n\n- Session ID: ses_1\n- Created: ",
  )
  expect(markdown.slice(markdown.indexOf(separator) + separator.length)).toBe(
    [
      "## User\n\nWhy does the build fail?",
      [
        "## Assistant",
        "<details>\n<summary>Thinking</summary>\n\nCheck the config first.\n\n</details>",
        "<details>\n<summary>Used 3 tools</summary>\n\n- `read`\n- `grep`\n- `bash`\n\n</details>",
        "The `outDir` is missing.",
      ].join("\n\n"),
      "## Shell\n\n````sh\n$ cat notes.md\n```ts\nx\n```\n````",
      "## User\n\nFix it, see @a.ts\n\n- Attachment: screenshot.png",
      "## Assistant\n\n> Error: Rate limited\n> retry later",
    ].join(separator) + "\n",
  )
})
