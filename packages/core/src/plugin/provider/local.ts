import { define } from "@opencode/plugin/effect/plugin"
import type { Entry } from "@opencode/schema/config"
import { Form } from "@opencode/schema/form"
import { Duration, Effect, FiberHandle, FiberSet, Option, Schedule, type Schema, Semaphore, Stream } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { Config } from "../../config.js"
import { Environment } from "../../environment/index.js"
import { Flag } from "../../flag.js"
import { Integration } from "../../integration.js"
import { Model } from "../../model.js"
import type { PluginInternal } from "../internal.js"
import { foldSettings } from "./configured.js"
import { activeCredential } from "./credential-settings.js"
import { ProviderRefresh } from "./refresh.js"

export type LocalModel = {
  readonly id: string
  readonly name?: string
  readonly family?: string | null
  readonly tools?: boolean
  readonly vision?: boolean
  readonly context?: number | null
  /** The `reasoning_effort` values the server takes for the model, as LM Studio lists them. */
  readonly reasoning?: readonly string[]
  /** Decision models answer typed questions through the host's System One endpoint (`/v1/systemone`). */
  readonly type?: "chat" | "decision"
}

// Remote and tunnelled hosts can take several seconds to connect. Discovery runs in the background, so waiting
// only delays when the models appear.
const requestTimeout = "15 seconds"

// Connects to a server that takes no key, keeping only the form's server URL.
const serverMethod = Integration.MethodID.make("server")

export type LocalDiscoveryClient = ReturnType<typeof createClient>

