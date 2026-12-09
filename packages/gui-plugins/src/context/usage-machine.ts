import type { SessionContextUsageInfo } from "@opencode/client/promise"

// --- Context usage ---

/** Where the usage is read from: a session's history at one revision. */
export type ContextUsageTarget = { readonly sessionKey: string; readonly sessionID: string; readonly revision: string }

/**
 * The routed session's context usage, read again whenever its history changes. A refresh of the same session keeps
 * the usage it has, so the panel does not blank while the next one loads.
 */
export type ContextUsageState =
  | { readonly status: "idle"; readonly issued: number }
  | {
      readonly status: "loading"
      readonly issued: number
      readonly target: ContextUsageTarget
      readonly usage?: SessionContextUsageInfo
    }
  | {
      readonly status: "ready"
      readonly issued: number
      readonly target: ContextUsageTarget
      readonly usage: SessionContextUsageInfo
    }
  | { readonly status: "failed"; readonly issued: number; readonly target: ContextUsageTarget }
  | { readonly status: "disposed" }

export type ContextUsageEvent =
  | { readonly type: "target.synced"; readonly target?: ContextUsageTarget }
  | { readonly type: "usage.refresh" }
  | { readonly type: "usage.loaded"; readonly attempt: number; readonly usage: SessionContextUsageInfo }
  | { readonly type: "usage.failed"; readonly attempt: number }
  | { readonly type: "disposed" }

export type ContextUsageEffect =
  | { readonly type: "usage.fetch"; readonly attempt: number; readonly sessionID: string }
  | { readonly type: "usage.abort"; readonly attempt: number }

export type ContextUsageTransition = {
  readonly state: ContextUsageState
  readonly effects: readonly ContextUsageEffect[]
}

export function createContextUsageState(): ContextUsageState {
  return { status: "idle", issued: 0 }
}

export function transitionContextUsage(state: ContextUsageState, event: ContextUsageEvent): ContextUsageTransition {
  if (state.status === "disposed") return { state, effects: [] }
  const abort = state.status === "loading" ? [{ type: "usage.abort", attempt: state.issued } as const] : []

  if (event.type === "disposed") return { state: { status: "disposed" }, effects: abort }

  if (event.type === "target.synced") {
    if (!event.target) {
      if (state.status === "idle") return { state, effects: [] }

      return { state: { status: "idle", issued: state.issued }, effects: abort }
    }

    if (state.status !== "idle" && sameTarget(state.target, event.target)) return { state, effects: [] }
    const attempt = state.issued + 1
    const loading = { status: "loading", issued: attempt, target: event.target } as const

    // Another session's usage is not this one's: only a refresh of the same session shows the last usage meanwhile.
    const kept =
      state.status !== "idle" && state.status !== "failed" && state.target.sessionKey === event.target.sessionKey
        ? state.usage
        : undefined

    return {
      state: kept ? { ...loading, usage: kept } : loading,
      effects: [...abort, { type: "usage.fetch", attempt, sessionID: event.target.sessionID }],
    }
  }

  // A changed setting changes the usage of the same history: read it again, keeping the last one meanwhile.
  if (event.type === "usage.refresh") {
    if (state.status === "idle") return { state, effects: [] }
    const attempt = state.issued + 1
    const loading = { status: "loading", issued: attempt, target: state.target } as const
    const kept = state.status === "failed" ? undefined : state.usage

    return {
      state: kept ? { ...loading, usage: kept } : loading,
      effects: [...abort, { type: "usage.fetch", attempt, sessionID: state.target.sessionID }],
    }
  }

  if (state.status !== "loading" || event.attempt !== state.issued) return { state, effects: [] }

  if (event.type === "usage.loaded") {
    return { state: { status: "ready", issued: state.issued, target: state.target, usage: event.usage }, effects: [] }
  }

  return { state: { status: "failed", issued: state.issued, target: state.target }, effects: [] }
}

/** The usage to show: the loaded one, or the last one of the same session while the next loads. */
export function selectContextUsage(state: ContextUsageState) {
  if (state.status === "ready" || state.status === "loading") return state.usage
}

