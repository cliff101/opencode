import { describe, expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { Config } from "@opencode/core/config"
import { ConfigProviderPlugin } from "@opencode/core/config/plugin/provider"
import { Credential } from "@opencode/core/credential"
import { Flag } from "@opencode/core/flag"
import { Integration } from "@opencode/core/integration"
import { Model } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { ProviderPlugins } from "@opencode/core/plugin/provider"
import { ModelDiscoveryPlugin } from "@opencode/core/plugin/provider/model-discovery"
import { Provider } from "@opencode/core/provider"
import { Document, Info } from "@opencode/schema/config"
import { withEnv } from "../fixture/env"
import { drain } from "../lib/clock"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)
const decodeConfig = Schema.decodeUnknownSync(Info)

// Routes answer with their JSON body, or never for `hang`; other URLs answer 404.
const remote = (routes: Record<string, unknown>, hang?: string) => {
  const requests: HttpClientRequest.HttpClientRequest[] = []
  const http = HttpClient.make((request) => {
    requests.push(request)
    if (request.url === hang) return Effect.never
    const body = routes[request.url]
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        body === undefined ? new Response("not found", { status: 404 }) : Response.json(body),
      ),
    )
  })
  const install = (overrides: string) =>
    Effect.gen(function* () {
      const plugin = yield* Plugin.Service
      yield* ModelDiscoveryPlugin.effect(yield* PluginHost.make(plugin, "test")).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.provide(Flag.testLayer([], { overrides })),
      )
    })
  return { requests, install: install("model_discovery"), installOff: install("-model_discovery") }
}

// A catalog provider with the given models, each with a 200K context and 64K output.
const catalog = Effect.fn(function* (
  providerID: Provider.ID,
  packageName: string,
  ids: readonly string[],
  settings?: Provider.Settings,
) {
  const integrations = yield* Integration.Service
  const providers = yield* Provider.Service
  yield* integrations.transform((draft) => {
    draft.method.update({ integrationID: Integration.ID.make(providerID), method: { type: "key" } })
  })
  yield* providers.transform((draft) => {
    draft.update(providerID, (provider) => {
      provider.package = packageName
      provider.integrationID = Integration.ID.make(providerID)
      if (!settings) return
      provider.activation = "enabled"
      provider.settings = settings
    })
    for (const id of ids)
      draft.models.update(providerID, Model.ID.make(id), (model) => {
        model.limit = { context: 200_000, output: 64_000 }
      })
  })
})

const keyCredential = Effect.fn(function* (integrationID: string, key: string) {
  const credentials = yield* Credential.Service
  return yield* credentials.create({
    integrationID: Integration.ID.make(integrationID),
    value: Credential.Key.make({ type: "key", key }),
  })
})

const modelIDs = Effect.fn(function* (providerID: Provider.ID) {
  const models = yield* Model.Service
  return (yield* models.all())
    .filter((model) => model.providerID === providerID)
    .map((model): string => model.id)
    .toSorted()
})

const anthropicListing = {
  data: [
    {
      type: "model",
      id: "claude-sonnet-4-5-20250929",
      display_name: "Claude Sonnet 4.5",
      created_at: "2025-09-29T00:00:00Z",
      max_input_tokens: 1_000_000,
      max_tokens: 64_000,
    },
    {
      type: "model",
      id: "claude-haiku-5-5",
      display_name: "Claude Haiku 5.5",
      created_at: "2026-10-07T18:00:00Z",
      max_input_tokens: 1_000_000,
      max_tokens: 128_000,
    },
    {
      type: "model",
      id: "claude-fable-6",
      display_name: "Claude Fable 6",
      created_at: "2026-12-01T00:00:00Z",
      max_input_tokens: 2_000_000,
      max_tokens: 256_000,
      capabilities: {
        image_input: { supported: true },
        pdf_input: { supported: true },
        effort: {
          supported: true,
          low: { supported: true },
          medium: { supported: false },
          xhigh: { supported: true },
        },
        thinking: { supported: true, types: { adaptive: { supported: true }, disabled: { supported: false } } },
      },
    },
    {
      type: "model",
      id: "claude-sonnet-6",
      display_name: "Claude Sonnet 6",
      max_input_tokens: 1_000_000,
      max_tokens: 128_000,
      capabilities: {
        image_input: { supported: true },
        effort: { supported: true, low: { supported: true }, high: { supported: true } },
        thinking: { supported: true, types: { adaptive: { supported: true }, disabled: { supported: true } } },
      },
    },
    { type: "model", id: 7 },
  ],
}

