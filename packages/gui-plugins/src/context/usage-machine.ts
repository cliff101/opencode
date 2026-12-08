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
