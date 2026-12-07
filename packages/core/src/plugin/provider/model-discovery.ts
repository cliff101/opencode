import { define } from "@opencode/plugin/effect/plugin"
import { Effect, FiberHandle, Option, Schema, Stream } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { Bus } from "../../bus.js"
import { Flag } from "../../flag.js"
import { Model } from "../../model.js"
import { ModelsDev } from "../../models-dev.js"
import { Provider } from "../../provider.js"
import { SharedCache } from "../../shared-cache.js"
import { Variant } from "../../variant.js"
import type { PluginInternal } from "../internal.js"
import { activeCredential } from "./credential-settings.js"

/** A model as a provider's model listing describes it. */
type Listed = {
  readonly id: string
  readonly aliases?: readonly string[]
  readonly name?: string
  /** Whether the listing says this is a chat model. Unknown when the listing doesn't say. */
  readonly chat?: boolean
  readonly context?: number
  readonly output?: number
  readonly tools?: boolean
  readonly input?: readonly string[]
  readonly reasoning?: readonly Variant.Support[]
  readonly released?: number
}

type Listing = {
  readonly models: readonly Listed[]
  /** A provider the catalog doesn't know, so its listing is all there is to offer. */
  readonly custom: boolean
}

type Source = {
  readonly baseURL?: string
  readonly list: (
    http: HttpClient.HttpClient,
    baseURL: string,
    apiKey?: string,
  ) => Effect.Effect<readonly Listed[], unknown>
}

// These providers list their models in their own plugins.
const OWN_DISCOVERY = new Set([
  "openrouter",
  "lmstudio",
  "ollama",
  "vllm",
  "llamacpp",
  "sglang",
  "github-copilot",
  "gitlab",
  "digitalocean",
  "modal",
  "opencode",
  "poe",
])

const Count = Schema.NullOr(Schema.Finite).pipe(Schema.optional)
const Bool = Schema.NullOr(Schema.Boolean).pipe(Schema.optional)
const Text = Schema.NullOr(Schema.String).pipe(Schema.optional)
const Texts = Schema.NullOr(Schema.Array(Schema.String)).pipe(Schema.optional)

// The fields OpenAI-style listings use across providers and servers: Groq's context_window, Mistral's
// max_context_length and capabilities, Together's type and context_length, vLLM's and SGLang's max_model_len,
// Fireworks' supports_*, xAI's aliases and input_modalities.
const OpenAIModel = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Text,
  display_name: Text,
  type: Text,
  created: Count,
  active: Bool,
  aliases: Texts,
  context_length: Count,
  context_window: Count,
  max_context_length: Count,
  max_model_len: Count,
  max_input_tokens: Count,
  max_completion_tokens: Count,
  max_output_tokens: Count,
  max_tokens: Count,
  supports_chat: Bool,
  supports_tools: Bool,
  supports_image_input: Bool,
  input_modalities: Texts,
  capabilities: Schema.Unknown.pipe(Schema.optional),
})
const OpenAIResponse = Schema.Struct({
  data: Schema.Array(Schema.Unknown).pipe(Schema.optional),
  // xAI's /language-models.
  models: Schema.Array(Schema.Unknown).pipe(Schema.optional),
})
const decodeOpenAIModel = Schema.decodeUnknownOption(OpenAIModel)
const decodeMistralCapabilities = Schema.decodeUnknownOption(
  Schema.Struct({ completion_chat: Bool, function_calling: Bool, vision: Bool }),
)

const AnthropicModel = Schema.Struct({
  id: Schema.NonEmptyString,
  display_name: Text,
  created_at: Text,
  max_input_tokens: Count,
  max_tokens: Count,
  capabilities: Schema.Unknown.pipe(Schema.optional),
})
const Supported = Schema.Struct({ supported: Schema.Boolean })
const AnthropicCapabilities = Schema.Struct({
  image_input: Supported.pipe(Schema.optional),
  pdf_input: Supported.pipe(Schema.optional),
  effort: Schema.Record(Schema.String, Schema.Unknown).pipe(Schema.optional),
  thinking: Schema.Struct({ types: Schema.Record(Schema.String, Schema.Unknown).pipe(Schema.optional) }).pipe(
    Schema.optional,
  ),
})
const AnthropicResponse = Schema.Struct({ data: Schema.Array(Schema.Unknown) })
const decodeAnthropicModel = Schema.decodeUnknownOption(AnthropicModel)
const decodeAnthropicCapabilities = Schema.decodeUnknownOption(AnthropicCapabilities)
const isSupported = Schema.is(Schema.Struct({ supported: Schema.Literal(true) }))

