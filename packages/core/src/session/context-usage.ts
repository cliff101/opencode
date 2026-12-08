export * as SessionContextUsage from "./context-usage.js"

import { Effect } from "effect"
import { Instance } from "../instance/service.js"
import { Plugin } from "../plugin/service.js"
import { SessionCompaction } from "./compaction.js"
import { SessionContext } from "./context.js"
import type { SessionSchema } from "./schema.js"

/** How much of its model's window the session's next request fills, by part; see `SessionCompaction.usage`. */
export const get = Effect.fn("SessionContextUsage.get")(function* (session: SessionSchema.Info) {
  const instances = yield* Instance.Service
  return yield* Effect.gen(function* () {
    yield* Plugin.awaitActivation
    const context = yield* SessionContext.Service
    const compaction = yield* SessionCompaction.Service
    return compaction.usage(yield* context.load(yield* context.select(session.id)))
  }).pipe(instances.provide(session))
})
