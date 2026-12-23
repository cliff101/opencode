import { describe, expect } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { Duration, Effect, Layer, Stream } from "effect"
import { App } from "@opencode/core/app"
import { ConfigPluginSource } from "@opencode/core/config/plugin/source"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Flag } from "@opencode/core/flag"
import { Instance } from "@opencode/core/instance"
import { InstructionDiscovery } from "@opencode/core/instruction-discovery"
import { Location } from "@opencode/core/location"
import { KV } from "@opencode/core/kv"
import { LocationServiceMap } from "@opencode/core/location-services"
import { Plugin } from "@opencode/core/plugin"
import { HomeMemoryPlugin } from "@opencode/core/plugin/home-memory"
import { PluginHost } from "@opencode/core/plugin/host"
import { SdkPlugins } from "@opencode/core/plugin/sdk"
import { Reference } from "@opencode/core/reference"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionInboxTable, SessionMessageTable } from "@opencode/core/session/sql"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { Npm } from "@opencode/util/npm"
import { Bus } from "../../src/bus"
import { Database } from "../../src/database/database"
import { tempGlobalLayer } from "../fixture/global"
import { offlineModels } from "../fixture/models"
import { tmpdirScoped } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"
import { eventually } from "../lib/eventually"
import { makeLocationServiceMap } from "../fixture/location-service-map"

const unexpected = (pkg: string) =>
  Effect.fail(new Npm.InstallFailedError({ add: [pkg], dir: "", cause: new Error(`Unexpected Npm call: ${pkg}`) }))

const instances = makeGlobalNode({
  service: LocationServiceMap.Service,
  layer: Layer.effect(
    LocationServiceMap.Service,
    Effect.gen(function* () {
      const global = yield* Global.Service
      const map = yield* makeLocationServiceMap(
        (ref: Location.Ref) => Instance.layer(ref, { discovery: false, replacements: bindings }),
        { idleTimeToLive: Duration.infinity },
      )
      const bindings: LayerNode.Replacements = [
        App.node.replace(App.configured({ channel: "dev" })),
        Global.node.replace(Layer.succeed(Global.Service, global)),
        offlineModels,
        ConfigPluginSource.node.replace(
          Layer.succeed(
            ConfigPluginSource.Service,
            ConfigPluginSource.Service.of({ operations: () => Effect.succeed([]), changes: () => Stream.never }),
          ),
        ),
        Npm.node.replace(
          Layer.succeed(
            Npm.Service,
            Npm.Service.of({
              add: unexpected,
              resolve: (name) => Effect.succeed({ directory: "", name }),
              check: () => Effect.succeed(false),
              update: unexpected,
              follows: () => Effect.succeed(false),
              reject: () => Effect.succeed(false),
              which: () => Effect.undefined,
            }),
          ),
        ),
        LocationServiceMap.node.replace(Layer.succeed(LocationServiceMap.Service, map)),
        Instance.node.replace(
          Layer.succeed(Instance.Service, { provide: (session) => Effect.provide(map.get(session.location)) }),
        ),
      ]
      return map
    }),
  ),
  deps: [Global.node],
})

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Global.node,
      Database.node,
      Bus.node,
      KV.node,
      SdkPlugins.node,
      LocationServiceMap.node,
      Session.node,
    ]),
    [
      Global.node.replace(tempGlobalLayer),
      offlineModels,
      SessionExecution.node.replace(SessionExecution.noopLayer),
      LocationServiceMap.node.replace(instances),
    ],
  ),
)

const references = (directory: string) =>
  Effect.gen(function* () {
    const locations = yield* LocationServiceMap.Service
    return yield* Effect.gen(function* () {
      const plugins = yield* Plugin.Service
      yield* plugins.awaitActivation
      const service = yield* Reference.Service
      const location = yield* Location.Service
      return { list: yield* service.list(), project: location.project.id }
    }).pipe(
      Effect.scoped,
      Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory) }))),
    )
  })

const instructions = (directory: string) =>
  Effect.gen(function* () {
    const locations = yield* LocationServiceMap.Service
    return yield* Effect.gen(function* () {
      const plugins = yield* Plugin.Service
      yield* plugins.awaitActivation
      const discovery = yield* InstructionDiscovery.Service
      const files = yield* discovery.list()
      return Array.isArray(files) ? files : []
    }).pipe(
      Effect.scoped,
      Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(directory) }))),
    )
  })