const GoogleModel = Schema.Struct({
  name: Schema.NonEmptyString,
  displayName: Text,
  inputTokenLimit: Count,
  outputTokenLimit: Count,
})
const GoogleResponse = Schema.Struct({ models: Schema.Array(Schema.Unknown).pipe(Schema.optional) })
const decodeGoogleModel = Schema.decodeUnknownOption(GoogleModel)

const NOT_CHAT = new Set(["embedding", "embeddings", "image", "video", "audio", "moderation", "rerank", "transcribe"])

const openai =
  (path: string): Source["list"] =>
  (http, baseURL, apiKey) =>
    get(http, `${baseURL}${path}`, bearer(apiKey), OpenAIResponse).pipe(
      Effect.map((response) => (response.data ?? response.models ?? []).flatMap(openaiModel)),
    )

// Together lists its models as a bare array.
const together: Source["list"] = (http, baseURL, apiKey) =>
  get(http, `${baseURL}/models`, bearer(apiKey), Schema.Array(Schema.Unknown)).pipe(
    Effect.map((response) => response.flatMap(openaiModel)),
  )

const anthropic: Source["list"] = (http, baseURL, apiKey) =>
  get(
    http,
    `${baseURL}/models?limit=1000`,
    { "x-api-key": apiKey ?? "", "anthropic-version": "2023-06-01" },
    AnthropicResponse,
  ).pipe(
    Effect.map((response) =>
      response.data.flatMap((raw) => {
        const item = Option.getOrUndefined(decodeAnthropicModel(raw))
        if (!item) return []
        const capabilities = Option.getOrUndefined(decodeAnthropicCapabilities(item.capabilities))
        const released = item.created_at ? Date.parse(item.created_at) : NaN
        return [
          {
            id: item.id,
            name: item.display_name ?? undefined,
            chat: true,
            context: positive(item.max_input_tokens),
            output: positive(item.max_tokens),
            tools: true,
            input: capabilities && [
              "text",
              ...(capabilities.image_input?.supported ? ["image"] : []),
              ...(capabilities.pdf_input?.supported ? ["pdf"] : []),
            ],
            reasoning: capabilities && anthropicReasoning(capabilities),
            released: Number.isFinite(released) ? released : undefined,
          } satisfies Listed,
        ]
      }),
    ),
  )

