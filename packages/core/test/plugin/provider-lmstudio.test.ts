import { Bus } from "@opencode/core/bus"
import { Config } from "@opencode/core/config"
import { Credential } from "@opencode/core/credential"
import { Flag } from "@opencode/core/flag"
import { Integration } from "@opencode/core/integration"
import { Model } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { LMStudioPlugin, make } from "@opencode/core/plugin/provider/lmstudio"
import { ProviderPlugins } from "@opencode/core/plugin/provider"
import { Provider } from "@opencode/core/provider"
import { Document, Event, Info } from "@opencode/schema/config"
import { describe, expect, test } from "bun:test"
import { Duration, Effect, Layer, Schema } from "effect"
import { eventually } from "../lib/eventually"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(Layer.merge(PluginTestLayer, Config.testLayer()))
const decode = Schema.decodeUnknownSync(Info)

const addPlugin = Effect.fn(function* (origin: string, interval: Duration.Input = "1 hour") {
  const plugin = yield* Plugin.Service
  const host = yield* PluginHost.make(plugin, "test")
  yield* make(origin, interval).effect(host)
})

describe("LMStudioPlugin", () => {
  test("is registered as a built-in provider plugin", () => {
    expect(LMStudioPlugin.id).toBe("opencode.provider.lmstudio")
    expect(ProviderPlugins.map((item) => item.id)).toContain("opencode.provider.lmstudio")
  })

  it.live("discovers local language models with their capabilities and effective context", () =>
    Effect.acquireUseRelease(
      Effect.sync(() =>
        Bun.serve({
          port: 0,
          fetch: () =>
            Response.json({
              models: [
                {
                  type: "llm",
                  key: "google/gemma-4-26b-a4b",
                  display_name: "Gemma 4 26B A4B",
                  architecture: "gemma4",
                  loaded_instances: [{ config: { context_length: 32_768 } }, { config: { context_length: 16_384 } }],
                  max_context_length: 262_144,
                  capabilities: { vision: true, trained_for_tool_use: true },
                },
                {
                  type: "llm",
                  key: "deepseek-r1",
                  display_name: "DeepSeek R1",
                  architecture: "deepseek",
                  loaded_instances: [],
                  max_context_length: 131_072,
                  capabilities: { vision: false, trained_for_tool_use: false },
                },
                {
                  type: "llm",
                  key: "unknown-context",
                  display_name: "Unknown Context",
                  loaded_instances: [],
                  max_context_length: 0,
                },
                {
                  type: "embedding",
                  key: "nomic-embed",
                  display_name: "Nomic Embed",
                  loaded_instances: [],
                  max_context_length: 2048,
                },
                {
                  type: "decision",
                  key: "clef-flash",
                  display_name: "Clef Flash",
                  loaded_instances: [],
                  max_context_length: null,
                  has_vision_adapter: true,
                },
              ],
            }),
        }),
      ),
      (server) =>
        Effect.gen(function* () {
          const providers = yield* Provider.Service
          const modelState = yield* Model.Service
          yield* addPlugin(server.url.origin)
          const providerID = Provider.ID.make("lmstudio")
          const gemma = yield* eventually(
            modelState.get(providerID, Model.ID.make("google/gemma-4-26b-a4b")),
            (model) => model !== undefined,
          )

          expect(yield* providers.get(providerID)).toEqual({
            id: providerID,
            name: "LM Studio",
            activation: "enabled",
            package: "@opencode/ai/providers/openai-compatible",
            settings: { baseURL: `${server.url.origin}/v1`, provider: "lmstudio", apiKey: "" },
          })
          expect((yield* providers.available()).map((provider) => provider.id)).toContain(providerID)
          expect(gemma).toMatchObject({
            family: "gemma4",
            name: "Gemma 4 26B A4B",
            capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
            limit: { context: 16_384, output: 32_000 },
          })
          expect(yield* modelState.get(providerID, Model.ID.make("deepseek-r1"))).toMatchObject({
            capabilities: { tools: false, input: ["text"], output: ["text"] },
            limit: { context: 131_072, output: 32_000 },
          })
          expect(yield* modelState.get(providerID, Model.ID.make("unknown-context"))).toMatchObject({
            limit: { context: 200_000, output: 32_000 },
          })
          expect(yield* modelState.get(providerID, Model.ID.make("nomic-embed"))).toBeUndefined()
          expect(yield* modelState.get(providerID, Model.ID.make("clef-flash"))).toBeUndefined()
          expect(
            (yield* modelState.available(["decision"])).find((model) => model.providerID === providerID),
          ).toMatchObject({
            id: "clef-flash",
            type: "decision",
            name: "Clef Flash",
            package: "@opencode/ai/providers/openai-compatible/decisions",
            capabilities: { tools: false, input: ["text", "image"], output: ["decision"] },
            limit: { context: 200_000 },
          })
        }),
      (server) => Effect.promise(() => server.stop(true)),
    ),
  )

  it.live("refreshes the catalog when LM Studio models change", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const models: Array<Record<string, unknown>> = []
        return {
          models,
          server: Bun.serve({ port: 0, fetch: () => Response.json({ models }) }),
        }
      }),
      ({ models, server }) =>
        Effect.gen(function* () {
          const providers = yield* Provider.Service
          const modelState = yield* Model.Service
          const providerID = Provider.ID.make("lmstudio")
          yield* addPlugin(server.url.origin, "5 millis")
          expect(yield* providers.get(providerID)).toBeUndefined()

          models.push({
            type: "llm",
            key: "qwen/qwen3-coder",
            display_name: "Qwen 3 Coder",
            architecture: "qwen3",
            loaded_instances: [],
            max_context_length: 65_536,
            capabilities: { vision: false, trained_for_tool_use: true },
          })
          expect(
            yield* eventually(
              modelState.get(providerID, Model.ID.make("qwen/qwen3-coder")),
              (model) => model !== undefined,
            ),
          ).toMatchObject({ name: "Qwen 3 Coder" })

          models.splice(0)
          yield* eventually(providers.get(providerID), (provider) => provider === undefined)
        }),
      ({ server }) => Effect.promise(() => server.stop(true)),
    ),
  )

  it.live(
    "discovers from configured endpoints with bearer authentication",
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          const requests: Array<{ authorization: string | null; path: string }> = []
          const model = (key: string) => ({
            type: "llm",
            key,
            display_name: key,
            loaded_instances: [],
            max_context_length: 32_768,
          })
          return {
            requests,
            initial: Bun.serve({ port: 0, fetch: () => Response.json({ models: [model("initial-model")] }) }),
            configured: Bun.serve({
              port: 0,
              fetch: (request) => {
                requests.push({
                  authorization: request.headers.get("authorization"),
                  path: new URL(request.url).pathname,
                })
                return Response.json({ models: [model("configured-model")] })
              },
            }),
          }
        }),
        ({ requests, initial, configured }) =>
          Effect.gen(function* () {
            const bus = yield* Bus.Service
            const providers = yield* Provider.Service
            const modelState = yield* Model.Service
            const config = yield* Config.Test
            const providerID = Provider.ID.make("lmstudio")
            yield* addPlugin(initial.url.origin)
            yield* eventually(
              modelState.get(providerID, Model.ID.make("initial-model")),
              (model) => model !== undefined,
            )

            const baseURL = `${configured.url.origin}/proxy/v1`
            yield* config.setEntries([configuration(baseURL, "secret")])
            yield* bus.publish(Event.Updated, {})
            yield* eventually(
              modelState.get(providerID, Model.ID.make("configured-model")),
              (model) => model !== undefined,
            )

            expect(requests).toContainEqual({ authorization: "Bearer secret", path: "/proxy/api/v1/models" })
            expect(yield* modelState.get(providerID, Model.ID.make("initial-model"))).toBeUndefined()
            expect((yield* providers.get(providerID))?.settings).toEqual({
              baseURL,
              provider: "lmstudio",
              apiKey: "secret",
            })

            requests.splice(0)
            yield* config.setEntries([configuration(baseURL, "secret"), configuration(baseURL, null)])
            yield* bus.publish(Event.Updated, {})
            yield* eventually(providers.get(providerID), (provider) => provider?.settings?.apiKey === "")
            expect(requests).toContainEqual({ authorization: null, path: "/proxy/api/v1/models" })

            requests.splice(0)
            const apiBaseURL = `${configured.url.origin}/proxy/api/v1`
            yield* config.setEntries([configuration(apiBaseURL, "api-secret")])
            yield* bus.publish(Event.Updated, {})
            yield* eventually(providers.get(providerID), (provider) => provider?.settings?.baseURL === apiBaseURL)
            expect(requests).toContainEqual({ authorization: "Bearer api-secret", path: "/proxy/api/v1/models" })
          }),
        ({ initial, configured }) => Effect.promise(() => Promise.all([initial.stop(true), configured.stop(true)])),
      ),
    10_000,
  )

  it.live("discovers with a key saved through /connect as soon as it is saved", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const requests: Array<string | null> = []
        return {
          requests,
          server: Bun.serve({
            port: 0,
            fetch: (request) => {
              requests.push(request.headers.get("authorization"))
              if (request.headers.get("authorization") !== "Bearer saved-key")
                return Response.json({ error: { code: "invalid_api_key" } }, { status: 401 })
              return Response.json({
                models: [
                  {
                    type: "llm",
                    key: "secured-model",
                    display_name: "Secured",
                    loaded_instances: [],
                    max_context_length: 8192,
                  },
                ],
              })
            },
          }),
        }
      }),
      ({ requests, server }) =>
        Effect.gen(function* () {
          const credentials = yield* Credential.Service
          const integrations = yield* Integration.Service
          const modelState = yield* Model.Service
          const providerID = Provider.ID.make("lmstudio")
          yield* integrations.transform((editor) => {
            editor.update(Integration.ID.make("lmstudio"), (integration) => {
              integration.name = "LMStudio"
            })
            editor.method.update({ integrationID: Integration.ID.make("lmstudio"), method: { type: "key" } })
          })
          yield* addPlugin(server.url.origin)
          yield* eventually(
            Effect.sync(() => requests.length),
            (count) => count > 0,
          )
          expect(requests).toEqual([null])

          yield* credentials.create({
            integrationID: Integration.ID.make("lmstudio"),
            value: Credential.Key.make({ type: "key", key: "saved-key" }),
          })
          yield* eventually(modelState.get(providerID, Model.ID.make("secured-model")), (model) => model !== undefined)
          expect(requests.at(-1)).toBe("Bearer saved-key")
          // The saved key stays listed under the integration, so /connect can still manage it.
          expect(yield* integrations.get(Integration.ID.make("lmstudio"))).toBeDefined()
        }),
      ({ server }) => Effect.promise(() => server.stop(true)),
    ),
  )

  it.live("keeps sending the integration's env key after models load", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        process.env.OPENCODE_TEST_LMSTUDIO_KEY = "env-key"
        const requests: Array<string | null> = []
        return {
          requests,
          server: Bun.serve({
            port: 0,
            fetch: (request) => {
              requests.push(request.headers.get("authorization"))
              if (request.headers.get("authorization") !== "Bearer env-key")
                return Response.json({ error: { code: "invalid_api_key" } }, { status: 401 })
              return Response.json({
                models: [
                  {
                    type: "llm",
                    key: "secured-model",
                    display_name: "Secured",
                    loaded_instances: [],
                    max_context_length: 8192,
                  },
                ],
              })
            },
          }),
        }
      }),
      ({ requests, server }) =>
        Effect.gen(function* () {
          const integrations = yield* Integration.Service
          const modelState = yield* Model.Service
          yield* integrations.transform((editor) => {
            editor.update(Integration.ID.make("lmstudio"), (integration) => {
              integration.name = "LMStudio"
            })
            editor.method.update({
              integrationID: Integration.ID.make("lmstudio"),
              method: { type: "env", names: ["OPENCODE_TEST_LMSTUDIO_KEY"] },
            })
          })
          yield* addPlugin(server.url.origin, "5 millis")
          yield* eventually(
            modelState.get(Provider.ID.make("lmstudio"), Model.ID.make("secured-model")),
            (model) => model !== undefined,
          )
          yield* eventually(
            Effect.sync(() => requests.length),
            (count) => count >= 3,
          )

          expect(requests.every((authorization) => authorization === "Bearer env-key")).toBe(true)
          expect(yield* integrations.get(Integration.ID.make("lmstudio"))).toBeDefined()
        }),
      ({ server }) =>
        Effect.promise(() => server.stop(true)).pipe(
          Effect.ensuring(Effect.sync(() => delete process.env.OPENCODE_TEST_LMSTUDIO_KEY)),
        ),
    ),
  )

  it.live("shares discovery requests across plugin instances", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const requests = { count: 0 }
        return {
          requests,
          server: Bun.serve({
            port: 0,
            fetch: () => {
              requests.count++
              return Response.json({
                models: [
                  {
                    type: "llm",
                    key: "shared-model",
                    display_name: "Shared Model",
                    loaded_instances: [],
                    max_context_length: 32_768,
                  },
                ],
              })
            },
          }),
        }
      }),
      ({ requests, server }) =>
        Effect.gen(function* () {
          const modelState = yield* Model.Service
          yield* addPlugin(server.url.origin)
          yield* addPlugin(server.url.origin)
          yield* eventually(
            modelState.get(Provider.ID.make("lmstudio"), Model.ID.make("shared-model")),
            (model) => model !== undefined,
          )
          expect(requests.count).toBe(1)
        }),
      ({ server }) => Effect.promise(() => server.stop(true)),
    ),
  )

  it.live("replaces the credential-gated Models.dev catalog when discovery succeeds", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const models = [
          {
            type: "llm",
            key: "discovered-model",
            display_name: "Discovered Model",
            loaded_instances: [],
            max_context_length: 32_768,
          },
        ]
        return { models, server: Bun.serve({ port: 0, fetch: () => Response.json({ models }) }) }
      }),
      ({ models, server }) =>
        Effect.gen(function* () {
          const providers = yield* Provider.Service
          const modelState = yield* Model.Service
          const integrations = yield* Integration.Service
          const providerID = Provider.ID.make("lmstudio")
          yield* integrations.transform((editor) => {
            editor.update(Integration.ID.make("lmstudio"), (integration) => {
              integration.name = "LMStudio"
            })
            editor.method.update({
              integrationID: Integration.ID.make("lmstudio"),
              method: { type: "env", names: ["LMSTUDIO_API_KEY"] },
            })
          })
          yield* providers.transform((editor) => {
            editor.update(providerID, (provider) => {
              provider.name = "LMStudio"
              provider.package = "@opencode/ai/providers/openai-compatible"
              provider.integrationID = Integration.ID.make("lmstudio")
            })
            editor.models.update(providerID, Model.ID.make("static-model"), () => {})
          })

          expect((yield* providers.available()).map((provider) => provider.id)).not.toContain(providerID)
          yield* addPlugin(server.url.origin, "5 millis")
          yield* eventually(
            modelState.get(providerID, Model.ID.make("discovered-model")),
            (model) => model !== undefined,
          )

          expect(yield* integrations.get(Integration.ID.make("lmstudio"))).toBeUndefined()
          expect((yield* providers.get(providerID))?.integrationID).toBeUndefined()
          expect(yield* modelState.get(providerID, Model.ID.make("static-model"))).toBeUndefined()
          expect((yield* providers.available()).map((provider) => provider.id)).toContain(providerID)

          yield* integrations.transform((editor) => {
            editor.update(Integration.ID.make("lmstudio"), (integration) => {
              integration.name = "Configured LM Studio"
            })
            editor.method.update({ integrationID: Integration.ID.make("lmstudio"), method: { type: "key" } })
          })
          expect((yield* providers.available()).map((provider) => provider.id)).toContain(providerID)

          models.splice(0)
          yield* eventually(
            providers.snapshot(),
            (snapshot) => snapshot.records.get(providerID)?.models.has(Model.ID.make("static-model")) === true,
          )
          expect(yield* modelState.get(providerID, Model.ID.make("discovered-model"))).toBeUndefined()
          expect(yield* modelState.get(providerID, Model.ID.make("static-model"))).toBeUndefined()
          expect(yield* integrations.get(Integration.ID.make("lmstudio"))).toBeDefined()
          expect((yield* providers.get(providerID))?.integrationID).toBe(Integration.ID.make("lmstudio"))
        }),
      ({ server }) => Effect.promise(() => server.stop(true)),
    ),
  )

  it.live("offers each reasoning setting a model lists as a variant while model_discovery is on", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const model = (key: string, reasoning: unknown) => ({
          type: "llm",
          key,
          display_name: key,
          loaded_instances: [{ config: { context_length: 32_768 } }],
          max_context_length: 32_768,
          capabilities: { vision: false, trained_for_tool_use: true, reasoning },
        })
        return Bun.serve({
          port: 0,
          fetch: () =>
            Response.json({
              models: [
                model("qwen/qwen3-8b", { allowed_options: ["off", "on"], default: "on" }),
                model("openai/gpt-oss-20b", { allowed_options: ["low", "medium", "high"], default: "medium" }),
                model("qwen/qwen3.8-27b", { allowed_options: ["off", "low", "medium", "xhigh"], default: "xhigh" }),
                model("google/gemma-3-4b", null),
              ],
            }),
        })
      }),
      (server) =>
        Effect.gen(function* () {
          const modelState = yield* Model.Service
          const providerID = Provider.ID.make("lmstudio")
          const plugin = yield* Plugin.Service
          yield* make(server.url.origin, "1 hour")
            .effect(yield* PluginHost.make(plugin, "test"))
            .pipe(Effect.provide(Flag.testLayer([], { overrides: "model_discovery" })))
          const variants = Effect.fn(function* (id: string) {
            const item = yield* eventually(
              modelState.get(providerID, Model.ID.make(id)),
              (model) => model !== undefined,
            )
            return item?.variants.map((variant) => [variant.id, variant.settings?.reasoningEffort])
          })

          expect(yield* variants("qwen/qwen3-8b")).toEqual([
            ["none", "off"],
            ["thinking", "on"],
          ])
          expect(yield* variants("openai/gpt-oss-20b")).toEqual([
            ["low", "low"],
            ["medium", "medium"],
            ["high", "high"],
          ])
          expect(yield* variants("qwen/qwen3.8-27b")).toEqual([
            ["none", "off"],
            ["low", "low"],
            ["medium", "medium"],
            ["xhigh", "xhigh"],
          ])
          expect(yield* variants("google/gemma-3-4b")).toEqual([])
        }),
      (server) => Effect.promise(() => server.stop(true)),
    ),
  )

  it.live(
    "offers only the loaded instances, by the identifiers requests name them by, while model_discovery is on",
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() =>
          Bun.serve({
            port: 0,
            fetch: () =>
              Response.json({
                models: [
                  {
                    type: "llm",
                    key: "openai-community/gpt2",
                    display_name: "gpt2",
                    loaded_instances: [],
                    max_context_length: 1024,
                  },
                  {
                    type: "llm",
                    key: "Qwen/Qwen4-35B-A3B",
                    display_name: "Qwen4-35B-A3B",
                    loaded_instances: [{ id: "Qwen/Qwen4-35B-A3B-abliterated", config: { context_length: 1_048_576 } }],
                    max_context_length: 1_048_576,
                  },
                  {
                    type: "llm",
                    key: "qwen/qwen3-8b",
                    display_name: "Qwen3 8B",
                    loaded_instances: [
                      { id: "qwen/qwen3-8b", config: { context_length: 32_768 } },
                      { id: "qwen/qwen3-8b:2", config: { context_length: 16_384 } },
                    ],
                    max_context_length: 40_960,
                  },
                ],
              }),
          }),
        ),
        (server) =>
          Effect.gen(function* () {
            const modelState = yield* Model.Service
            const providerID = Provider.ID.make("lmstudio")
            const plugin = yield* Plugin.Service
            yield* make(server.url.origin, "1 hour")
              .effect(yield* PluginHost.make(plugin, "test"))
              .pipe(Effect.provide(Flag.testLayer([], { overrides: "model_discovery" })))
            const loaded = yield* eventually(
              modelState.get(providerID, Model.ID.make("Qwen/Qwen4-35B-A3B-abliterated")),
              (model) => model !== undefined,
            )

            expect(loaded).toMatchObject({ name: "Qwen/Qwen4-35B-A3B-abliterated", limit: { context: 1_048_576 } })
            expect(yield* modelState.get(providerID, Model.ID.make("qwen/qwen3-8b"))).toMatchObject({
              name: "Qwen3 8B",
              limit: { context: 32_768 },
            })
            expect(yield* modelState.get(providerID, Model.ID.make("qwen/qwen3-8b:2"))).toMatchObject({
              name: "qwen/qwen3-8b:2",
              limit: { context: 16_384 },
            })
            // Downloaded but not loaded, and the key of a model loaded under another identifier: requests can't name them.
            expect(yield* modelState.get(providerID, Model.ID.make("openai-community/gpt2"))).toBeUndefined()
            expect(yield* modelState.get(providerID, Model.ID.make("Qwen/Qwen4-35B-A3B"))).toBeUndefined()
          }),
        (server) => Effect.promise(() => server.stop(true)),
      ),
  )

  it.live("offers no variants while model_discovery is off", () =>
    Effect.acquireUseRelease(
      Effect.sync(() =>
        Bun.serve({
          port: 0,
          fetch: () =>
            Response.json({
              models: [
                {
                  type: "llm",
                  key: "qwen/qwen3-8b",
                  display_name: "Qwen3 8B",
                  loaded_instances: [],
                  max_context_length: 32_768,
                  capabilities: {
                    vision: false,
                    trained_for_tool_use: true,
                    reasoning: { allowed_options: ["off", "on"], default: "on" },
                  },
                },
              ],
            }),
        }),
      ),
      (server) =>
        Effect.gen(function* () {
          const modelState = yield* Model.Service
          const plugin = yield* Plugin.Service
          yield* make(server.url.origin, "1 hour")
            .effect(yield* PluginHost.make(plugin, "test"))
            .pipe(Effect.provide(Flag.testLayer([], { overrides: "-model_discovery" })))
          const item = yield* eventually(
            modelState.get(Provider.ID.make("lmstudio"), Model.ID.make("qwen/qwen3-8b")),
            (model) => model !== undefined,
          )
          expect(item?.variants).toEqual([])
        }),
      (server) => Effect.promise(() => server.stop(true)),
    ),
  )

  it.live("asks for a server URL when connecting while model_discovery is on", () =>
    Effect.gen(function* () {
      const integrations = yield* Integration.Service
      const plugin = yield* Plugin.Service
      // Nothing answers here, so the integration stays to be connected.
      yield* make("http://127.0.0.1:9", "1 hour")
        .effect(yield* PluginHost.make(plugin, "test"))
        .pipe(Effect.provide(Flag.testLayer([], { overrides: "model_discovery" })))

      const integration = yield* integrations.get(Integration.ID.make("lmstudio"))
      expect(integration?.name).toBe("LM Studio")
      expect(integration?.methods).toMatchObject([
        {
          type: "key",
          label: "API key",
          form: [{ type: "string", key: "baseURL", placeholder: "http://127.0.0.1:1234", required: false }],
        },
        {
          id: "server",
          type: "external",
          form: [{ type: "string", key: "baseURL", placeholder: "http://127.0.0.1:1234", required: true }],
        },
      ])
    }),
  )

  it.live("keeps the connection form while a running server is found and model_discovery is on", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const models = [
          {
            type: "llm",
            key: "running-model",
            display_name: "Running",
            loaded_instances: [{ config: { context_length: 8192 } }],
            max_context_length: 8192,
          },
        ]
        return Bun.serve({ port: 0, fetch: () => Response.json({ models }) })
      }),
      (server) =>
        Effect.gen(function* () {
          const integrations = yield* Integration.Service
          const models = yield* Model.Service
          const plugin = yield* Plugin.Service
          yield* make(server.url.origin, "1 hour")
            .effect(yield* PluginHost.make(plugin, "test"))
            .pipe(Effect.provide(Flag.testLayer([], { overrides: "model_discovery" })))
          yield* eventually(
            models.get(Provider.ID.make("lmstudio"), Model.ID.make("running-model")),
            (model) => model !== undefined,
          )

          // The server answers without a connection, and its integration still offers one at another address or key.
          const integration = yield* integrations.get(Integration.ID.make("lmstudio"))
          expect(integration?.connections ?? []).toEqual([])
          expect(integration?.methods).toMatchObject([
            { type: "key", label: "API key" },
            { id: "server", type: "external", label: "Server without an API key" },
          ])
        }),
      (server) => Effect.promise(() => server.stop(true)),
    ),
  )

  it.live("discovers from the server URL saved with a connection, with or without a key", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const requests: Array<{ authorization: string | null; path: string }> = []
        const serve = (key: string) =>
          Bun.serve({
            port: 0,
            fetch: (request) => {
              requests.push({
                authorization: request.headers.get("authorization"),
                path: new URL(request.url).pathname,
              })
              return Response.json({
                models: [
                  {
                    type: "llm",
                    key,
                    display_name: key,
                    loaded_instances: [{ config: { context_length: 8192 } }],
                    max_context_length: 8192,
                  },
                ],
              })
            },
          })
        return { requests, local: serve("local-model"), studio: serve("studio-model") }
      }),
      ({ requests, local, studio }) =>
        Effect.gen(function* () {
          const credentials = yield* Credential.Service
          const providers = yield* Provider.Service
          const modelState = yield* Model.Service
          const providerID = Provider.ID.make("lmstudio")
          const integrationID = Integration.ID.make("lmstudio")
          const plugin = yield* Plugin.Service
          yield* make(local.url.origin, "1 hour")
            .effect(yield* PluginHost.make(plugin, "test"))
            .pipe(Effect.provide(Flag.testLayer([], { overrides: "model_discovery" })))
          yield* eventually(modelState.get(providerID, Model.ID.make("local-model")), (model) => model !== undefined)

          // The form names the server alone; discovery and requests use its /v1.
          const keyless = yield* credentials.create({
            integrationID,
            value: Credential.External.make({
              type: "external",
              methodID: Integration.MethodID.make("server"),
              metadata: { baseURL: `${studio.url.origin}/` },
            }),
          })
          yield* eventually(modelState.get(providerID, Model.ID.make("studio-model")), (model) => model !== undefined)
          expect(yield* modelState.get(providerID, Model.ID.make("local-model"))).toBeUndefined()
          expect((yield* providers.get(providerID))?.settings).toEqual({
            baseURL: `${studio.url.origin}/v1`,
            provider: "lmstudio",
            apiKey: "",
          })
          expect((yield* providers.available()).map((provider) => provider.id)).toContain(providerID)
          expect(requests.at(-1)).toEqual({ authorization: null, path: "/api/v1/models" })

          yield* credentials.remove(keyless.id)
          yield* eventually(modelState.get(providerID, Model.ID.make("local-model")), (model) => model !== undefined)

          requests.splice(0)
          yield* credentials.create({
            integrationID,
            value: Credential.Key.make({
              type: "key",
              key: "studio-key",
              metadata: { baseURL: `${studio.url.origin}/v1` },
            }),
          })
          yield* eventually(modelState.get(providerID, Model.ID.make("studio-model")), (model) => model !== undefined)
          expect(requests).toContainEqual({ authorization: "Bearer studio-key", path: "/api/v1/models" })
        }),
      ({ local, studio }) => Effect.promise(() => Promise.all([local.stop(true), studio.stop(true)])),
    ),
  )
})

function configuration(baseURL: string, apiKey: string | null) {
  return new Document({
    type: "document",
    info: decode({ providers: { lmstudio: { settings: { baseURL, apiKey } } } }),
  })
}
