import { describe, expect, test } from "bun:test"
import type { SessionContextUsageInfo } from "@opencode/client/promise"
import {
  clampThreshold,
  createAutoCompactState,
  createCompactState,
  createContextUsageState,
  selectAutoCompact,
  selectCompacting,
  selectContextUsage,
  transitionAutoCompact,
  transitionCompact,
  transitionContextUsage,
  type AutoCompactEvent,
  type AutoCompactState,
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

function autoAfter(...events: AutoCompactEvent[]) {
  return events.reduce<AutoCompactState>(
    (state, event) => transitionAutoCompact(state, event).state,
    createAutoCompactState(),
  )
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
    const failed = usageAfter({ type: "target.synced", target: target("a", "1") }, { type: "usage.failed", attempt: 1 })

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

  test("a refresh reads the same history again and keeps the shown usage meanwhile", () => {
    const ready = usageAfter(
      { type: "target.synced", target: target("a", "1") },
      { type: "usage.loaded", attempt: 1, usage: usage(30_000) },
    )

    const refreshed = transitionContextUsage(ready, { type: "usage.refresh" })

    expect(refreshed.effects).toEqual([{ type: "usage.fetch", attempt: 2, sessionID: "ses_a" }])
    expect(selectContextUsage(refreshed.state)).toEqual(usage(30_000))
    expect(transitionContextUsage(createContextUsageState(), { type: "usage.refresh" }).effects).toEqual([])
  })
})

describe("transitionAutoCompact", () => {
  const at = (auto: boolean, threshold: number): SessionContextUsageInfo => ({
    ...usage(30_000),
    auto,
    threshold: threshold * 1_000,
  })

  test("shows the server's setting, or the default threshold where the window is unknown", () => {
    expect(selectAutoCompact(createAutoCompactState(), at(true, 84))).toEqual({ auto: true, threshold: 84 })
    expect(selectAutoCompact(createAutoCompactState(), { ...at(false, 84), window: 0, threshold: undefined })).toEqual({
      auto: false,
      threshold: 97,
    })
  })

  test("a threshold is written whole and within 20% to 97%; a value that is not a number writes nothing", () => {
    expect(clampThreshold(12)).toBe(20)
    expect(clampThreshold(99)).toBe(97)
    expect(clampThreshold(55.4)).toBe(55)
    expect(clampThreshold(Number.NaN)).toBeUndefined()

    const changed = transitionAutoCompact(createAutoCompactState(), {
      type: "setting.changed",
      change: { threshold: 150 },
    })

    expect(changed.effects).toEqual([{ type: "setting.write", attempt: 1, change: { threshold: 97 } }])

    const ignored = transitionAutoCompact(createAutoCompactState(), {
      type: "setting.changed",
      change: { threshold: Number.NaN },
    })

    expect(ignored).toEqual({ state: createAutoCompactState(), effects: [] })
  })

  test("a saved change shows until the usage reports it, read again on a schedule", () => {
    const saved = transitionAutoCompact(autoAfter({ type: "setting.changed", change: { threshold: 80 } }), {
      type: "setting.saved",
      attempt: 1,
    })

    expect(saved.effects).toEqual([{ type: "check.schedule", attempt: 1, delay: 250 }])
    // The server has not applied it yet.
    expect(transitionAutoCompact(saved.state, { type: "usage.loaded", usage: at(true, 97) }).state).toBe(saved.state)
    expect(selectAutoCompact(saved.state, at(true, 97))).toEqual({ auto: true, threshold: 80 })

    const due = transitionAutoCompact(saved.state, { type: "check.due", attempt: 1 })
    expect(due.effects).toEqual([{ type: "usage.refresh" }, { type: "check.schedule", attempt: 1, delay: 750 }])

    expect(transitionAutoCompact(due.state, { type: "usage.loaded", usage: at(true, 80) })).toEqual({
      state: { status: "idle", issued: 1 },
      effects: [{ type: "check.cancel" }],
    })
  })

  test("a change the usage never reports, as under a project's own setting, gives way to the server's", () => {
    const last = autoAfter(
      { type: "setting.changed", change: { auto: false } },
      { type: "setting.saved", attempt: 1 },
      { type: "check.due", attempt: 1 },
      { type: "check.due", attempt: 1 },
    )

    const given = transitionAutoCompact(last, { type: "check.due", attempt: 1 })

    expect(given).toEqual({ state: { status: "idle", issued: 1 }, effects: [{ type: "usage.refresh" }] })
    expect(selectAutoCompact(given.state, at(true, 97))).toEqual({ auto: true, threshold: 97 })
  })

  test("a newer change supersedes one on its way, and both show meanwhile", () => {
    const first = autoAfter({ type: "setting.changed", change: { auto: true } })
    const second = transitionAutoCompact(first, { type: "setting.changed", change: { threshold: 60 } })

    expect(second.effects).toEqual([{ type: "setting.write", attempt: 2, change: { threshold: 60 } }])
    expect(selectAutoCompact(second.state, at(false, 97))).toEqual({ auto: true, threshold: 60 })
    expect(transitionAutoCompact(second.state, { type: "setting.saved", attempt: 1 }).state).toBe(second.state)
  })

  test("a failed write reports why and shows the server's setting again", () => {
    const saving = autoAfter({ type: "setting.changed", change: { auto: false } })

    expect(transitionAutoCompact(saving, { type: "setting.failed", attempt: 1, message: "denied" })).toEqual({
      state: { status: "idle", issued: 1 },
      effects: [{ type: "toast.setting-failed", message: "denied" }, { type: "usage.refresh" }],
    })
  })

  test("disposing cancels a scheduled read", () => {
    const confirming = autoAfter(
      { type: "setting.changed", change: { auto: false } },
      { type: "setting.saved", attempt: 1 },
    )

    expect(transitionAutoCompact(confirming, { type: "disposed" }).effects).toEqual([{ type: "check.cancel" }])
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
