import type { SessionMessageAssistant, SessionMessageInfo } from "@opencode/client/promise"
import type { useLanguage } from "@/runtime/i18n/language"
import type { SessionExportData } from "./export"

type Language = Pick<ReturnType<typeof useLanguage>, "t" | "plural" | "intl">

type Part =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tools"; names: string[] }
  | { type: "error"; message: string }

type AssistantBlock = { type: "assistant"; parts: Part[] }

type Block =
  | { type: "user"; text: string; files: string[] }
  | { type: "shell"; command: string; output: string }
  | AssistantBlock

/**
 * The session as Markdown for people to read. Thinking and tool calls go in `<details>` blocks, which GitHub, VS Code
 * and Obsidian show collapsed; a tool call keeps only its name. The steps between two prompts share one Assistant
 * section, and tool calls in a row share one block, as the timeline groups them.
 */
export function sessionMarkdown(data: SessionExportData, language: Language) {
  const date = new Intl.DateTimeFormat(language.intl(), { dateStyle: "medium", timeStyle: "short" })

  const header = [
    `# ${data.info.title || data.info.id}`,
    [
      `- ${language.t("session.export.markdown.id", { id: data.info.id })}`,
      `- ${language.t("session.export.markdown.created", { date: date.format(data.info.time.created) })}`,
      `- ${language.t("session.export.markdown.updated", { date: date.format(data.info.time.updated) })}`,
    ].join("\n"),
  ].join("\n\n")

  return [header, ...transcript(data.messages).map((block) => renderBlock(block, language))].join("\n\n---\n\n") + "\n"
}

function transcript(messages: SessionMessageInfo[]) {
  return messages
    .reduce<Block[]>((blocks, message) => {
      if (message.type === "user") {
        blocks.push({
          type: "user",
          text: message.text.trim(),
          // A mentioned file already shows in the prompt text.
          files: (message.files ?? []).flatMap((file) => (file.mention ? [] : [file.name ?? file.mime])),
        })

        return blocks
      }

      if (message.type === "shell") {
        blocks.push({ type: "shell", command: message.command, output: message.output?.output ?? "" })

        return blocks
      }

      if (message.type !== "assistant") return blocks
      const last = blocks.at(-1)
      const block: AssistantBlock = last?.type === "assistant" ? last : { type: "assistant", parts: [] }

      if (block !== last) blocks.push(block)

      message.content.forEach((item) => appendPart(block.parts, item))

      if (message.error) block.parts.push({ type: "error", message: message.error.message })

      return blocks
    }, [])
    .filter((block) => block.type !== "assistant" || block.parts.length > 0)
}

function appendPart(parts: Part[], item: SessionMessageAssistant["content"][number]) {
  if (item.type === "tool") {
    const last = parts.at(-1)

    if (last?.type === "tools") {
      last.names.push(item.name)

      return
    }

    parts.push({ type: "tools", names: [item.name] })

    return
  }

  // Some providers keep their thinking private and stream only an empty placeholder for it.
  if (!item.text.trim()) return

  parts.push({ type: item.type === "reasoning" ? "thinking" : "text", text: item.text.trim() })
}

function renderBlock(block: Block, language: Language) {
  if (block.type === "user")
    return [
      `## ${language.t("session.export.markdown.user")}`,
      block.text,
      block.files.map((name) => `- ${language.t("session.export.markdown.attachment", { name })}`).join("\n"),
    ]
      .filter(Boolean)
      .join("\n\n")

  if (block.type === "shell")
    return [
      `## ${language.t("session.export.markdown.shell")}`,
      fence(`$ ${block.command}\n${block.output}`.trimEnd()),
    ].join("\n\n")

  return [
    `## ${language.t("session.export.markdown.assistant")}`,
    ...block.parts.map((part) => renderPart(part, language)),
  ].join("\n\n")
}

function renderPart(part: Part, language: Language) {
  if (part.type === "text") return part.text

  if (part.type === "thinking") return details(language.t("session.export.markdown.thinking"), part.text)

  if (part.type === "tools")
    return details(
      language.plural("session.export.markdown.tools", part.names.length),
      part.names.map((name) => `- \`${name}\``).join("\n"),
    )

  return language
    .t("session.export.markdown.error", { message: part.message })
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")
}

/** A block viewers show collapsed. The blank lines around the body make them render it as Markdown, not raw text. */
function details(summary: string, body: string) {
  return `<details>\n<summary>${summary}</summary>\n\n${body}\n\n</details>`
}

/** A code fence longer than any run of backticks in the text, so output that holds a fence cannot close it early. */
function fence(text: string) {
  const longest = (text.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0)
  const marks = "`".repeat(Math.max(3, longest + 1))

  return `${marks}sh\n${text}\n${marks}`
}
