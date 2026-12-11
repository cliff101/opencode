import { Effect, Schema } from "effect"
import { createLocalProviderPlugin } from "./local.js"

const RemoteModel = Schema.Struct({
  type: Schema.String,
  key: Schema.String,
  display_name: Schema.String,
  architecture: Schema.NullOr(Schema.String).pipe(Schema.optional),
  loaded_instances: Schema.Array(
    Schema.Struct({
      // The identifier requests name the instance by; the model's key when it was loaded under no other.
      id: Schema.String.pipe(Schema.optional),
      config: Schema.Struct({ context_length: Schema.Int }),
    }),
  ),
  // Null for decision models whose context is unknown.
  max_context_length: Schema.NullOr(Schema.Int),
  capabilities: Schema.Struct({
    vision: Schema.Boolean,
    trained_for_tool_use: Schema.Boolean,
    reasoning: Schema.NullOr(Schema.Struct({ allowed_options: Schema.Array(Schema.String) })).pipe(Schema.optional),
  }).pipe(Schema.optional),
  has_vision_adapter: Schema.Boolean.pipe(Schema.optional),
})

const Response = Schema.Struct({ models: Schema.Array(RemoteModel) })

export const make = createLocalProviderPlugin({
  id: "opencode.provider.lmstudio",
  providerID: "lmstudio",
  name: "LM Studio",
  origin: "http://127.0.0.1:1234",
  stripPathSuffix: /\/(?:api\/)?v1$/,
  discover: (client, { extended }) =>
    Effect.gen(function* () {
      const response = yield* client.getJson("/api/v1/models", Response)
      const models = response.models.filter(
        (model) => (model.type === "llm" || model.type === "decision") && model.key.length > 0,
      )
      // The listing is every downloaded model, and a request names a loaded instance. With model_discovery only the
      // loaded instances are offered, each by its own identifier, as a server that loads nothing on demand needs.
      const offered = extended
        ? models.flatMap((model) =>
            model.loaded_instances.map((instance) => {
              const key = instance.id || model.key
              return {
                ...model,
                key,
                display_name: key === model.key ? model.display_name : key,
                loaded_instances: [instance],
              }
            }),
          )
        : models
      return offered.toSorted((a, b) => a.key.localeCompare(b.key))
    }),
  model: (item) => ({
    id: item.key,
    name: item.display_name || item.key,
    family: item.architecture,
    type: item.type === "decision" ? "decision" : "chat",
    tools: item.capabilities?.trained_for_tool_use,
    vision: item.capabilities?.vision ?? item.has_vision_adapter,
    reasoning: item.capabilities?.reasoning?.allowed_options,
    context:
      item.loaded_instances.length === 0
        ? item.max_context_length
        : Math.min(...item.loaded_instances.map((instance) => instance.config.context_length)),
  }),
})

export const LMStudioPlugin = make()