export function createLocalProviderPlugin<Discovered>(input: {
  readonly id: string
  readonly providerID: string
  readonly name: string
  readonly origin: string
  readonly stripPathSuffix?: RegExp
  /** Discovers only while this flag is enabled. */
  readonly flag?: Flag.Key
  /** `extended` is whether the `model_discovery` flag is on. */
  readonly discover: (
    client: LocalDiscoveryClient,
    options: { readonly extended: boolean },
  ) => Effect.Effect<readonly Discovered[], unknown>
  readonly model: (item: NoInfer<Discovered>) => LocalModel
}) {
  const discovery = new Map<
    string,
    { checked: number; apiKey?: string; extended?: boolean; models?: readonly Discovered[] }
  >()
  // One lock per endpoint, so an unresponsive host does not delay discovery of another.
  const discoveryLocks = new Map<string, Semaphore.Semaphore>()
  const suffix = input.stripPathSuffix ?? /\/v1$/

  return function make(origin?: string, interval: Duration.Input = "30 seconds") {
    return define({
      id: input.id,
      effect: Effect.fn(function* (ctx) {
        if (input.flag && !(yield* Flag.enabled(input.flag))) return
        const extended = yield* Flag.enabled("model_discovery")
        const http = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
        const config = yield* Config.Service
        const environment = yield* Effect.serviceOption(Environment.Service)
        const remote = Option.isSome(environment) && !environment.value.local
        const defaultOrigin = origin ?? (remote ? undefined : input.origin)
        // A server URL saved with the connection wins over config, as its key does.
        const resolve = Effect.fnUntraced(function* () {
          const saved = extended
            ? (yield* activeCredential(ctx, input.providerID)).credential?.metadata?.baseURL
            : undefined
          return configured(
            yield* config.entries(),
            input.providerID,
            defaultOrigin,
            suffix,
            typeof saved === "string" && saved.trim() !== "" ? saved : undefined,
          )
        })
        const source = { current: yield* resolve() }
        const loaded = { models: [] as readonly Discovered[], connected: false, hash: "[]", failing: false }

        yield* ctx.integration.transform((integrations) => {
          if (extended) {
            const server = (required: boolean) =>
              Form.Fields.make([
                {
                  type: "string",
                  key: "baseURL",
                  title: "Server URL",
                  description: required ? undefined : `Leave empty for ${input.origin}.`,
                  placeholder: input.origin,
                  required,
                },
              ])
            integrations.update(input.providerID, (integration) => (integration.name = input.name))
            integrations.method.update({
              integrationID: input.providerID,
              method: { type: "key", label: "API key", form: server(false) },
            })
            integrations.method.update({
              integrationID: input.providerID,
              method: { id: serverMethod, type: "external", label: "Server without an API key", form: server(true) },
            })
          }
          // A key connection lives on the integration (env keys only exist while it does), so keep it then. Connecting
          // by URL keeps it too: a server found running here can still be connected at another address or with a key.
          if (extended || loaded.models.length === 0 || loaded.connected) return
          integrations.remove(input.providerID)
        })

        yield* ctx.provider.transform((providers) => {
          if (loaded.models.length === 0) return
          for (const model of providers.get(input.providerID)?.models.values() ?? []) {
            providers.models.remove(input.providerID, model.id)
          }
          providers.update(input.providerID, (provider) => {
            provider.name = input.name
            provider.activation = "enabled"
            provider.package = "@opencode/ai/providers/openai-compatible"
            provider.settings = {
              baseURL: source.current.baseURL,
              provider: input.providerID,
              apiKey: source.current.apiKey ?? "",
            }
            if (!loaded.connected) provider.integrationID = undefined
          })
          for (const item of loaded.models) {
            const spec = input.model(item)
            providers.models.update(input.providerID, spec.id, (model) => {
              model.modelID = Model.ID.make(spec.id)
              model.name = spec.name || spec.id
              model.family = spec.family ? Model.Family.make(spec.family) : undefined
              model.capabilities = {
                tools: spec.tools ?? false,
                input: ["text", ...(spec.vision ? ["image"] : [])],
                output: ["text"],
              }
              if (typeof spec.context === "number" && spec.context > 0) model.limit.context = spec.context
              // Named as OpenCode names reasoning variants elsewhere; each sends the server's own value.
              if (extended)
                model.variants = (spec.reasoning ?? []).map((value) => ({
                  id: Model.VariantID.make(value === "off" ? "none" : value === "on" ? "thinking" : value),
                  settings: { reasoningEffort: value },
                }))
              if (spec.type !== "decision") return
              model.type = "decision"
              model.package = "@opencode/ai/providers/openai-compatible/decisions"
              model.capabilities.output = ["decision"]
            })
          }
        })

        const discover = Effect.fn("LocalProviderPlugin.discover")(function* () {
          const current = source.current
          if (!current.endpoint) return undefined
          const lock = discoveryLocks.get(current.root) ?? Semaphore.makeUnsafe(1)
          discoveryLocks.set(current.root, lock)
          return yield* lock.withPermit(
            Effect.gen(function* () {
              // A key saved with /connect or set in the integration's env var wins over config, as it does for requests.
              const active = yield* activeCredential(ctx, input.providerID)
              const connected = active.connection !== undefined
              const apiKey = active.credential?.type === "key" ? active.credential.key : current.apiKey
              const cached = discovery.get(current.root)
              const same = cached && cached.apiKey === apiKey && cached.extended === extended
              if (cached && same && Date.now() - cached.checked < Duration.toMillis(interval))
                return { source: current, connected, models: cached.models }
              discovery.set(current.root, {
                checked: Date.now(),
                apiKey,
                extended,
                models: cached && same ? cached.models : undefined,
              })
              const client = createClient(http, current.root, apiKey, current.endpoint)
              const models = yield* input.discover(client, { extended })
              discovery.set(current.root, { checked: Date.now(), apiKey, extended, models })
              return { source: current, connected, models }
            }),
          )
        })

        const refresh = Effect.fn("LocalProviderPlugin.refresh")(function* () {
          const result = yield* discover()
          loaded.failing = false
          if (!result?.models || result.source !== source.current) return
          const hash = JSON.stringify([result.connected, result.models])
          if (hash === loaded.hash) return
          loaded.models = result.models
          loaded.connected = result.connected
          loaded.hash = hash
          yield* ctx.integration.reload()
          yield* ctx.provider.reload()
        })

        // Keep the last successful inventory through transient outages instead of flickering model availability.
        // Only a configured endpoint is expected to answer, and it is reported once per outage.
        // A reload doesn't wait for the attempt in flight, so a failure for a replaced source is dropped.
        const attempt = Effect.suspend(() => {
          const current = source.current
          return refresh().pipe(
            Effect.catch((cause) => {
              if (current !== source.current || !current.explicit || loaded.failing) return Effect.void
              loaded.failing = true
              return Effect.logWarning(`failed to discover ${input.name} models`, {
                baseURL: current.baseURL,
                cause,
              })
            }),
          )
        })
        const polling = yield* FiberHandle.make<void, never>()
        const syncPolling = (immediate: boolean) =>
          Effect.suspend(() =>
            source.current.endpoint
              ? FiberHandle.run(
                  polling,
                  immediate
                    ? attempt.pipe(Effect.repeat(Schedule.spaced(interval)))
                    : Effect.sleep(interval).pipe(Effect.andThen(attempt), Effect.forever),
                  { onlyIfMissing: true },
                )
              : FiberHandle.clear(polling),
          )
        yield* syncPolling(true)
        // Event handlers start discovery without waiting on it, so a slow endpoint doesn't hold up the next event.
        const background = yield* FiberSet.make()
        const reload = Effect.fn("LocalProviderPlugin.reload")(function* () {
          const next = yield* resolve()
          if (
            next.baseURL === source.current.baseURL &&
            next.apiKey === source.current.apiKey &&
            next.root === source.current.root
          )
            return
          source.current = next
          loaded.models = []
          loaded.connected = false
          loaded.hash = "[]"
          loaded.failing = false
          yield* ctx.integration.reload()
          yield* ctx.provider.reload()
          if (source.current.endpoint) yield* FiberSet.run(background, attempt)
          yield* syncPolling(false)
        })
        // A connection can change the server as well as the key.
        yield* ProviderRefresh.onSwitch(
          input.providerID,
          reload().pipe(Effect.andThen(FiberSet.run(background, attempt))),
        )
        yield* ctx.event
          .subscribe({ types: ["config.updated"] })
          .pipe(Stream.runForEach(reload), Effect.forkScoped({ startImmediately: true }))
      }),
    } satisfies PluginInternal.InternalPlugin)
  }
}

