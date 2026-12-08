export * as SessionContextUsage from "./session-context-usage.js"

import { Schema } from "effect"
import { NonNegativeInt, optional } from "./schema.js"

/** A part of the request: `instructions` are AGENTS.md, CLAUDE.md and memory files, `mcp` MCP and Code Mode. */
export const Section = Schema.Literals(["messages", "tools", "mcp", "system", "skills", "instructions"])
export type Section = typeof Section.Type

export const Info = Schema.Struct({
  window: NonNegativeInt.annotate({ description: "The largest prompt the model takes, or 0 when unknown." }),
  used: NonNegativeInt.annotate({ description: "The next request's size as automatic compaction counts it." }),
  auto: Schema.Boolean.annotate({ description: "Whether automatic compaction is on." }),
  threshold: NonNegativeInt.pipe(optional).annotateKey({
    description: "The size at which automatic compaction starts, when the window is known.",
  }),
  sections: Schema.Array(
    Schema.Struct({ key: Section, tokens: NonNegativeInt }).annotate({ identifier: "SessionContextUsage.Part" }),
  ).annotate({
    description: "Each part's estimated share of used, in this order. Messages take what the other parts leave.",
  }),
}).annotate({ identifier: "SessionContextUsage.Info" })
export type Info = typeof Info.Type
