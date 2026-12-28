import { Effect, FileSystem, Stream } from "effect"
import { mkdtemp, realpath, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { layerEphemeral } from "../src/node/NodeVercelHost.ts"

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>()
  return { ...fs, stat: vi.fn(fs.stat) }
})

const withRoot = async (test: (root: string) => Promise<void>) => {
  const root = await mkdtemp(join(tmpdir(), "flows-vercel-"))
  try {
    await test(await realpath(root))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

describe("NodeVercelHost", () => {
  it("confines file operations to the invocation root", () =>
    withRoot(async (root) => {
      const program = Effect.gen(function*() {
        const fs = yield* FileSystem.FileSystem
        const sibling = `${root}-sibling/file`
        const write = yield* Effect.flip(fs.writeFile(sibling, new TextEncoder().encode("no")))
        const read = yield* Effect.flip(Stream.runCollect(fs.stream("../file")))
        return { write, read, exists: yield* fs.exists("../file") }
      })
      const { write, read, exists } = await Effect.runPromise(Effect.provide(program, layerEphemeral(root)))
      expect(write.reason).toMatchObject({
        _tag: "Unknown",
        method: "writeFile",
        pathOrDescriptor: `${root}-sibling/file`
      })
      expect(read.reason).toMatchObject({ _tag: "Unknown", method: "stream", pathOrDescriptor: "../file" })
      expect(exists).toBe(false)
    }))

  it("round-trips invocation files and recursively removes their directories", () =>
    withRoot(async (root) => {
      const bytes = new TextEncoder().encode("ok")
      const program = Effect.gen(function*() {
        const fs = yield* FileSystem.FileSystem
        yield* fs.makeDirectory(root, { recursive: true })
        yield* fs.makeDirectory("work")
        yield* fs.writeFile(join(root, "work/file"), bytes)
        yield* fs.access("work/file")
        const before = {
          data: Array.from(yield* fs.readFile("work/file")),
          text: yield* fs.readFileString("work/file"),
          entries: yield* fs.readDirectory("work"),
          directory: (yield* fs.stat("work")).type,
          file: yield* fs.stat("work/file"),
          path: yield* fs.realPath("work/./file"),
          exists: yield* fs.exists("work/file")
        }
        yield* fs.remove("work", { recursive: true, force: true })
        return { before, removed: !(yield* fs.exists("work/file")) }
      })
      await expect(Effect.runPromise(Effect.provide(program, layerEphemeral(root)))).resolves.toMatchObject({
        before: {
          data: [...bytes],
          text: "ok",
          entries: ["file"],
          directory: "Directory",
          file: { type: "File", size: FileSystem.Size(2) },
          path: join(root, "work/file"),
          exists: true
        },
        removed: true
      })
    }))

  it("streams the full file by default and chunks a bounded range from an offset", () =>
    withRoot(async (root) => {
      const program = Effect.gen(function*() {
        const fs = yield* FileSystem.FileSystem
        yield* fs.writeFile("data", new Uint8Array([0, 1, 2, 3, 4, 5]))
        const full = yield* Stream.runCollect(fs.stream("data"))
        const range = yield* Stream.runCollect(fs.stream("data", { offset: 1, bytesToRead: 4, chunkSize: 2 }))
        yield* fs.remove("data")
        return { full: Array.from(full, (chunk) => [...chunk]), range: Array.from(range, (chunk) => [...chunk]) }
      })
      await expect(Effect.runPromise(Effect.provide(program, layerEphemeral(root)))).resolves.toEqual({
        full: [[0, 1, 2, 3, 4, 5]],
        range: [[1, 2], [3, 4]]
      })
    }))

  it("preserves metadata for special files and describes non-Error rejections", () =>
    withRoot(async (root) => {
      const special = await stat(root)
      special.isDirectory = () => false
      vi.mocked(stat).mockResolvedValueOnce(special).mockRejectedValueOnce("volume offline")
      const program = Effect.gen(function*() {
        const fs = yield* FileSystem.FileSystem
        return { info: yield* fs.stat("socket"), error: yield* Effect.flip(fs.stat("lost")) }
      })
      const { info, error } = await Effect.runPromise(Effect.provide(program, layerEphemeral(root)))
      expect(info).toMatchObject({ type: "Unknown", size: FileSystem.Size(special.size) })
      expect(error.reason).toMatchObject({
        _tag: "Unknown",
        method: "stat",
        pathOrDescriptor: "lost",
        description: "volume offline"
      })
    }))

  it("maps missing files and existing directory failures to typed platform errors", () =>
    withRoot(async (root) => {
      const program = Effect.gen(function*() {
        const fs = yield* FileSystem.FileSystem
        return {
          missing: yield* Effect.flip(fs.readFile("missing")),
          duplicate: yield* Effect.flip(fs.makeDirectory("."))
        }
      })
      const { missing, duplicate } = await Effect.runPromise(Effect.provide(program, layerEphemeral(root)))
      expect(missing.reason).toMatchObject({ _tag: "NotFound", method: "readFile", pathOrDescriptor: "missing" })
      expect(duplicate.reason).toMatchObject({ _tag: "Unknown", method: "makeDirectory", pathOrDescriptor: "." })
    }))
})