function createClient(
  http: HttpClient.HttpClient,
  root: string,
  apiKey: string | undefined,
  endpoint: (path: string) => string,
) {
  const auth = (request: HttpClientRequest.HttpClientRequest) =>
    apiKey
      ? request.pipe(HttpClientRequest.acceptJson, HttpClientRequest.bearerToken(apiKey))
      : request.pipe(HttpClientRequest.acceptJson)
  return {
    root,
    apiKey,
    get: (path: string) =>
      http.execute(auth(HttpClientRequest.get(endpoint(path)))).pipe(Effect.timeout(requestTimeout)),
    getJson: <A, I>(path: string, schema: Schema.Codec<A, I>) =>
      http
        .execute(auth(HttpClientRequest.get(endpoint(path))))
        .pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)), Effect.timeout(requestTimeout)),
    postJson: <B, BI, A, AI>(
      path: string,
      bodySchema: Schema.Codec<B, BI>,
      body: B,
      responseSchema: Schema.Codec<A, AI>,
    ) =>
      auth(HttpClientRequest.post(endpoint(path))).pipe(
        HttpClientRequest.schemaBodyJson(bodySchema)(body),
        Effect.flatMap(http.execute),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(responseSchema)),
        Effect.timeout(requestTimeout),
      ),
  }
}

function configured(
  entries: readonly Entry[],
  providerID: string,
  origin: string | undefined,
  suffix: RegExp,
  saved?: string,
) {
  const settings = foldSettings(entries, providerID, undefined)
  const baseURL = (
    saved !== undefined
      ? // A saved URL may name the server alone, as its form's placeholder does.
        suffix.test(saved.trim().replace(/\/+$/, ""))
        ? saved.trim()
        : `${saved.trim().replace(/\/+$/, "")}/v1`
      : typeof settings?.baseURL === "string"
        ? settings.baseURL
        : origin !== undefined
          ? `${origin.replace(/\/+$/, "")}/v1`
          : ""
  ).replace(/\/+$/, "")
  const apiKey = typeof settings?.apiKey === "string" ? settings.apiKey : undefined
  const explicit = saved !== undefined || typeof settings?.baseURL === "string"
  if (!URL.canParse(baseURL)) return { baseURL, apiKey, explicit }
  const url = new URL(baseURL)
  if (url.protocol !== "http:" && url.protocol !== "https:") return { baseURL, apiKey, explicit }
  const prefix = url.pathname.replace(/\/+$/, "").replace(suffix, "")
  const endpoint = (path: string) => {
    const next = new URL(url)
    next.pathname = `${prefix}${path}`
    next.search = ""
    next.hash = ""
    return next.toString()
  }
  return { baseURL, apiKey, explicit, root: endpoint(""), endpoint }
}
