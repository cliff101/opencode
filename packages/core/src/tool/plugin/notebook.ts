/**
 * Model-facing Jupyter notebook cell editor. A notebook is rewritten whole through FileWrite, so edit
 * approval, external_directory approval and the diff clients show work as they do for the edit tool.
 */
export * as NotebookTool from "./notebook.js"

import type { Context } from "@opencode/plugin/effect/plugin"
import { ToolFailure } from "@opencode/ai/effect"
import { Effect, Option, Schema, Struct } from "effect"
import { FileMutation } from "../../file-mutation.js"
import { FileWrite } from "../../file-write.js"
import { Flag } from "../../flag.js"
import { toolFailure } from "../runtime.js"
import { fileDiff } from "./file-diff.js"

export const name = "notebookedit"

export const Input = Schema.Struct({
  path: Schema.String.annotate({ description: "Path to the .ipynb notebook" }),
  cell: Schema.optionalKey(Schema.String).annotate({
    description:
      "The cell's id, or its 0-based index as read shows it. For insert, the new cell goes after this one, or first when it is omitted.",
  }),
  source: Schema.optionalKey(Schema.String).annotate({
    description: "The cell's new source. Required for replace and insert.",
  }),
  type: Schema.optionalKey(Schema.Literals(["code", "markdown", "raw"])).annotate({
    description: "The cell type. Required for insert; for replace, converts the cell to this type.",
  }),
  mode: Schema.optionalKey(Schema.Literals(["replace", "insert", "delete"])).annotate({
    description: "replace (the default) sets a cell's source, insert adds a cell, delete removes one",
  }),
})

export const Output = Schema.String
export type Output = typeof Output.Type

const Source = Schema.Union([Schema.String, Schema.Array(Schema.String)])
const isSource = Schema.is(Source)

const CellOutput = Schema.Struct({
  output_type: Schema.String,
  text: Schema.optionalKey(Source),
  data: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  ename: Schema.optionalKey(Schema.String),
  evalue: Schema.optionalKey(Schema.String),
})

const Cell = Schema.Struct({
  cell_type: Schema.String,
  source: Source,
  id: Schema.optionalKey(Schema.String),
  execution_count: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  outputs: Schema.optionalKey(Schema.Array(CellOutput)),
})
type Cell = typeof Cell.Type

const Notebook = Schema.Struct({ nbformat: Schema.Number, cells: Schema.Array(Cell) })
type Notebook = typeof Notebook.Type
const isNotebook = Schema.is(Notebook)
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

/** The notebook in `text`, with every field the editor does not touch still on it, or undefined if it isn't one. */
export const parse = (text: string) => {
  const value = Option.getOrUndefined(decodeJson(text))
  return isNotebook(value) ? value : undefined
}

/** The cells as read shows them: each one's index, id and type, its source, then its outputs as text. */
export const render = (path: string, notebook: Notebook) =>
  [
    `Read notebook ${path}, ${notebook.cells.length} ${notebook.cells.length === 1 ? "cell" : "cells"}`,
    ...notebook.cells.map((cell, index) =>
      [
        `<cell index="${index}"${cell.id === undefined ? "" : ` id="${cell.id}"`} type="${cell.cell_type}">`,
        joined(cell.source),
        ...(cell.outputs ?? []).map((output) => `<output>\n${describe(output)}\n</output>`),
        "</cell>",
      ].join("\n"),
    ),
  ].join("\n")

const description = [
  "Edit a Jupyter notebook (.ipynb) one cell at a time, keeping the notebook valid and its other cells and outputs as they are.",
  "Read the notebook first: read lists each cell with its index and id.",
  "mode replace (the default) sets a cell's source, and type converts it; new source for a code cell clears its outputs, which belonged to the old source.",
  "mode insert adds a cell of the given type after `cell`, or at the start when `cell` is omitted. mode delete removes `cell`.",
  "Use this instead of edit or write for notebooks.",
].join(" ")

