import { Effect, Option, Schema } from "effect"
import { createLocalProviderPlugin } from "./local.js"

const providerID = "llamacpp"

const RemoteModel = Schema.Struct({
  id: Schema.String,
  owned_by: Schema.String,
  meta: Schema.Struct({ n_ctx_train: Schema.Int }).pipe(Schema.optional),
})

const Response = Schema.Struct({ data: Schema.Array(RemoteModel) })

const Props = Schema.Struct({
  default_generation_settings: Schema.Struct({ n_ctx: Schema.Int }).pipe(Schema.optional),
  modalities: Schema.Struct({ vision: Schema.Boolean }).pipe(Schema.optional),
  chat_template_caps: Schema.Struct({ supports_tool_calls: Schema.Boolean }).pipe(Schema.optional),
})

export const make = createLocalProviderPlugin({
  id: "opencode.provider.llamacpp",
  providerID,
  name: "llama.cpp",
  origin: "http://127.0.0.1:8080",
  flag: "model_discovery",
  discover: (client) =>
    Effect.gen(function* () {
      const response = yield* client.getJson("/v1/models", Response)
      // The context the server runs with and what its chat template takes are server-wide.
      const props = Option.getOrUndefined(yield* client.getJson("/props", Props).pipe(Effect.option))
      return response.data
        .filter((model) => model.owned_by === providerID && model.id.length > 0)
        .toSorted((a, b) => a.id.localeCompare(b.id))
        .map((model) => ({ ...model, props }))
    }),
  model: (item) => ({
    id: item.id,
    tools: item.props?.chat_template_caps?.supports_tool_calls,
    vision: item.props?.modalities?.vision,
    context: item.props?.default_generation_settings?.n_ctx ?? item.meta?.n_ctx_train,
  }),
})

export const LlamaCppPlugin = make()