describe("HomeMemoryPlugin", () => {
  it.live("gives sessions across projects the same personal workspace", () =>
    Effect.gen(function* () {
      const project = yield* tmpdirScoped()
      const homeResult = yield* references(Global.Path.home)
      const projectResult = yield* references(project.path)
      const homeMemory = homeResult.list.find((reference) => reference.name === "files")
      const projectMemory = projectResult.list.find((reference) => reference.name === "files")
      const directory = homeMemory?.path ?? ""

      expect(directory.endsWith(path.join("data", "files"))).toBe(true)
      expect(projectMemory?.path).toBe(homeMemory?.path)
      expect(homeMemory?.description).toContain(path.join(directory, "memory", "projects"))
      expect(homeMemory?.description).toContain(path.join(directory, "scripts"))
      expect(homeMemory?.description).toContain(path.join("config", "skills", "<name>", "SKILL.md"))

      const folders = yield* Effect.promise(() => fs.readdir(directory))
      expect(folders.toSorted()).toEqual(["docs", "memory", "scripts"])
      const memoryFolders = yield* Effect.promise(() => fs.readdir(path.join(directory, "memory")))
      expect(memoryFolders).toContain("projects")
    }).pipe(Effect.provideService(Flag.Overrides, undefined)),
  )

  it.live("loads memory/MEMORY.md into every session's instructions and follows its changes", () =>
    Effect.gen(function* () {
      const first = yield* tmpdirScoped()
      const directory = (yield* references(first.path)).list.find((reference) => reference.name === "files")?.path ?? ""
      const index = path.join(directory, "memory", "MEMORY.md")
      expect(
        (yield* references(first.path)).list.find((reference) => reference.name === "files")?.description,
      ).toContain(index)
      yield* Effect.promise(() => fs.writeFile(index, "- [Tests](tests.md) — run the suite with -x\n"))

      const project = yield* tmpdirScoped()
      expect((yield* instructions(project.path)).find((file) => file.path === index)?.content).toBe(
        "- [Tests](tests.md) — run the suite with -x\n",
      )

      yield* Effect.promise(() => fs.writeFile(index, "- [Replies](replies.md) — answer in Chinese\n"))
      // The watcher delivers the change in real time.
      const updated = yield* eventually(
        instructions(project.path).pipe(Effect.map((files) => files.find((file) => file.path === index)?.content)),
        (content) => content?.includes("answer in Chinese") === true,
      )
      expect(updated).toBe("- [Replies](replies.md) — answer in Chinese\n")
    }).pipe(Effect.provideService(Flag.Overrides, undefined)),
  )

  it.live("keeps loading new projects while the daily maintenance waits for the home folder to load", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const sessions = yield* Session.Service
      const first = yield* tmpdirScoped()
      const talked = yield* sessions.create({ location: { directory: AbsolutePath.make(first.path) }, title: "Talked" })
      yield* db
        .insert(SessionMessageTable)
        .values({
          id: SessionMessage.ID.create(),
          session_id: talked.id,
          type: "user",
          seq: 1_000,
          time_created: 1,
          data: { text: "Remember this", time: { created: 1 } },
        })
        .run()
      yield* PluginHost.storage(yield* KV.Service, HomeMemoryPlugin.Plugin.id).set("state/global", { last: 0 })

      // Loading the first project starts the maintenance, whose prompt waits until the home folder has loaded too.
      yield* references(first.path)
      const maintenance = yield* eventually(
        sessions.list().pipe(Effect.map((page) => page.data.find((session) => session.title === "Memory maintenance"))),
        (session) => session !== undefined,
      )

      // One running server keeps loading every project added after that, not only the first.
      const second = yield* tmpdirScoped()
      expect((yield* references(second.path)).list.map((reference) => reference.name)).toContain("files")
      const third = yield* tmpdirScoped()
      expect((yield* references(third.path)).list.map((reference) => reference.name)).toContain("files")
      const queued = yield* eventually(db.select().from(SessionInboxTable).all(), (rows) => rows.length > 0)
      expect(queued.map((row) => row.session_id)).toEqual([maintenance!.id])
    }).pipe(Effect.provideService(Flag.Overrides, undefined)),
  )

  it.live("stays off when the flag is off", () =>
    Effect.gen(function* () {
      const project = yield* tmpdirScoped()
      const homeResult = yield* references(Global.Path.home)
      const projectResult = yield* references(project.path)
      expect(homeResult.list.map((reference) => reference.name)).not.toContain("files")
      expect(projectResult.list.map((reference) => reference.name)).not.toContain("files")
    }).pipe(Effect.provideService(Flag.Overrides, "-home_memory")),
  )
})
