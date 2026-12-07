import { Config } from "@opencode/core/config"
import { Flag } from "@opencode/core/flag"
import { Model } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { ProviderPlugins } from "@opencode/core/plugin/provider"
import { LlamaCppPlugin, make } from "@opencode/core/plugin/provider/llamacpp"
import { Provider } from "@opencode/core/provider"
import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { eventually } from "../lib/eventually"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(Layer.merge(PluginTestLayer, Config.testLayer()))

const addPlugin = Effect.fn(function* (origin: string, flags = "model_discovery") {
  const plugin = yield* Plugin.Service
  yield* make(origin, "1 hour")
    .effect(yield* PluginHost.make(plugin, "test"))
    .pipe(Effect.provide(Flag.testLayer([], { overrides: flags })))
})

const remoteModel = (id: string, owned_by = "llamacpp") => ({
  id,
  object: "model",
  created: 1,
  owned_by,
  meta: { vocab_type: 2, n_vocab: 151_936, n_ctx_train: 262_144, n_embd: 2560, n_params: 4_000_000_000, size: 1 },
})

describe("LlamaCppPlugin", () => {
  test("is registered as a built-in provider plugin", () => {
    expect(LlamaCppPlugin.id).toBe("opencode.provider.llamacpp")
    expect(ProviderPlugins.map((item) => item.id)).toContain("opencode.provider.llamacpp")
  })

  it.live("discovers the served model with the context and capabilities the server runs with", () =>
    Effect.acquireUseRelease(
      Effect.sync(() =>
        Bun.serve({
          port: 0,
          fetch: (request) => {
            if (new URL(request.url).pathname === "/props")
              return Response.json({
                default_generation_settings: { n_ctx: 16_384, params: {} },
                total_slots: 1,
                modalities: { vision: true, audio: false },
                chat_template_caps: { supports_tool_calls: true, supports_tools: true },
              })
            return Response.json({
              object: "list",
              data: [remoteModel("Qwen3-4B-Q4_K_M.gguf"), remoteModel("foreign-model", "other")],
            })
          },
        }),
      ),
      (server) =>
        Effect.gen(function* () {
          const providers = yield* Provider.Service
          const modelState = yield* Model.Service
          const providerID = Provider.ID.make("llamacpp")
          yield* addPlugin(server.url.origin)
          const model = yield* eventually(
            modelState.get(providerID, Model.ID.make("Qwen3-4B-Q4_K_M.gguf")),
            (item) => item !== undefined,
          )

          expect(yield* providers.get(providerID)).toEqual({
            id: providerID,
            name: "llama.cpp",
            activation: "enabled",
            package: "@opencode/ai/providers/openai-compatible",
            settings: { baseURL: `${server.url.origin}/v1`, provider: "llamacpp", apiKey: "" },
          })
          expect(model).toMatchObject({
            capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
            limit: { context: 16_384 },
          })
          expect(yield* modelState.get(providerID, Model.ID.make("foreign-model"))).toBeUndefined()
        }),
      (server) => Effect.promise(() => server.stop(true)),
    ),
  )

  it.live("falls back to the training context of servers without /props", () =>
    Effect.acquireUseRelease(
      Effect.sync(() =>
        Bun.serve({
          port: 0,
          fetch: (request) =>
            new URL(request.url).pathname === "/props"
              ? new Response("not found", { status: 404 })
              : Response.json({ object: "list", data: [remoteModel("model.gguf")] }),
        }),
      ),
      (server) =>
        Effect.gen(function* () {
          const modelState = yield* Model.Service
          yield* addPlugin(server.url.origin)
          const model = yield* eventually(
            modelState.get(Provider.ID.make("llamacpp"), Model.ID.make("model.gguf")),
            (item) => item !== undefined,
          )
          expect(model).toMatchObject({
            capabilities: { tools: false, input: ["text"] },
            limit: { context: 262_144 },
          })
        }),
      (server) => Effect.promise(() => server.stop(true)),
    ),
  )

  it.live("stays off while model_discovery is off", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const state = { requests: 0 }
        return {
          state,
          server: Bun.serve({
            port: 0,
            fetch: () => {
              state.requests++
              return Response.json({ object: "list", data: [remoteModel("model.gguf")] })
            },
          }),
        }
      }),
      ({ state, server }) =>
        Effect.gen(function* () {
          const providers = yield* Provider.Service
          yield* addPlugin(server.url.origin, "-model_discovery")
          yield* Effect.promise(() => Bun.sleep(50))
          expect(state.requests).toBe(0)
          expect(yield* providers.get(Provider.ID.make("llamacpp"))).toBeUndefined()
        }),
      ({ server }) => Effect.promise(() => server.stop(true)),
    ),
  )
})