export const Plugin = {
  id: "opencode.tool.notebook",
  effect: Effect.fn("NotebookTool.Plugin")(function* (ctx: Context) {
    const fileMutation = yield* FileMutation.Service
    const fileWrite = yield* FileWrite.Service
    const flags = yield* Flag.Service

    yield* ctx.tool
      .transform((editor) => {
        if (!flags.current().notebook.enabled) return
        editor.add({
          name,
          options: { codemode: false, permission: "edit" },
          description,
          input: Input,
          output: Output,
          execute: (input, context) =>
            Effect.gen(function* () {
              const target = yield* fileWrite.target(input.path, context)
              const original = yield* FileMutation.readEditableText(target.environment.files, target.absolute).pipe(
                Effect.catchTag("Environment.NotFound", () =>
                  Effect.fail(new ToolFailure({ message: `File not found: ${input.path}` })),
                ),
                Effect.catchTag("FileMutation.InvalidUtf8Error", (error) =>
                  Effect.fail(new ToolFailure({ message: `Unable to edit ${input.path}: ${error.message}` })),
                ),
              )
              const notebook = parse(original.text)
              if (!notebook) return yield* new ToolFailure({ message: `${input.path} is not a Jupyter notebook` })
              const change = apply(notebook, input)
              if (change.error !== undefined) return yield* new ToolFailure({ message: change.error })
              const updated = serialize({ ...notebook, cells: change.cells }, original.text)
              const preview = fileDiff(target.resource, original.text, updated)
              yield* fileWrite.authorize(target, context, preview)
              const written = yield* fileWrite.commit(target, updated)
              return {
                output: `${change.summary} in ${written.resource}`,
                metadata: {
                  files: [
                    written.formatted === undefined
                      ? preview
                      : fileDiff(written.resource, original.text, written.formatted),
                  ],
                },
              }
            }).pipe(fileMutation.withLock([input.path]), Effect.mapError(toolFailure(`Unable to edit ${input.path}`))),
        })
      })
      .pipe(Effect.orDie)
  }),
}

function apply(notebook: Notebook, input: typeof Input.Type) {
  const mode = input.mode ?? "replace"
  const index = input.cell === undefined ? -1 : locate(notebook.cells, input.cell)
  if (input.cell !== undefined && index === -1)
    return { error: `No cell ${input.cell} in the notebook, which has ${notebook.cells.length} cells` }
  if (mode === "insert") {
    if (input.source === undefined || input.type === undefined)
      return { error: "insert needs the new cell's source and type" }
    const cell = created(notebook, input.type, input.source)
    return {
      cells: notebook.cells.toSpliced(index + 1, 0, cell),
      summary: `Inserted ${input.type} cell ${cell.id ?? index + 1}`,
    }
  }
  if (index === -1) return { error: `${mode} needs the cell to ${mode}` }
  if (mode === "delete") return { cells: notebook.cells.toSpliced(index, 1), summary: `Deleted cell ${input.cell}` }
  if (input.source === undefined) return { error: "replace needs the cell's new source" }
  return {
    cells: notebook.cells.with(index, replaced(notebook.cells[index], input.source, input.type)),
    summary: `Replaced cell ${input.cell}`,
  }
}

function locate(cells: readonly Cell[], cell: string) {
  const byId = cells.findIndex((item) => item.id === cell)
  if (byId !== -1) return byId
  return /^\d+$/.test(cell) && Number(cell) < cells.length ? Number(cell) : -1
}

// Code-only fields keep their place, so the diff shows only the edit.
function replaced(cell: Cell, source: string, type: string | undefined) {
  const kind = type ?? cell.cell_type
  return {
    ...(kind === "code" ? cell : Struct.omit(cell, ["outputs", "execution_count"])),
    cell_type: kind,
    source: lines(source, cell.source),
    ...(kind === "code" ? { execution_count: null, outputs: [] } : {}),
  }
}

// nbformat 4.5 and later give every cell an id; older notebooks have none.
function created(notebook: Notebook, type: string, source: string) {
  const id = notebook.cells.some((cell) => cell.id !== undefined)
    ? crypto.randomUUID().replaceAll("-", "").slice(0, 8)
    : undefined
  return {
    cell_type: type,
    ...(type === "code" ? { execution_count: null } : {}),
    ...(id === undefined ? {} : { id }),
    metadata: {},
    ...(type === "code" ? { outputs: [] } : {}),
    source: lines(source, notebook.cells[0]?.source ?? []),
  }
}

// Jupyter stores source as lines that keep their newline; a notebook that stores it as one string keeps that.
function lines(source: string, like: Cell["source"]) {
  if (typeof like === "string") return source
  return source.split(/(?<=\n)/).filter((line) => line !== "")
}

function joined(source: Cell["source"]) {
  return typeof source === "string" ? source : source.join("")
}

function describe(output: typeof CellOutput.Type) {
  if (output.text !== undefined) return joined(output.text)
  if (output.ename !== undefined) return `${output.ename}: ${output.evalue ?? ""}`
  const plain = output.data?.["text/plain"]
  if (isSource(plain)) return joined(plain)
  return `[${Object.keys(output.data ?? {}).join(", ") || output.output_type} output]`
}

// Keep the file's indentation and line endings, so the diff shows only the edit.
function serialize(notebook: unknown, original: string) {
  const indent = /^\{\r?\n( +)"/.exec(original)?.[1].length ?? 1
  const text = `${JSON.stringify(notebook, null, indent)}\n`
  return original.includes("\r\n") ? text.replaceAll("\n", "\r\n") : text
}
