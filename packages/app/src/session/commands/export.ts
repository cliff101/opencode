import type { SessionInfo, SessionMessageInfo } from "@opencode/client/promise"
import type { ServerApi } from "@/runtime/server/api"
import type { Platform } from "@/runtime/platform/platform"
import { sessionMarkdown } from "./export-markdown"

export type SessionExportData = {
  info: SessionInfo
  messages: SessionMessageInfo[]
}

/** JSON keeps every record for re-import and tools; Markdown is a transcript for people to read. */
export type SessionExportFormat = "json" | "markdown"

export type SessionExportFile = {
  filename: string
  content: string
  type: string
}

/** Bounds each request rather than the whole export, so a long history with large media still exports. */
export const EXPORT_REQUEST_TIMEOUT_MS = 60_000

export async function fetchSessionExport(input: {
  sessionID: string
  api: Pick<ServerApi, "session" | "message">
  signal?: AbortSignal
}): Promise<SessionExportData> {
  const signal = () =>
    input.signal
      ? AbortSignal.any([input.signal, AbortSignal.timeout(EXPORT_REQUEST_TIMEOUT_MS)])
      : AbortSignal.timeout(EXPORT_REQUEST_TIMEOUT_MS)

  const [info, first] = await Promise.all([
    input.api.session.get({ sessionID: input.sessionID }, { signal: signal() }),
    input.api.message.list(
      { sessionID: input.sessionID, limit: 200, order: "asc" },
      { mediaRefs: false, signal: signal() },
    ),
  ])

  const pages = [first]

  while (pages.at(-1)?.cursor.next) {
    pages.push(
      await input.api.message.list(
        {
          sessionID: input.sessionID,
          limit: 200,
          cursor: pages.at(-1)!.cursor.next ?? undefined,
        },
        { mediaRefs: false, signal: signal() },
      ),
    )
  }

  return {
    info,
    messages: pages.flatMap((page) => page.data),
  }
}

export function sessionExportFilename(
  session: { id: string; title?: string; slug?: string },
  format: SessionExportFormat,
) {
  const name = session.title || session.slug || session.id

  const clean = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gi, "-")
    .slice(0, 250)
    .replace(/^-+|-+$/g, "")

  return `${clean || session.id}.${format === "markdown" ? "md" : "json"}`
}

export function sessionExportFile(
  data: SessionExportData,
  format: SessionExportFormat,
  language: Parameters<typeof sessionMarkdown>[1],
): SessionExportFile {
  const filename = sessionExportFilename(data.info, format)

  if (format === "markdown") return { filename, content: sessionMarkdown(data, language), type: "text/markdown" }

  return { filename, content: JSON.stringify(data, null, 2), type: "application/json" }
}

export function downloadSessionExport(file: SessionExportFile) {
  const blob = new Blob([file.content], { type: file.type })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = file.filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

export async function saveSessionExport(file: SessionExportFile, platform: Pick<Platform, "saveFile">) {
  if (!platform.saveFile) {
    downloadSessionExport(file)

    return true
  }

  return platform.saveFile({ defaultPath: file.filename }, file.content)
}
