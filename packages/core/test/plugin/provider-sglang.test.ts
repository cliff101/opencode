import { Config } from "@opencode/core/config"
import { Flag } from "@opencode/core/flag"
import { Model } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { ProviderPlugins } from "@opencode/core/plugin/provider"
import { make, SGLangPlugin } from "@opencode/core/plugin/provider/sglang"
import { Provider } from "@opencode/core/provider"
import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { eventually } from "../lib/eventually"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(Layer.merge(PluginTestLayer, Config.testLayer()))

const remoteModel = (id: string, max_model_len: number | null, owned_by = "sglang") => ({
  id,
  object: "model",
  created: 1,
  owned_by,
  root: id,
  max_model_len,
})

describe("SGLangPlugin", () => {
  test("is registered as a built-in provider plugin", () => {
    expect(SGLangPlugin.id).toBe("opencode.provider.sglang")
    expect(ProviderPlugins.map((item) => item.id)).toContain("opencode.provider.sglang")
  })

  it.live("discovers the models SGLang serves with their context", () =>
    Effect.acquireUseRelease(
      Effect.sync(() =>
        Bun.serve({
          port: 0,
          fetch: () =>
            Response.json({
              object: "list",
              data: [
                remoteModel("Qwen/Qwen3-30B-A3B", 40_960),
                remoteModel("no-limit", null),
                remoteModel("foreign-model", 4096, "vllm"),
              ],
            }),
        }),
      ),
      (server) =>
        Effect.gen(function* () {
          const providers = yield* Provider.Service
          const modelState = yield* Model.Service
          const providerID = Provider.ID.make("sglang")
          const plugin = yield* Plugin.Service
          yield* make(server.url.origin, "1 hour")
            .effect(yield* PluginHost.make(plugin, "test"))
            .pipe(Effect.provide(Flag.testLayer([], { overrides: "model_discovery" })))
          const model = yield* eventually(
            modelState.get(providerID, Model.ID.make("Qwen/Qwen3-30B-A3B")),
            (item) => item !== undefined,
          )

          expect(yield* providers.get(providerID)).toEqual({
            id: providerID,
            name: "SGLang",
            activation: "enabled",
            package: "@opencode/ai/providers/openai-compatible",
            settings: { baseURL: `${server.url.origin}/v1`, provider: "sglang", apiKey: "" },
          })
          expect(model).toMatchObject({
            capabilities: { tools: false, input: ["text"], output: ["text"] },
            limit: { context: 40_960 },
          })
          expect(yield* modelState.get(providerID, Model.ID.make("no-limit"))).toMatchObject({
            limit: { context: 200_000 },
          })
          expect(yield* modelState.get(providerID, Model.ID.make("foreign-model"))).toBeUndefined()
        }),
      (server) => Effect.promise(() => server.stop(true)),
    ),
  )
})
