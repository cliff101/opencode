import { createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { Button } from "@opencode/ui/button"
import { Loader } from "@opencode/ui/loader"
import { Select } from "@opencode/ui/select"
import { TextInput } from "@opencode/ui/text-input"
import { showToast } from "@opencode/ui/toast"
import { useI18n } from "@opencode/ui/context/i18n"
import type { SessionContextUsageInfo, SessionMessageInfo } from "@opencode/client/promise"
import { createKeyed, usePlugin, type MountedSession } from "@opencode/plugin/gui"
import {
  clampThreshold,
  createAutoCompactState,
  createCompactState,
  createContextUsageState,
  selectAutoCompact,
  selectCompacting,
  selectContextUsage,
  THRESHOLD,
  transitionAutoCompact,
  transitionCompact,
  transitionContextUsage,
  type AutoCompactEffect,
  type AutoCompactEvent,
  type CompactEffect,
  type CompactEvent,
  type ContextUsageEffect,
  type ContextUsageEvent,
  type ContextUsageTarget,
} from "./usage-machine"

type Section = SessionContextUsageInfo["sections"][number]["key"]

// The avatar palette's categorical hues, one per part of the request.
const COLORS: Readonly<Record<Section, string>> = {
  messages: "var(--avatar-text-cyan)",
  tools: "var(--avatar-text-orange)",
  mcp: "var(--avatar-text-mint)",
  system: "var(--avatar-text-purple)",
  skills: "var(--avatar-text-pink)",
  instructions: "var(--avatar-text-lime)",
}

const BUFFER = "repeating-linear-gradient(135deg, var(--v2-icon-icon-muted) 0 2px, transparent 2px 5px)"

const MODES = ["off", "auto"] as const

function Swatch(props: { fill: string; hatched?: boolean }) {
  return (
    <div
      class="size-2.5 shrink-0 rounded-[2px]"
      style={props.hatched ? { "background-image": props.fill } : { "background-color": props.fill }}
    />
  )
}

function Row(props: { swatch: { fill: string; hatched?: boolean }; label: string; tokens: string; share: string }) {
  return (
    <div class="flex items-center gap-2 text-12-regular">
      <Swatch fill={props.swatch.fill} hatched={props.swatch.hatched} />
      <div class="min-w-0 flex-1 truncate text-text-base">{props.label}</div>
      <div class="shrink-0 tabular-nums text-text-weak">{props.tokens}</div>
      <div class="w-12 shrink-0 text-right tabular-nums text-text-strong">{props.share}</div>
    </div>
  )
}

/** How much of the model's window the session's next request fills, by part, as Claude Code's context view shows it. */
export function SessionContextBreakdown(props: { session: MountedSession; messages: readonly SessionMessageInfo[] }) {
  const ctx = usePlugin()
  const i18n = useI18n()

  const [usageState, setUsageState] = createSignal(createContextUsageState())
  const [compactState, setCompactState] = createSignal(createCompactState())
  const [autoState, setAutoState] = createSignal(createAutoCompactState())
  const requests = new Map<number, AbortController>()
  let check: ReturnType<typeof setTimeout> | undefined

  const dispatchUsage = (event: ContextUsageEvent) => {
    const next = transitionContextUsage(usageState(), event)

    setUsageState(next.state)
    next.effects.forEach(runUsage)
  }

  const runUsage = (effect: ContextUsageEffect) => {
    if (effect.type === "usage.abort") {
      requests.get(effect.attempt)?.abort()
      requests.delete(effect.attempt)

      return
    }

    const controller = new AbortController()

    requests.set(effect.attempt, controller)
    // Read the live client each time: a restarted server gets a new one under the same session.
    const api = props.session.server.client
    void Promise.try(() =>
      api.experimental.session.context.usage({ sessionID: effect.sessionID }, { signal: controller.signal }),
    )
      .then(
        (usage) => {
          dispatchUsage({ type: "usage.loaded", attempt: effect.attempt, usage })

          // Only the usage the panel took can confirm a setting; an outdated read is dropped by attempt.
          if (selectContextUsage(usageState()) === usage) dispatchAuto({ type: "usage.loaded", usage })
        },
        () => dispatchUsage({ type: "usage.failed", attempt: effect.attempt }),
      )
      .finally(() => requests.delete(effect.attempt))
  }

  const dispatchAuto = (event: AutoCompactEvent) => {
    const next = transitionAutoCompact(autoState(), event)

    setAutoState(next.state)
    next.effects.forEach(runAuto)
  }

  const runAuto = (effect: AutoCompactEffect) => {
    if (effect.type === "usage.refresh") return dispatchUsage({ type: "usage.refresh" })

    if (effect.type === "toast.setting-failed") {
      return void showToast({
        variant: "error",
        title: ctx.t("breakdown.settingFailed"),
        description: effect.message,
      })
    }

    if (effect.type === "check.cancel") {
      clearTimeout(check)
      check = undefined

      return
    }

    if (effect.type === "check.schedule") {
      check = setTimeout(() => dispatchAuto({ type: "check.due", attempt: effect.attempt }), effect.delay)

      return
    }

    // The global config holds the setting; a threshold is written as the share of the window kept free.
    const compaction = {
      auto: effect.change.auto,
      buffer: effect.change.threshold === undefined ? undefined : `${100 - effect.change.threshold}%`,
    }

    const api = props.session.server.client
    void Promise.try(() => api.experimental.config.update({ compaction })).then(
      () => dispatchAuto({ type: "setting.saved", attempt: effect.attempt }),
      (cause: Error | undefined) =>
        dispatchAuto({
          type: "setting.failed",
          attempt: effect.attempt,
          message: cause instanceof Error ? cause.message : undefined,
        }),
    )
  }

  const dispatchCompact = (event: CompactEvent) => {
    const next = transitionCompact(compactState(), event)

    setCompactState(next.state)
    next.effects.forEach(runCompact)
  }

  const runCompact = (effect: CompactEffect) => {
    if (effect.type === "toast.compact-failed") {
      return void showToast({
        variant: "error",
        title: ctx.t("breakdown.compactFailed"),
        description: effect.message,
      })
    }

    const api = props.session.server.client
    void Promise.try(() => api.session.compact({ sessionID: effect.sessionID })).then(
      () => dispatchCompact({ type: "compact.queued", attempt: effect.attempt }),
      (cause: Error | undefined) =>
        dispatchCompact({
          type: "compact.failed",
          attempt: effect.attempt,
          message: cause instanceof Error ? cause.message : undefined,
        }),
    )
  }

  // A new message, or one that finished with its usage, changes what the next request holds.
  const revision = createMemo(() => {
    const last = props.messages.at(-1)
    const tokens = last?.type === "assistant" && last.tokens ? last.tokens.input + last.tokens.output : ""

    return `${props.messages.length}:${last?.id ?? ""}:${tokens}`
  })

  createKeyed(
    (): { readonly target?: ContextUsageTarget } =>
      props.session.id
        ? { target: { sessionKey: props.session.key, sessionID: props.session.id, revision: revision() } }
        : {},
    (synced) => dispatchUsage({ type: "target.synced", target: synced.target }),
    {
      equals: (previous, next) =>
        previous.target?.sessionKey === next.target?.sessionKey &&
        previous.target?.sessionID === next.target?.sessionID &&
        previous.target?.revision === next.target?.revision,
    },
  )

  onCleanup(() => {
    dispatchUsage({ type: "disposed" })
    dispatchCompact({ type: "disposed" })
    dispatchAuto({ type: "disposed" })
  })

  const tokens = createMemo(
    () => new Intl.NumberFormat(i18n.locale(), { notation: "compact", maximumFractionDigits: 1 }),
  )

  const percent = createMemo(() => new Intl.NumberFormat(i18n.locale(), { style: "percent", maximumFractionDigits: 1 }))

  const view = createMemo(() => {
    const usage = selectContextUsage(usageState())

    if (!usage) return
    // Without a known window the parts are shares of the request itself.
    const scale = usage.window || usage.used || 1
    const reserved = usage.auto && usage.threshold !== undefined && usage.window ? usage.window - usage.threshold : 0
    const buffer = Math.max(0, Math.min(reserved, usage.window - usage.used))

    return {
      usage,
      share: (value: number) => (value / scale) * 100,
      buffer,
      free: Math.max(0, usage.window - usage.used - buffer),
      until: usage.auto && usage.threshold !== undefined ? Math.max(0, usage.threshold - usage.used) : undefined,
      setting: selectAutoCompact(autoState(), usage),
    }
  })

  const changeThreshold = (input: HTMLInputElement, current: number) => {
    const threshold = clampThreshold(input.valueAsNumber) ?? current
    // The field shows what is written, also when it was out of range or the same value again.
    input.value = String(threshold)

    if (threshold !== current) dispatchAuto({ type: "setting.changed", change: { threshold } })
  }

  const label = (key: Section) => ctx.t(`breakdown.section.${key}`)

  // The /compact command's rule: a session with no user message yet has nothing to compact.
  const compactable = createMemo(() => props.messages.some((message) => message.type === "user"))

  return (
    <Show
      when={view()}
      fallback={
        <Show when={usageState().status === "failed"}>
          <div class="text-12-regular text-text-weak">{ctx.t("breakdown.unavailable")}</div>
        </Show>
      }
    >
      {(current) => (
        <div data-slot="session-context-breakdown" class="flex flex-col gap-3">
          <div class="flex items-baseline justify-between gap-2">
            <div class="text-14-medium text-text-strong">
              <Show when={current().usage.window} fallback={tokens().format(current().usage.used)}>
                {ctx.t("breakdown.used", { percent: percent().format(current().usage.used / current().usage.window) })}
              </Show>
            </div>
            <Show when={current().usage.window}>
              <div class="text-12-regular tabular-nums text-text-weak">
                {`${tokens().format(current().usage.used)} / ${tokens().format(current().usage.window)}`}
              </div>
            </Show>
          </div>

          <div class="flex h-2 w-full overflow-hidden rounded-full bg-[var(--v2-background-bg-layer-04)]">
            <For each={current().usage.sections}>
              {(section) => (
                <div
                  class="h-full shrink-0"
                  style={{ width: `${current().share(section.tokens)}%`, "background-color": COLORS[section.key] }}
                />
              )}
            </For>
            {/* The buffer is the end of the window that automatic compaction keeps free; free space sits before it. */}
            <div class="h-full flex-1" />
            <div
              class="h-full shrink-0"
              style={{ width: `${current().share(current().buffer)}%`, "background-image": BUFFER }}
            />
          </div>

          <div class="flex flex-col gap-1.5">
            <For each={current().usage.sections}>
              {(section) => (
                <Row
                  swatch={{ fill: COLORS[section.key] }}
                  label={label(section.key)}
                  tokens={tokens().format(section.tokens)}
                  share={percent().format(current().share(section.tokens) / 100)}
                />
              )}
            </For>
            <Show when={current().usage.window}>
              <Show when={current().buffer}>
                <Row
                  swatch={{ fill: BUFFER, hatched: true }}
                  label={ctx.t("breakdown.buffer")}
                  tokens={tokens().format(current().buffer)}
                  share={percent().format(current().share(current().buffer) / 100)}
                />
              </Show>
              <Row
                swatch={{ fill: "var(--v2-background-bg-layer-04)" }}
                label={ctx.t("breakdown.free")}
                tokens={tokens().format(current().free)}
                share={percent().format(current().share(current().free) / 100)}
              />
            </Show>
          </div>

          <div class="flex flex-col gap-1.5">
            <div class="flex items-center justify-between gap-2 text-12-regular">
              <div class="text-text-base">{ctx.t("breakdown.autoCompact")}</div>
              <Select
                appearance="inline"
                options={[...MODES]}
                current={current().setting.auto ? "auto" : "off"}
                label={(mode) => ctx.t(`breakdown.autoCompact.${mode}`)}
                placement="bottom-end"
                gutter={6}
                onSelect={(mode) => {
                  if (mode && (mode === "auto") !== current().setting.auto)
                    dispatchAuto({ type: "setting.changed", change: { auto: mode === "auto" } })
                }}
              />
            </div>
            <Show when={current().setting.auto}>
              <div class="flex items-center justify-between gap-2 text-12-regular">
                <div class="text-text-base">{ctx.t("breakdown.threshold")}</div>
                <TextInput
                  class="w-16"
                  appearance="small"
                  type="number"
                  numeric
                  min={THRESHOLD.min}
                  max={THRESHOLD.max}
                  step={1}
                  value={current().setting.threshold}
                  trailing="%"
                  aria-label={ctx.t("breakdown.threshold")}
                  onChange={(event) => changeThreshold(event.currentTarget, current().setting.threshold)}
                />
              </div>
              <div class="text-11-regular text-text-weak">
                {ctx.t("breakdown.thresholdHint", { min: THRESHOLD.min, max: THRESHOLD.max })}
              </div>
            </Show>
          </div>

          <div class="flex items-center justify-between gap-2">
            <div class="text-12-regular text-text-weak">
              <Show when={current().until !== undefined} fallback={ctx.t("breakdown.autoOff")}>
                {ctx.t("breakdown.untilCompact", { tokens: tokens().format(current().until ?? 0) })}
              </Show>
            </div>
            <Button
              size="small"
              variant="ghost"
              class="gap-1.5 px-2 text-text-weak hover:text-text-base"
              disabled={!props.session.id || !compactable() || selectCompacting(compactState())}
              onClick={() => {
                if (props.session.id) dispatchCompact({ type: "compact.requested", sessionID: props.session.id })
              }}
            >
              <Show when={selectCompacting(compactState())}>
                <Loader class="size-4 shrink-0" />
              </Show>
              <span>{ctx.t("breakdown.compact")}</span>
            </Button>
          </div>
          <div class="text-11-regular text-text-weak">{ctx.t("breakdown.estimated")}</div>
        </div>
      )}
    </Show>
  )
}
