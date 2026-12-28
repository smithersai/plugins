import { Effect, FileSystem, Stream } from "effect"
import { describe, expect, it } from "vitest"
import * as VercelFileSystem from "../src/VercelFileSystem.ts"

const blobDouble = () => {
  const values = new Map<string, Uint8Array>()
  return {
    binding: {
      get: async (key: string) => {
        const value = values.get(key)
        return value === undefined ? null : { arrayBuffer: async () => new Uint8Array(value).buffer }
      },
      put: async (key: string, value: Uint8Array) => {
        values.set(key, new Uint8Array(value))
      },
      del: async (key: string) => {
        values.delete(key)
      },
      list: async (options?: { readonly prefix?: string }) => ({
        blobs: [...values.keys()].filter((key) => key.startsWith(options?.prefix ?? "")).map((pathname) => ({
          pathname
        }))
      })
    } satisfies VercelFileSystem.BlobBinding,
    values
  }
}

describe("VercelFileSystem", () => {
  it("persists files and infers directories over Blob keys", async () => {
    const blob = blobDouble()
    const fs = VercelFileSystem.make({ blob: blob.binding })
    const program = Effect.gen(function*() {
      yield* fs.makeDirectory("/workspace", { recursive: true })
      yield* fs.writeFile("/workspace/a.txt", new TextEncoder().encode("hello"))
      return {
        data: yield* fs.readFileString("/workspace/a.txt"),
        entries: yield* fs.readDirectory("/workspace"),
        exists: yield* fs.exists("/workspace/a.txt")
      }
    })
    await expect(Effect.runPromise(program)).resolves.toEqual({ data: "hello", entries: ["a.txt"], exists: true })
  })

  it("supports KV bindings with the same key semantics", async () => {
    const values = new Map<string, Uint8Array>()
    const fs = VercelFileSystem.make({
      kv: {
        get: async (key) => values.get(key) ?? null,
        set: async (key, value) => {
          values.set(key, value)
        },
        del: async (key) => {
          values.delete(key)
        },
        scan: async (prefix = "") => [...values.keys()].filter((key) => key.startsWith(prefix))
      }
    })
    await Effect.runPromise(fs.writeFile("/a", new TextEncoder().encode("x")))
    await expect(Effect.runPromise(fs.readFileString("/a"))).resolves.toBe("x")
    await expect(Effect.runPromise(fs.readDirectory("/"))).resolves.toEqual(["a"])
    await Effect.runPromise(fs.remove("/a"))
    expect(values.size).toBe(0)
    await expect(Effect.runPromise(fs.readFile("/a"))).rejects.toMatchObject({
      reason: { _tag: "NotFound", method: "readFile", pathOrDescriptor: "/a" }
    })
  })

  it("normalizes paths and lists only distinct direct children in sorted order", async () => {
    const blob = blobDouble()
    for (const key of ["docs-old/file", "docs/z", "docs/sub/b", "docs/sub/a", "docs/"]) {
      blob.values.set(key, new Uint8Array())
    }
    const program = Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      const path = "../docs//tmp/.././a"
      yield* fs.writeFile(path, new TextEncoder().encode("é"))
      yield* fs.access("/docs/a")
      expect(yield* fs.realPath(path)).toBe("/docs/a")
      expect(yield* fs.readFileString("/docs/a", "utf8")).toBe("é")
      expect(yield* fs.stat(path)).toMatchObject({ type: "File", size: FileSystem.Size(2), mode: 0o100644 })
      expect(yield* fs.stat("docs/sub")).toMatchObject({ type: "Directory", size: FileSystem.Size(0), mode: 0o040755 })
      expect(yield* fs.readDirectory("/")).toEqual(["docs", "docs-old"])
      expect(yield* fs.readDirectory("./docs/")).toEqual(["a", "sub", "z"])
    })
    await Effect.runPromise(Effect.provide(program, VercelFileSystem.layer({ blob: blob.binding })))
  })

  it("decodes explicit encodings and streams byte ranges including the final partial chunk", async () => {
    const fs = VercelFileSystem.make({ blob: blobDouble().binding })
    const bytes = new Uint8Array([65, 0, 66, 0, 67, 0])
    await Effect.runPromise(fs.writeFile("/data", bytes))
    await expect(Effect.runPromise(fs.readFileString("/data", "utf-16le"))).resolves.toBe("ABC")
    await expect(Effect.runPromise(Stream.runCollect(fs.stream("/data")))).resolves.toEqual([bytes])
    const range = fs.stream("/data", { offset: 1, bytesToRead: 3, chunkSize: 2 })
    await expect(Effect.runPromise(Stream.runCollect(range))).resolves.toEqual([
      new Uint8Array([0, 66]),
      new Uint8Array([0])
    ])
    const empty = fs.stream("/data", { bytesToRead: 0 })
    await expect(Effect.runPromise(Stream.runCollect(empty))).resolves.toEqual([])
  })

  it("rejects missing files and avoids treating adjacent prefixes as descendants", async () => {
    const blob = blobDouble()
    const fs = VercelFileSystem.make({ blob: blob.binding })
    await Effect.runPromise(fs.writeFile("/ab/file", new Uint8Array([1])))
    await expect(Effect.runPromise(fs.exists("/a"))).resolves.toBe(false)
    await expect(Effect.runPromise(fs.access("/a"))).rejects.toMatchObject({
      reason: { _tag: "NotFound", module: "VercelFileSystem", method: "readFile", pathOrDescriptor: "/a" }
    })
    for (const method of ["stat", "remove"] as const) {
      const operation = method === "stat" ? Effect.asVoid(fs.stat("/a")) : fs.remove("/a", { recursive: true })
      await expect(Effect.runPromise(operation)).rejects.toMatchObject({
        reason: { method, pathOrDescriptor: "/a", description: "not found" }
      })
    }
    expect([...blob.values.keys()]).toEqual(["ab/file"])
  })

  it("maps storage conflicts and preserves unrecognized binding failures", async () => {
    const conflict = Object.assign(new Error("duplicate"), { code: "EEXIST" })
    const fs = VercelFileSystem.make({
      blob: {
        ...blobDouble().binding,
        put: async () => Promise.reject(conflict),
        list: async () => Promise.reject("offline")
      }
    })
    const failure = await Effect.runPromise(Effect.flip(fs.writeFile("/a", new Uint8Array())))
    expect(failure.reason).toMatchObject({ _tag: "AlreadyExists", method: "writeFile", pathOrDescriptor: "/a" })
    expect(failure.cause).toBe(conflict)
    await expect(Effect.runPromise(fs.makeDirectory("/docs"))).rejects.toMatchObject({
      reason: { _tag: "Unknown", method: "list", pathOrDescriptor: "docs", description: "offline" }
    })
  })

  it("removes the exact key and only removes descendants when recursive", async () => {
    const blob = blobDouble()
    const fs = VercelFileSystem.make({ blob: blob.binding })
    for (const path of ["/foo", "/foo/child", "/foo/sub/file", "/foobar"]) {
      await Effect.runPromise(fs.writeFile(path, new TextEncoder().encode(path)))
    }

    await Effect.runPromise(fs.remove("/foo"))
    expect([...blob.values.keys()]).toEqual(["foo/child", "foo/sub/file", "foobar"])
    await Effect.runPromise(fs.remove("/foo", { recursive: true }))
    expect([...blob.values.keys()]).toEqual(["foobar"])
    await expect(Effect.runPromise(fs.readFileString("/foobar"))).resolves.toBe("/foobar")
  })

  it("reports watch as a typed platform error", async () => {
    const fs = VercelFileSystem.make({ blob: blobDouble().binding })
    await expect(Effect.runPromise(Stream.runCollect(fs.watch("/")))).rejects.toMatchObject({
      reason: { _tag: "Unknown" }
    })
  })
})
