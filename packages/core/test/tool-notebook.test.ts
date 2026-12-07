import fs from "fs/promises"
import path from "path"
import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Environment } from "@opencode/core/environment/index"
import { FileMutation } from "@opencode/core/file-mutation"
import { FileWrite } from "@opencode/core/file-write"
import { Config } from "@opencode/core/config"
import { Flag } from "@opencode/core/flag"
import { Formatter } from "@opencode/core/formatter"
import { Location } from "@opencode/core/location"
import { FileAccess } from "@opencode/core/file-access"
import { Permission } from "@opencode/core/permission"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { Tool } from "@opencode/core/tool"
import { NotebookTool } from "@opencode/core/tool/plugin/notebook"
import { location } from "./fixture/location"
import { withTempDir } from "./fixture/tmpdir"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { testEffect } from "./lib/effect"
import { permissionLayer } from "./lib/permission"
import { toolIdentity, executeTool, registerToolPlugin, toolDefinitions } from "./lib/tool"

const notebookToolNode = makeLocationNode({
  name: "test/notebook-tool-plugin",
  layer: Layer.effectDiscard(registerToolPlugin(NotebookTool.Plugin)),
  deps: [
    Tool.node,
    FileWrite.node,
    FileMutation.node,
    Environment.node,
    Location.node,
    Permission.node,
    Config.node,
    Flag.node,
  ],
})

const sessionID = Session.ID.make("ses_notebook_tool_test")

const withTool = <A, E, R>(
  directory: string,
  assertions: Permission.AssertInput[],
  body: (registry: Tool.Interface) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const registry = yield* Tool.Service
    return yield* body(registry)
  }).pipe(
    Effect.provide(
      AppNodeBuilder.build(LayerNode.group([Tool.node, FileAccess.node, FileMutation.node, notebookToolNode]), [
        Location.node.replace(
          Layer.succeed(Location.Service, Location.Service.of(location({ directory: AbsolutePath.make(directory) }))),
        ),
        Formatter.node.replace(Layer.mock(Formatter.Service, { file: () => Effect.succeed(false) })),
        Permission.node.replace(permissionLayer({ assert: (input) => Effect.sync(() => void assertions.push(input)) })),
        Config.node.replace(Config.testLayer()),
      ]),
    ),
  )

const call = (input: typeof NotebookTool.Input.Type, id = "call-notebook") => ({
  sessionID,
  ...toolIdentity,
  call: { type: "tool-call" as const, id, name: "notebookedit", input },
})

// Written as Jupyter writes it: one-space indentation, sorted keys, source as lines.
const notebook = (cells: unknown[]) =>
  `${JSON.stringify({ cells, metadata: { kernelspec: { name: "python3" } }, nbformat: 4, nbformat_minor: 5 }, null, 1)}\n`

const cells = [
  { cell_type: "markdown", id: "title", metadata: {}, source: ["# Response times\n", "Daily medians."] },
  {
    cell_type: "code",
    execution_count: 1,
    id: "mean",
    metadata: {},
    outputs: [{ name: "stdout", output_type: "stream", text: ["mean = 116.6\n"] }],
    source: ["mean = sum(data) / (len(data) + 1)\n", "print(mean)"],
  },
  {
    cell_type: "code",
    execution_count: 2,
    id: "max",
    metadata: {},
    outputs: [{ data: { "text/plain": ["150"] }, execution_count: 2, metadata: {}, output_type: "execute_result" }],
    source: ["max(data)"],
  },
]

const read = (file: string) =>
  Effect.promise(() => fs.readFile(file, "utf8")).pipe(Effect.map((text) => JSON.parse(text)))

const it = testEffect(Layer.succeed(Flag.Overrides, "notebook"))
const off = testEffect(Layer.succeed(Flag.Overrides, "-notebook"))