describe("ModelDiscoveryPlugin", () => {
  test("is registered as a built-in provider plugin", () => {
    expect(ProviderPlugins.map((item) => item.id)).toContain("opencode.provider.model-discovery")
  })

  it.effect("offers the Anthropic models the key lists, with the limits and reasoning the listing gives", () =>
    withEnv({ ANTHROPIC_API_KEY: undefined }, () =>
      Effect.gen(function* () {
        yield* catalog(Provider.ID.anthropic, "@opencode/ai/providers/anthropic", [
          "claude-sonnet-4-5",
          "claude-opus-4-1",
          "claude-haiku-5-5",
        ])
        yield* keyCredential("anthropic", "sk-ant-test")
        const server = remote({ "https://api.anthropic.com/v1/models?limit=1000": anthropicListing })
        yield* server.install
        yield* drain

        expect(server.requests).toHaveLength(1)
        expect(server.requests[0]).toMatchObject({
          method: "GET",
          url: "https://api.anthropic.com/v1/models?limit=1000",
          headers: { "x-api-key": "sk-ant-test", "anthropic-version": "2023-06-01", accept: "application/json" },
        })
        // claude-opus-4-1 isn't listed; claude-sonnet-4-5 names the listed snapshot.
        expect(yield* modelIDs(Provider.ID.anthropic)).toEqual([
          "claude-fable-6",
          "claude-haiku-5-5",
          "claude-sonnet-4-5",
          "claude-sonnet-6",
        ])
        const models = yield* Model.Service
        expect(yield* models.get(Provider.ID.anthropic, Model.ID.make("claude-sonnet-4-5"))).toMatchObject({
          limit: { context: 1_000_000, output: 64_000 },
        })
        expect(yield* models.get(Provider.ID.anthropic, Model.ID.make("claude-haiku-5-5"))).toMatchObject({
          limit: { context: 1_000_000, output: 128_000 },
        })
        const fable = yield* models.get(Provider.ID.anthropic, Model.ID.make("claude-fable-6"))
        expect(fable).toMatchObject({
          modelID: "claude-fable-6",
          name: "Claude Fable 6",
          capabilities: { tools: true, input: ["text", "image", "pdf"], output: ["text"] },
          limit: { context: 2_000_000, output: 256_000 },
          time: { released: Date.parse("2026-12-01T00:00:00Z") },
          enabled: true,
        })
        // Fable always thinks, so it has effort levels and no switch to turn thinking off.
        expect(fable?.variants.map((variant): string => variant.id)).toEqual(["low", "xhigh"])
        expect(fable?.variants[0]?.settings).toMatchObject({ effort: "low", thinking: { type: "adaptive" } })
        const sonnet = yield* models.get(Provider.ID.anthropic, Model.ID.make("claude-sonnet-6"))
        expect(sonnet?.capabilities.input).toEqual(["text", "image"])
        expect(sonnet?.variants.map((variant): string => variant.id)).toEqual(["none", "low", "high"])
        expect(sonnet?.variants[0]?.settings).toMatchObject({ thinking: { type: "disabled" } })
      }),
    ),
  )

  it.effect("keeps the catalog when the listing fails", () =>
    withEnv({ ANTHROPIC_API_KEY: undefined }, () =>
      Effect.gen(function* () {
        yield* catalog(Provider.ID.anthropic, "@opencode/ai/providers/anthropic", [
          "claude-sonnet-4-5",
          "claude-opus-4-1",
        ])
        yield* keyCredential("anthropic", "sk-ant-revoked")
        const server = remote({})
        yield* server.install
        yield* drain

        expect(server.requests).toHaveLength(1)
        expect(yield* modelIDs(Provider.ID.anthropic)).toEqual(["claude-opus-4-1", "claude-sonnet-4-5"])
      }),
    ),
  )

  it.effect("keeps the catalog when the listing names none of its models", () =>
    withEnv({ ANTHROPIC_API_KEY: undefined }, () =>
      Effect.gen(function* () {
        yield* catalog(Provider.ID.anthropic, "@opencode/ai/providers/anthropic", [
          "claude-sonnet-4-5",
          "claude-opus-4-1",
        ])
        yield* keyCredential("anthropic", "sk-ant-proxy")
        const server = remote({
          "https://api.anthropic.com/v1/models?limit=1000": {
            data: [{ type: "model", id: "anthropic.claude-sonnet-4-5-v1:0", max_input_tokens: 200_000 }],
          },
        })
        yield* server.install
        yield* drain

        // The listed model is still offered: the endpoint says it serves it.
        expect(yield* modelIDs(Provider.ID.anthropic)).toEqual([
          "anthropic.claude-sonnet-4-5-v1:0",
          "claude-opus-4-1",
          "claude-sonnet-4-5",
        ])
      }),
    ),
  )

  it.effect("does not list a catalog provider without a key", () =>
    withEnv({ ANTHROPIC_API_KEY: undefined }, () =>
      Effect.gen(function* () {
        yield* catalog(Provider.ID.anthropic, "@opencode/ai/providers/anthropic", ["claude-sonnet-4-5"], {})
        const server = remote({ "https://api.anthropic.com/v1/models?limit=1000": anthropicListing })
        yield* server.install
        yield* drain

        expect(server.requests).toEqual([])
        expect(yield* modelIDs(Provider.ID.anthropic)).toEqual(["claude-sonnet-4-5"])
      }),
    ),
  )

  it.effect("applies each listing without waiting for a provider that doesn't answer", () =>
    withEnv({ ANTHROPIC_API_KEY: undefined }, () =>
      Effect.gen(function* () {
        yield* catalog(Provider.ID.anthropic, "@opencode/ai/providers/anthropic", [
          "claude-sonnet-4-5",
          "claude-opus-4-1",
        ])
        yield* keyCredential("anthropic", "sk-ant-test")
        yield* catalog(Provider.ID.openai, "@opencode/ai/providers/openai", ["gpt-5"], { apiKey: "sk-openai" })
        const server = remote(
          { "https://api.anthropic.com/v1/models?limit=1000": anthropicListing },
          "https://api.openai.com/v1/models",
        )
        yield* server.install
        yield* drain

        expect(server.requests.map((request) => request.url).toSorted()).toEqual([
          "https://api.anthropic.com/v1/models?limit=1000",
          "https://api.openai.com/v1/models",
        ])
        expect(yield* modelIDs(Provider.ID.anthropic)).not.toContain("claude-opus-4-1")
        expect(yield* modelIDs(Provider.ID.openai)).toEqual(["gpt-5"])
      }),
    ),
  )

  it.effect("lists the models once a key is added", () =>
    withEnv({ ANTHROPIC_API_KEY: undefined }, () =>
      Effect.gen(function* () {
        yield* catalog(Provider.ID.anthropic, "@opencode/ai/providers/anthropic", [
          "claude-sonnet-4-5",
          "claude-opus-4-1",
        ])
        const server = remote({ "https://api.anthropic.com/v1/models?limit=1000": anthropicListing })
        yield* server.install
        yield* drain
        expect(server.requests).toEqual([])

        yield* keyCredential("anthropic", "sk-ant-later")
        yield* drain

        expect(server.requests.map((request) => request.headers["x-api-key"])).toEqual(["sk-ant-later"])
        expect(yield* modelIDs(Provider.ID.anthropic)).toEqual([
          "claude-fable-6",
          "claude-haiku-5-5",
          "claude-sonnet-4-5",
          "claude-sonnet-6",
        ])
      }),
    ),
  )

  it.effect("does nothing while the flag is off", () =>
    withEnv({ ANTHROPIC_API_KEY: undefined }, () =>
      Effect.gen(function* () {
        yield* catalog(Provider.ID.anthropic, "@opencode/ai/providers/anthropic", [
          "claude-sonnet-4-5",
          "claude-opus-4-1",
        ])
        yield* keyCredential("anthropic", "sk-ant-test")
        const server = remote({ "https://api.anthropic.com/v1/models?limit=1000": anthropicListing })
        yield* server.installOff
        yield* drain

        expect(server.requests).toEqual([])
        expect(yield* modelIDs(Provider.ID.anthropic)).toEqual(["claude-opus-4-1", "claude-sonnet-4-5"])
      }),
    ),
  )

  it.effect("reads the Google, Together, xAI and Mistral listings", () =>
    Effect.gen(function* () {
      yield* catalog(Provider.ID.google, "@opencode/ai/providers/google", ["gemini-2.5-pro", "gemini-1.5-pro"], {
        apiKey: "google-key",
      })
      const together = Provider.ID.make("togetherai")
      yield* catalog(together, "@opencode/ai/providers/togetherai", ["moonshotai/Kimi-K2-Instruct", "old/retired"], {
        apiKey: "together-key",
      })
      const xai = Provider.ID.make("xai")
      yield* catalog(xai, "@opencode/ai/providers/xai", ["grok-4", "grok-3"], { apiKey: "xai-key" })
      yield* catalog(
        Provider.ID.mistral,
        "@opencode/ai/providers/mistral",
        ["mistral-large-latest", "codestral-2405"],
        {
          apiKey: "mistral-key",
          baseURL: "https://api.mistral.ai/v1/",
        },
      )
      const server = remote({
        "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000": {
          models: [
            {
              name: "models/gemini-2.5-pro",
              displayName: "Gemini 2.5 Pro",
              inputTokenLimit: 1_048_576,
              outputTokenLimit: 65_536,
              supportedGenerationMethods: ["generateContent"],
            },
            { name: "models/gemini-3-pro-preview", inputTokenLimit: 1_048_576, outputTokenLimit: 65_536 },
          ],
        },
        "https://api.together.xyz/v1/models": [
          { id: "moonshotai/Kimi-K2-Instruct", type: "chat", display_name: "Kimi K2", context_length: 131_072 },
          { id: "new/chat-model", type: "chat", display_name: "New Chat", context_length: 32_768 },
          { id: "BAAI/bge-large", type: "embedding", context_length: 512 },
        ],
        "https://api.x.ai/v1/language-models": {
          models: [{ id: "grok-4-0709", aliases: ["grok-4", "grok-4-latest"], input_modalities: ["text", "image"] }],
        },
        "https://api.mistral.ai/v1/models": {
          object: "list",
          data: [
            {
              id: "mistral-large-2411",
              aliases: ["mistral-large-latest"],
              max_context_length: 131_072,
              capabilities: { completion_chat: true, function_calling: true, vision: false },
            },
            {
              id: "magistral-medium-2509",
              name: "Magistral Medium",
              max_context_length: 40_960,
              capabilities: { completion_chat: true, function_calling: true, vision: true },
            },
            {
              id: "mistral-embed",
              max_context_length: 8192,
              capabilities: { completion_chat: false, function_calling: false, vision: false },
            },
          ],
        },
      })
      yield* server.install
      yield* drain

      expect(Object.fromEntries(server.requests.map((request) => [request.url, request.headers]))).toMatchObject({
        "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000": { "x-goog-api-key": "google-key" },
        "https://api.together.xyz/v1/models": { authorization: "Bearer together-key" },
        "https://api.x.ai/v1/language-models": { authorization: "Bearer xai-key" },
        "https://api.mistral.ai/v1/models": { authorization: "Bearer mistral-key" },
      })
      const models = yield* Model.Service
      // Google and xAI listings don't say which models are for chat, so nothing new is added from them.
      expect(yield* modelIDs(Provider.ID.google)).toEqual(["gemini-2.5-pro"])
      expect(yield* models.get(Provider.ID.google, Model.ID.make("gemini-2.5-pro"))).toMatchObject({
        limit: { context: 1_048_576, output: 65_536 },
      })
      expect(yield* modelIDs(together)).toEqual(["moonshotai/Kimi-K2-Instruct", "new/chat-model"])
      expect(yield* models.get(together, Model.ID.make("moonshotai/Kimi-K2-Instruct"))).toMatchObject({
        limit: { context: 131_072, output: 64_000 },
      })
      expect(yield* models.get(together, Model.ID.make("new/chat-model"))).toMatchObject({
        name: "New Chat",
        limit: { context: 32_768 },
      })
      expect(yield* modelIDs(xai)).toEqual(["grok-4"])
      expect(yield* modelIDs(Provider.ID.mistral)).toEqual(["magistral-medium-2509", "mistral-large-latest"])
      expect(yield* models.get(Provider.ID.mistral, Model.ID.make("mistral-large-latest"))).toMatchObject({
        limit: { context: 131_072 },
      })
      expect(yield* models.get(Provider.ID.mistral, Model.ID.make("magistral-medium-2509"))).toMatchObject({
        name: "Magistral Medium",
        capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
        limit: { context: 40_960 },
      })
    }),
  )

  it.effect("lists a configured OpenAI-compatible server's models and keeps the configured ones", () =>
    Effect.gen(function* () {
      const providerID = Provider.ID.make("my-server")
      const server = remote({
        "http://127.0.0.1:9999/v1/models": {
          object: "list",
          data: [
            { id: "qwen3-32b", object: "model", owned_by: "sglang", max_model_len: 32_768 },
            { id: "nomic-embed", object: "model", type: "embedding" },
            { id: "pinned", object: "model", max_model_len: 8192 },
          ],
        },
      })
      yield* server.install
      const plugin = yield* Plugin.Service
      yield* ConfigProviderPlugin.Plugin.effect(yield* PluginHost.make(plugin, "test")).pipe(
        Effect.provide(
          Config.testLayer([
            new Document({
              type: "document",
              info: decodeConfig({
                providers: {
                  "my-server": {
                    name: "My Server",
                    package: "@opencode/ai/providers/openai-compatible",
                    settings: { baseURL: "http://127.0.0.1:9999/v1", apiKey: "local-key" },
                    models: { pinned: { name: "Pinned", limit: { context: 4096, output: 1024 } } },
                  },
                },
              }),
            }),
          ]),
        ),
      )
      yield* drain

      expect(server.requests.at(-1)).toMatchObject({
        url: "http://127.0.0.1:9999/v1/models",
        headers: { authorization: "Bearer local-key" },
      })
      expect(yield* modelIDs(providerID)).toEqual(["pinned", "qwen3-32b"])
      const models = yield* Model.Service
      expect(yield* models.get(providerID, Model.ID.make("qwen3-32b"))).toMatchObject({
        name: "qwen3-32b",
        capabilities: { tools: true, input: ["text"], output: ["text"] },
        limit: { context: 32_768 },
        enabled: true,
      })
      // Configured models are the user's word, so the listing doesn't change them.
      expect(yield* models.get(providerID, Model.ID.make("pinned"))).toMatchObject({
        name: "Pinned",
        limit: { context: 4096, output: 1024 },
      })
    }),
  )
})