const google: Source["list"] = (http, baseURL, apiKey) =>
  get(http, `${baseURL}/models?pageSize=1000`, { "x-goog-api-key": apiKey ?? "" }, GoogleResponse).pipe(
    Effect.map((response) =>
      (response.models ?? []).flatMap((raw) => {
        const item = Option.getOrUndefined(decodeGoogleModel(raw))
        if (!item) return []
        return [
          {
            id: item.name.replace(/^models\//, ""),
            name: item.displayName ?? undefined,
            context: positive(item.inputTokenLimit),
            output: positive(item.outputTokenLimit),
          } satisfies Listed,
        ]
      }),
    ),
  )

// Providers whose listings take their own request or say more than the OpenAI shape. Every other provider with an
// API key and a base URL is listed the OpenAI way at `<baseURL>/models`.
const SOURCES: Record<string, Source> = {
  anthropic: { baseURL: "https://api.anthropic.com/v1", list: anthropic },
  google: { baseURL: "https://generativelanguage.googleapis.com/v1beta", list: google },
  openai: { baseURL: "https://api.openai.com/v1", list: openai("/models") },
  togetherai: { baseURL: "https://api.together.xyz/v1", list: together },
  // /language-models gives each model's aliases, which name the catalog's models.
  xai: { baseURL: "https://api.x.ai/v1", list: openai("/language-models") },
}

export const ModelDiscoveryPlugin = define({
  id: "opencode.provider.model-discovery",
  effect: Effect.fn(function* (ctx) {
    if (!(yield* Flag.enabled("model_discovery"))) return
    const providers = yield* Provider.Service
    const modelsDev = yield* ModelsDev.Service
    const cache = yield* SharedCache.Service
    const bus = yield* Bus.Service
    const http = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
    const state = { current: new Map<string, Listing>(), hash: "[]" }

    const target = Effect.fnUntraced(function* (provider: Provider.Info, catalog: ReadonlySet<string>) {
      if (OWN_DISCOVERY.has(provider.id)) return undefined
      const { credential } = yield* activeCredential(ctx, provider.integrationID ?? provider.id)
      // Subscriptions and cloud accounts sign in another way, and their models are what the plan offers.
      if (credential && credential.type !== "key") return undefined
      const apiKey =
        credential?.type === "key"
          ? credential.key
          : typeof provider.settings?.apiKey === "string" && provider.settings.apiKey !== ""
            ? provider.settings.apiKey
            : undefined
      const custom = !catalog.has(provider.id)
      // A catalog provider without a key has nothing to check; a configured server may need none.
      if (!apiKey && !custom) return undefined
      const source = SOURCES[provider.id]
      const baseURL = httpURL(provider.settings?.baseURL) ?? source?.baseURL
      if (!baseURL) return undefined
      return { providerID: provider.id, custom, apiKey, baseURL, list: source?.list ?? openai("/models") }
    })

    const apply = (providerID: string, listing: Listing | undefined) =>
      Effect.suspend(() => {
        const next = new Map(state.current)
        if (listing) next.set(providerID, listing)
        else next.delete(providerID)
        const hash = JSON.stringify([...next].toSorted(([a], [b]) => a.localeCompare(b)))
        if (hash === state.hash) return Effect.void
        state.current = next
        state.hash = hash
        return ctx.model.reload()
      })

    const load = Effect.fn("ModelDiscoveryPlugin.load")(function* () {
      const catalog = new Set((yield* modelsDev.get()).map((item) => item.info.id))
      const targets = (yield* Effect.forEach(yield* providers.available(), (provider) =>
        target(provider, catalog),
      )).filter((item) => item !== undefined)
      const listed = new Set<string>(targets.map((item) => item.providerID))
      yield* Effect.forEach(
        [...state.current.keys()].filter((id) => !listed.has(id)),
        (id) => apply(id, undefined),
        { discard: true },
      )
      // Each listing applies as it arrives, so a slow or unreachable provider doesn't hold up the others.
      yield* Effect.forEach(
        targets,
        (item) =>
          cache
            .get({
              key: `model-discovery:${item.providerID}:${item.baseURL}:${item.apiKey ? SharedCache.fingerprint(item.apiKey) : ""}`,
              load: item.list(http, item.baseURL, item.apiKey).pipe(Effect.timeout("15 seconds")),
            })
            .pipe(
              Effect.map((models): Listing | undefined => ({ models, custom: item.custom })),
              // A provider that can't be listed keeps its catalog models.
              Effect.orElseSucceed(() => undefined),
              Effect.flatMap((listing) => apply(item.providerID, listing)),
            ),
        { concurrency: "unbounded", discard: true },
      )
    })

    // Providers change when a key is added, switched or removed and when config changes. Listings are cached, so
    // a change that leaves the keys alone costs no request.
    const loading = yield* FiberHandle.make<void, never>()
    const refresh = FiberHandle.run(loading, load().pipe(Effect.ignore))
    yield* refresh
    yield* bus.subscribe(Provider.Event.Updated).pipe(
      Stream.runForEach(() => refresh),
      Effect.forkScoped({ startImmediately: true }),
    )
    yield* Effect.sleep(SharedCache.interval).pipe(Effect.andThen(refresh), Effect.forever, Effect.forkScoped)

    yield* ctx.model.transform((models) => {
      for (const [id, listing] of state.current) {
        const providerID = Provider.ID.make(id)
        const provider = models.provider.get(providerID)
        if (!provider) continue
        const index = names(listing.models)
        const known = models.list(providerID).map((model) => ({ model, item: find(index, model.modelID ?? model.id) }))
        const matched = new Set(known.flatMap((entry) => (entry.item ? [entry.item] : [])))
        // A listing that names none of the catalog's models names them another way, so it says nothing about access.
        if (!listing.custom && matched.size > 0)
          for (const entry of known) if (!entry.item) models.remove(providerID, entry.model.id)
        for (const entry of known) {
          const item = entry.item
          if (!item) continue
          models.update(providerID, entry.model.id, (model) => {
            if (item.context) {
              model.limit.context = item.context
              if (model.limit.input !== undefined && model.limit.input > item.context) model.limit.input = undefined
            }
            if (item.output) model.limit.output = item.output
          })
        }
        for (const item of listing.models) {
          if (matched.has(item) || !(listing.custom ? item.chat !== false : item.chat === true)) continue
          models.update(providerID, Model.ID.make(item.id), (model) => {
            model.modelID = Model.ID.make(item.id)
            model.name = item.name || item.id
            model.capabilities = { tools: item.tools ?? true, input: [...(item.input ?? ["text"])], output: ["text"] }
            if (item.context) model.limit.context = item.context
            if (item.output) model.limit.output = item.output
            if (item.released) model.time.released = item.released
            if (!item.reasoning) return
            model.variants = [
              ...Variant.resolve({ ...model, package: model.package ?? provider.provider.package }, item.reasoning),
            ]
          })
        }
      }
    })
  }),
} satisfies PluginInternal.InternalPlugin)

function openaiModel(raw: unknown): Listed[] {
  const item = Option.getOrUndefined(decodeOpenAIModel(raw))
  if (!item || item.active === false) return []
  const capabilities = Option.getOrUndefined(decodeMistralCapabilities(item.capabilities))
  const vision = capabilities?.vision ?? item.supports_image_input
  return [
    {
      id: item.id,
      aliases: item.aliases ?? undefined,
      name: item.display_name ?? item.name ?? undefined,
      chat: item.type
        ? NOT_CHAT.has(item.type)
          ? false
          : item.type === "chat" || undefined
        : (capabilities?.completion_chat ?? item.supports_chat ?? undefined),
      context: positive(
        item.context_length ??
          item.context_window ??
          item.max_context_length ??
          item.max_model_len ??
          item.max_input_tokens,
      ),
      output: positive(item.max_completion_tokens ?? item.max_output_tokens ?? item.max_tokens),
      tools: capabilities?.function_calling ?? item.supports_tools ?? undefined,
      input: item.input_modalities
        ? [
            ...new Set([
              "text",
              ...item.input_modalities.map((value) => (value === "application/pdf" ? "pdf" : value.split("/")[0])),
            ]),
          ]
        : typeof vision === "boolean"
          ? ["text", ...(vision ? ["image"] : [])]
          : undefined,
      released: item.created ? item.created * 1000 : undefined,
    },
  ]
}

function anthropicReasoning(capabilities: typeof AnthropicCapabilities.Type): readonly Variant.Support[] {
  const types = capabilities.thinking?.types ?? {}
  const effort = capabilities.effort
  const levels =
    effort && isSupported(effort)
      ? Object.keys(effort).filter((key) => key !== "supported" && isSupported(effort[key]))
      : []
  const thinks = isSupported(types.adaptive) || isSupported(types.enabled)
  return [
    ...(isSupported(types.disabled) && thinks ? [{ type: "toggle" as const }] : []),
    ...(levels.length > 0
      ? [{ type: "effort" as const, values: levels }]
      : isSupported(types.enabled)
        ? [{ type: "budget_tokens" as const, min: 1024 }]
        : []),
  ]
}

// Dated snapshots, as in claude-sonnet-4-5-20250929, gpt-4o-2024-08-06 and grok-4-0709, which a catalog often
// names by their undated alias.
const SNAPSHOT = /-(?:\d{8}|\d{4}-\d{2}-\d{2}|\d{4})$/

function names(models: readonly Listed[]) {
  const index = new Map<string, Listed>()
  for (const item of models) for (const name of [item.id, ...(item.aliases ?? [])]) index.set(name, item)
  for (const item of models) {
    const alias = item.id.replace(SNAPSHOT, "")
    if (alias !== item.id && !index.has(alias)) index.set(alias, item)
  }
  return index
}

function find(index: ReadonlyMap<string, Listed>, id: string) {
  return index.get(id) ?? (id.endsWith("-latest") ? index.get(id.slice(0, -"-latest".length)) : undefined)
}

function get<A, I>(
  http: HttpClient.HttpClient,
  url: string,
  headers: Record<string, string>,
  schema: Schema.Codec<A, I>,
) {
  return http
    .execute(HttpClientRequest.get(url).pipe(HttpClientRequest.acceptJson, HttpClientRequest.setHeaders(headers)))
    .pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)))
}

function bearer(apiKey: string | undefined): Record<string, string> {
  return apiKey ? { authorization: `Bearer ${apiKey}` } : {}
}

function httpURL(input: unknown) {
  if (typeof input !== "string") return undefined
  const trimmed = input.trim().replace(/\/+$/, "")
  const parsed = URL.parse(trimmed)
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return undefined
  return trimmed
}

function positive(value: number | null | undefined) {
  return typeof value === "number" && value > 0 ? Math.floor(value) : undefined
}