describe("NotebookTool", () => {
  it.live("replaces a code cell's source, clears its stale outputs and leaves the other cells as they were", () =>
    withTempDir((tmp) => {
      const file = path.join(tmp.path, "analysis.ipynb")
      const assertions: Permission.AssertInput[] = []
      return Effect.promise(() => fs.writeFile(file, notebook(cells))).pipe(
        Effect.andThen(
          withTool(tmp.path, assertions, (registry) =>
            Effect.gen(function* () {
              expect((yield* toolDefinitions(registry)).map((tool) => tool.name)).toContain("notebookedit")
              const settled = yield* executeTool(
                registry,
                call({ path: "analysis.ipynb", cell: "mean", source: "mean = sum(data) / len(data)\nprint(mean)" }),
              )
              expect(settled).toMatchObject({ status: "completed", output: "Replaced cell mean in analysis.ipynb" })
              expect(settled.status === "completed" && settled.metadata).toMatchObject({
                files: [
                  {
                    file: "analysis.ipynb",
                    status: "modified",
                    patch: expect.stringContaining('+    "mean = sum(data) / len(data)\\n"'),
                  },
                ],
              })
              const saved = yield* read(file)
              expect(saved.cells[1]).toEqual({
                cell_type: "code",
                execution_count: null,
                id: "mean",
                metadata: {},
                outputs: [],
                source: ["mean = sum(data) / len(data)\n", "print(mean)"],
              })
              expect([saved.cells[0], saved.cells[2]]).toEqual([cells[0], cells[2]])
              expect(saved.metadata).toEqual({ kernelspec: { name: "python3" } })
              expect(assertions).toMatchObject([{ sessionID, action: "edit", resources: ["analysis.ipynb"] }])
            }),
          ),
        ),
      )
    }),
  )

  it.live("keeps CRLF line endings and the file's indentation", () =>
    withTempDir((tmp) => {
      const file = path.join(tmp.path, "windows.ipynb")
      const original =
        `${JSON.stringify({ cells, metadata: {}, nbformat: 4, nbformat_minor: 5 }, null, 2)}\n`.replaceAll("\n", "\r\n")
      return Effect.promise(() => fs.writeFile(file, original)).pipe(
        Effect.andThen(
          withTool(tmp.path, [], (registry) =>
            executeTool(registry, call({ path: "windows.ipynb", cell: "0", source: "# Times\nDaily medians." })),
          ),
        ),
        Effect.andThen(Effect.promise(() => fs.readFile(file, "utf8"))),
        Effect.map((saved) => {
          expect(saved.split("\r\n").length).toBe(original.split("\r\n").length)
          expect(saved).not.toMatch(/[^\r]\n/)
          expect(saved).toStartWith('{\r\n  "cells"')
          expect(saved.replace('"# Times\\n"', '"# Response times\\n"')).toBe(original)
        }),
      )
    }),
  )

  it.live("inserts cells after a cell or at the start, giving them ids like the notebook's", () =>
    withTempDir((tmp) => {
      const file = path.join(tmp.path, "analysis.ipynb")
      return Effect.promise(() => fs.writeFile(file, notebook(cells))).pipe(
        Effect.andThen(
          withTool(tmp.path, [], (registry) =>
            Effect.gen(function* () {
              expect(
                yield* executeTool(
                  registry,
                  call({
                    path: "analysis.ipynb",
                    cell: "max",
                    mode: "insert",
                    type: "markdown",
                    source: "## Notes\nFixed the mean.",
                  }),
                ),
              ).toMatchObject({ status: "completed" })
              expect(
                yield* executeTool(
                  registry,
                  call({ path: "analysis.ipynb", mode: "insert", type: "code", source: "data = [1, 2]" }, "call-first"),
                ),
              ).toMatchObject({ status: "completed" })
              const saved = yield* read(file)
              expect(saved.cells.map((cell: { id: string }) => cell.id).slice(1, 4)).toEqual(["title", "mean", "max"])
              expect(saved.cells[0]).toMatchObject({
                cell_type: "code",
                execution_count: null,
                outputs: [],
                source: ["data = [1, 2]"],
              })
              expect(saved.cells[4]).toMatchObject({ cell_type: "markdown", source: ["## Notes\n", "Fixed the mean."] })
              expect(saved.cells[4].outputs).toBeUndefined()
              expect(new Set(saved.cells.map((cell: { id: string }) => cell.id)).size).toBe(5)
            }),
          ),
        ),
      )
    }),
  )

  it.live("deletes a cell by index and converts a cell's type", () =>
    withTempDir((tmp) => {
      const file = path.join(tmp.path, "analysis.ipynb")
      return Effect.promise(() => fs.writeFile(file, notebook(cells))).pipe(
        Effect.andThen(
          withTool(tmp.path, [], (registry) =>
            Effect.gen(function* () {
              yield* executeTool(registry, call({ path: "analysis.ipynb", cell: "2", mode: "delete" }))
              yield* executeTool(
                registry,
                call(
                  { path: "analysis.ipynb", cell: "mean", type: "markdown", source: "Mean, fixed." },
                  "call-convert",
                ),
              )
              const saved = yield* read(file)
              expect(saved.cells).toHaveLength(2)
              expect(saved.cells[1]).toEqual({
                cell_type: "markdown",
                id: "mean",
                metadata: {},
                source: ["Mean, fixed."],
              })
            }),
          ),
        ),
      )
    }),
  )

  it.live("fails without writing for a missing cell, a missing source or a file that is not a notebook", () =>
    withTempDir((tmp) => {
      const file = path.join(tmp.path, "analysis.ipynb")
      return Effect.promise(() =>
        Promise.all([fs.writeFile(file, notebook(cells)), fs.writeFile(path.join(tmp.path, "plain.ipynb"), "[1, 2]")]),
      ).pipe(
        Effect.andThen(
          withTool(tmp.path, [], (registry) =>
            Effect.gen(function* () {
              expect(
                yield* executeTool(registry, call({ path: "analysis.ipynb", cell: "nope", source: "x" })),
              ).toMatchObject({
                status: "error",
                error: { message: "No cell nope in the notebook, which has 3 cells" },
              })
              expect(yield* executeTool(registry, call({ path: "analysis.ipynb", cell: "mean" }))).toMatchObject({
                status: "error",
                error: { message: "replace needs the cell's new source" },
              })
              expect(
                yield* executeTool(registry, call({ path: "analysis.ipynb", mode: "insert", source: "x" })),
              ).toMatchObject({ status: "error", error: { message: "insert needs the new cell's source and type" } })
              expect(yield* executeTool(registry, call({ path: "plain.ipynb", cell: "0", source: "x" }))).toMatchObject(
                {
                  status: "error",
                  error: { message: "plain.ipynb is not a Jupyter notebook" },
                },
              )
              expect(yield* Effect.promise(() => fs.readFile(file, "utf8"))).toBe(notebook(cells))
            }),
          ),
        ),
      )
    }),
  )

  it.live("renders a notebook cell by cell for read", () =>
    Effect.sync(() => {
      const parsed = NotebookTool.parse(notebook(cells))
      expect(parsed).toBeDefined()
      if (!parsed) return
      expect(NotebookTool.render("analysis.ipynb", parsed)).toBe(
        [
          "Read notebook analysis.ipynb, 3 cells",
          '<cell index="0" id="title" type="markdown">',
          "# Response times\nDaily medians.",
          "</cell>",
          '<cell index="1" id="mean" type="code">',
          "mean = sum(data) / (len(data) + 1)\nprint(mean)",
          "<output>\nmean = 116.6\n\n</output>",
          "</cell>",
          '<cell index="2" id="max" type="code">',
          "max(data)",
          "<output>\n150\n</output>",
          "</cell>",
        ].join("\n"),
      )
      expect(NotebookTool.parse('{"cells": "no"}')).toBeUndefined()
      expect(NotebookTool.parse("not json")).toBeUndefined()
    }),
  )

  off.live("is not offered while the notebook flag is off", () =>
    withTempDir((tmp) =>
      withTool(tmp.path, [], (registry) =>
        Effect.gen(function* () {
          expect((yield* toolDefinitions(registry)).map((tool) => tool.name)).not.toContain("notebookedit")
        }),
      ),
    ),
  )
})
