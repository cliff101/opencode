import { describe, expect, test } from "bun:test"
import type { SessionContextUsageInfo } from "@opencode/client/promise"
import {
  createCompactState,
  createContextUsageState,
  selectCompacting,
  selectContextUsage,
  transitionCompact,
  transitionContextUsage,
  type CompactEvent,
  type CompactState,
  type ContextUsageEvent,
  type ContextUsageState,
  type ContextUsageTarget,
} from "./usage-machine"

const usage = (used: number): SessionContextUsageInfo => ({
  window: 100_000,
  used,
  auto: true,
  threshold: 84_000,
  sections: [{ key: "messages", tokens: used }],
})

const target = (sessionKey: string, revision: string): ContextUsageTarget => ({
  sessionKey,
  sessionID: `ses_${sessionKey}`,
  revision,
})

function usageAfter(...events: ContextUsageEvent[]) {
  return events.reduce<ContextUsageState>(
    (state, event) => transitionContextUsage(state, event).state,
    createContextUsageState(),
  )
}

function compactAfter(...events: CompactEvent[]) {
  return events.reduce<CompactState>((state, event) => transitionCompact(state, event).state, createCompactState())
}

describe("transitionContextUsage", () => {
  test("loads the routed session's usage and ignores a sync to the same revision", () => {
    const synced: ContextUsageEvent = { type: "target.synced", target: target("a", "1") }
    const first = transitionContextUsage(createContextUsageState(), synced)

    expect(first.effects).toEqual([{ type: "usage.fetch", attempt: 1, sessionID: "ses_a" }])
    expect(transitionContextUsage(first.state, synced).state).toBe(first.state)

    const ready = transitionContextUsage(first.state, { type: "usage.loaded", attempt: 1, usage: usage(30_000) }).state

    expect(selectContextUsage(ready)).toEqual(usage(30_000))
  })

  test("a new revision keeps the shown usage while it loads, aborts the request it replaces and drops its result", () => {
    const loading = usageAfter(
      { type: "target.synced", target: target("a", "1") },
      { type: "usage.loaded", attempt: 1, usage: usage(30_000) },
      { type: "target.synced", target: target("a", "2") },
    )

    expect(selectContextUsage(loading)).toEqual(usage(30_000))

    const replaced = transitionContextUsage(loading, { type: "target.synced", target: target("a", "3") })

    expect(replaced.effects).toEqual([
      { type: "usage.abort", attempt: 2 },
      { type: "usage.fetch", attempt: 3, sessionID: "ses_a" },
    ])
    expect(transitionContextUsage(replaced.state, { type: "usage.loaded", attempt: 2, usage: usage(1) }).state).toBe(
      replaced.state,
    )
  })

  test("another session's usage is never shown while this one loads", () => {
    const other = usageAfter(
      { type: "target.synced", target: target("a", "1") },
      { type: "usage.loaded", attempt: 1, usage: usage(30_000) },
      { type: "target.synced", target: target("b", "1") },
    )

    expect(selectContextUsage(other)).toBeUndefined()
  })

  test("a failure ends in a state and a later revision loads again", () => {
    const failed = usageAfter(
      { type: "target.synced", target: target("a", "1") },
      { type: "usage.failed", attempt: 1 },
    )

    expect(failed.status).toBe("failed")
    expect(selectContextUsage(failed)).toBeUndefined()
    expect(transitionContextUsage(failed, { type: "target.synced", target: target("a", "2") }).effects).toEqual([
      { type: "usage.fetch", attempt: 2, sessionID: "ses_a" },
    ])
  })

  test("leaving the session or disposing aborts the request in flight", () => {
    const loading = usageAfter({ type: "target.synced", target: target("a", "1") })

    expect(transitionContextUsage(loading, { type: "target.synced" })).toEqual({
      state: { status: "idle", issued: 1 },
      effects: [{ type: "usage.abort", attempt: 1 }],
    })
    expect(transitionContextUsage(loading, { type: "disposed" }).effects).toEqual([{ type: "usage.abort", attempt: 1 }])
  })
})

describe("transitionCompact", () => {
  test("a second click while the request is on its way queues no second summary", () => {
    const requested: CompactEvent = { type: "compact.requested", sessionID: "ses_a" }
    const first = transitionCompact(createCompactState(), requested)

    expect(first.effects).toEqual([{ type: "compact.request", attempt: 1, sessionID: "ses_a" }])
    expect(selectCompacting(first.state)).toBe(true)
    expect(transitionCompact(first.state, requested)).toEqual({ state: first.state, effects: [] })
    expect(selectCompacting(compactAfter(requested, { type: "compact.queued", attempt: 1 }))).toBe(false)
  })

  test("a failure frees the button and reports why", () => {
    const requesting = compactAfter({ type: "compact.requested", sessionID: "ses_a" })

    expect(transitionCompact(requesting, { type: "compact.failed", attempt: 1, message: "busy" })).toEqual({
      state: { status: "idle", issued: 1 },
      effects: [{ type: "toast.compact-failed", message: "busy" }],
    })
    expect(transitionCompact(requesting, { type: "compact.failed", attempt: 2 }).state).toBe(requesting)
  })
})