function sameTarget(a: ContextUsageTarget, b: ContextUsageTarget) {
  return a.sessionKey === b.sessionKey && a.sessionID === b.sessionID && a.revision === b.revision
}

// --- Compact session ---

/** The compaction request the panel's button sends; the summary itself then shows in the session's history. */
export type CompactState =
  | { readonly status: "idle"; readonly issued: number }
  | { readonly status: "requesting"; readonly issued: number; readonly sessionID: string }
  | { readonly status: "disposed" }

export type CompactEvent =
  | { readonly type: "compact.requested"; readonly sessionID: string }
  | { readonly type: "compact.queued"; readonly attempt: number }
  | { readonly type: "compact.failed"; readonly attempt: number; readonly message?: string }
  | { readonly type: "disposed" }

export type CompactEffect =
  | { readonly type: "compact.request"; readonly attempt: number; readonly sessionID: string }
  | { readonly type: "toast.compact-failed"; readonly message?: string }

export type CompactTransition = { readonly state: CompactState; readonly effects: readonly CompactEffect[] }

export function createCompactState(): CompactState {
  return { status: "idle", issued: 0 }
}

export function transitionCompact(state: CompactState, event: CompactEvent): CompactTransition {
  if (state.status === "disposed") return { state, effects: [] }

  if (event.type === "disposed") return { state: { status: "disposed" }, effects: [] }

  if (event.type === "compact.requested") {
    // A second click while the first request is on its way would queue a second summary.
    if (state.status === "requesting") return { state, effects: [] }
    const attempt = state.issued + 1

    return {
      state: { status: "requesting", issued: attempt, sessionID: event.sessionID },
      effects: [{ type: "compact.request", attempt, sessionID: event.sessionID }],
    }
  }

  if (state.status !== "requesting" || event.attempt !== state.issued) return { state, effects: [] }

  if (event.type === "compact.queued") return { state: { status: "idle", issued: state.issued }, effects: [] }

  return {
    state: { status: "idle", issued: state.issued },
    effects: [{ type: "toast.compact-failed", message: event.message }],
  }
}

export function selectCompacting(state: CompactState) {
  return state.status === "requesting"
}

// --- Automatic compaction setting ---

/** The share of the window, in percent, at which automatic compaction starts: the server's default, and the panel's range. */
export const THRESHOLD = { default: 97, min: 20, max: 97 } as const

/** A change to the global setting: whether compaction starts by itself, and at what share of the window. */
export type AutoCompactChange = { readonly auto?: boolean; readonly threshold?: number }

/**
 * The panel's writes to the global config. A saved change shows until the session's usage reports it: the server
 * applies the config a moment after the write, so the usage is read again after each of `CONFIRM_DELAYS` in turn.
 */
export type AutoCompactState =
  | { readonly status: "idle"; readonly issued: number }
  | { readonly status: "saving"; readonly issued: number; readonly change: AutoCompactChange }
  | {
      readonly status: "confirming"
      readonly issued: number
      readonly change: AutoCompactChange
      readonly tries: number
    }
  | { readonly status: "disposed" }

export type AutoCompactEvent =
  | { readonly type: "setting.changed"; readonly change: AutoCompactChange }
  | { readonly type: "setting.saved"; readonly attempt: number }
  | { readonly type: "setting.failed"; readonly attempt: number; readonly message?: string }
  | { readonly type: "usage.loaded"; readonly usage: SessionContextUsageInfo }
  | { readonly type: "check.due"; readonly attempt: number }
  | { readonly type: "disposed" }

export type AutoCompactEffect =
  | { readonly type: "setting.write"; readonly attempt: number; readonly change: AutoCompactChange }
  | { readonly type: "check.schedule"; readonly attempt: number; readonly delay: number }
  | { readonly type: "check.cancel" }
  | { readonly type: "usage.refresh" }
  | { readonly type: "toast.setting-failed"; readonly message?: string }

