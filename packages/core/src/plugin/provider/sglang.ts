import { Effect, Schema } from "effect"
import { createLocalProviderPlugin } from "./local.js"

const providerID = "sglang"

const RemoteModel = Schema.Struct({
  id: Schema.String,
  owned_by: Schema.String,
  max_model_len: Schema.NullOr(Schema.Int).pipe(Schema.optional),
})

const Response = Schema.Struct({ data: Schema.Array(RemoteModel) })

export const make = createLocalProviderPlugin({
  id: "opencode.provider.sglang",
  providerID,
  name: "SGLang",
  origin: "http://127.0.0.1:30000",
  flag: "model_discovery",
  discover: (client) =>
    Effect.gen(function* () {
      const response = yield* client.getJson("/v1/models", Response)
      return response.data
        .filter((model) => model.owned_by === providerID && model.id.length > 0)
        .toSorted((a, b) => a.id.localeCompare(b.id))
    }),
  // Tool calling depends on SGLang server flags and parsers that model discovery does not report.
  model: (item) => ({
    id: item.id,
    context: item.max_model_len,
  }),
})

export const SGLangPlugin = make()