export type AutoCompactTransition = { readonly state: AutoCompactState; readonly effects: readonly AutoCompactEffect[] }

/** How long after a write the usage is read again while it does not show the change yet. */
export const CONFIRM_DELAYS = [250, 750, 2_000] as const

export function createAutoCompactState(): AutoCompactState {
  return { status: "idle", issued: 0 }
}

/** A threshold the panel can write: a whole percent within `THRESHOLD`, or undefined for a value that is not a number. */
export function clampThreshold(value: number) {
  if (!Number.isFinite(value)) return

  return Math.min(THRESHOLD.max, Math.max(THRESHOLD.min, Math.round(value)))
}

/** The threshold the usage reports, in percent of the window; undefined when the window is unknown. */
export function usageThreshold(usage: SessionContextUsageInfo) {
  if (usage.threshold === undefined || !usage.window) return

  return Math.round((usage.threshold / usage.window) * 100)
}

export function transitionAutoCompact(state: AutoCompactState, event: AutoCompactEvent): AutoCompactTransition {
  if (state.status === "disposed") return { state, effects: [] }
  const cancel = state.status === "confirming" ? [{ type: "check.cancel" } as const] : []

  if (event.type === "disposed") return { state: { status: "disposed" }, effects: cancel }

  if (event.type === "setting.changed") {
    const threshold = event.change.threshold === undefined ? undefined : clampThreshold(event.change.threshold)

    if (event.change.threshold !== undefined && threshold === undefined) return { state, effects: [] }
    const written = threshold === undefined ? event.change : { ...event.change, threshold }
    // A newer change supersedes one still on its way, whose result is then ignored by attempt; both show meanwhile.
    const pending: AutoCompactChange = state.status === "idle" ? {} : state.change
    const attempt = state.issued + 1

    return {
      state: { status: "saving", issued: attempt, change: { ...pending, ...written } },
      effects: [...cancel, { type: "setting.write", attempt, change: written }],
    }
  }

  if (event.type === "usage.loaded") {
    if (state.status !== "confirming" || !shows(event.usage, state.change)) return { state, effects: [] }

    return { state: { status: "idle", issued: state.issued }, effects: cancel }
  }

  if (event.type === "check.due") {
    if (state.status !== "confirming" || event.attempt !== state.issued) return { state, effects: [] }
    const delay = CONFIRM_DELAYS[state.tries]

    // The last read did not show it, e.g. a project config overrides the global one: show what the server reports.
    if (delay === undefined)
      return { state: { status: "idle", issued: state.issued }, effects: [{ type: "usage.refresh" }] }

    return {
      state: { ...state, tries: state.tries + 1 },
      effects: [{ type: "usage.refresh" }, { type: "check.schedule", attempt: state.issued, delay }],
    }
  }

  if (state.status !== "saving" || event.attempt !== state.issued) return { state, effects: [] }

  if (event.type === "setting.saved") {
    return {
      state: { status: "confirming", issued: state.issued, change: state.change, tries: 1 },
      effects: [{ type: "check.schedule", attempt: state.issued, delay: CONFIRM_DELAYS[0] }],
    }
  }

  return {
    state: { status: "idle", issued: state.issued },
    effects: [{ type: "toast.setting-failed", message: event.message }, { type: "usage.refresh" }],
  }
}

/** The setting to show: a change not yet reported by the usage, else the usage's own. */
export function selectAutoCompact(state: AutoCompactState, usage: SessionContextUsageInfo) {
  const change: AutoCompactChange = state.status === "saving" || state.status === "confirming" ? state.change : {}

  return {
    auto: change.auto ?? usage.auto,
    threshold: change.threshold ?? usageThreshold(usage) ?? THRESHOLD.default,
  }
}

function shows(usage: SessionContextUsageInfo, change: AutoCompactChange) {
  if (change.auto !== undefined && usage.auto !== change.auto) return false
  const threshold = usageThreshold(usage)

  return change.threshold === undefined || threshold === undefined || threshold === change.threshold
}
