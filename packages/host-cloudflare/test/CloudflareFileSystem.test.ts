import { Effect, FileSystem, type PlatformError, Stream } from "effect"
import { describe, expect, it } from "vitest"
import * as CloudflareFileSystem from "../src/CloudflareFileSystem.ts"

describe("CloudflareFileSystem", () => {
  const fixture = () => {
    const values = new Map<string, Uint8Array>()
    const fs = CloudflareFileSystem.make({
      get: async (key) => values.get(key),
      put: async (key, value) => {
        values.set(key, value)
      },
      delete: async (key) => {
        values.delete(key)
      },
      list: async (prefix) => [...values.keys()].filter((key) => key.startsWith(prefix))
    })
    return { fs, values }
  }

  it("persists injected objects", async () => {
    const { fs } = fixture()
    await Effect.runPromise(fs.writeFile("a", new Uint8Array([1])))
    expect(await Effect.runPromise(fs.readFile("a"))).toEqual(new Uint8Array([1]))
  })

  it("reports byte size, streams binary data and removes only the exact key by default", async () => {
    const { fs } = fixture()
    const bytes = new Uint8Array([0, 128, 255])
    await Effect.runPromise(fs.writeFile("a", bytes))
    await Effect.runPromise(fs.writeFile("a/child", new Uint8Array()))

    await Effect.runPromise(fs.access("a"))
    expect(await Effect.runPromise(fs.exists("a"))).toBe(true)
    expect(await Effect.runPromise(fs.realPath("a"))).toBe("a")
    expect(await Effect.runPromise(fs.stat("a"))).toMatchObject({ type: "File", size: FileSystem.Size(3) })
    expect(await Effect.runPromise(Stream.runCollect(fs.stream("a")))).toEqual([bytes])

    await Effect.runPromise(fs.remove("a"))
    expect(await Effect.runPromise(fs.exists("a"))).toBe(false)
    expect(await Effect.runPromise(fs.readFile("a/child"))).toEqual(new Uint8Array())
  })

  it("distinguishes missing objects from unsupported watches", async () => {
    const { fs } = fixture()
    const failures: Record<string, Effect.Effect<PlatformError.PlatformError, unknown>> = {
      readFile: Effect.flip(fs.readFile("missing")),
      access: Effect.flip(fs.access("missing")),
      stat: Effect.flip(fs.stat("missing")),
      stream: Effect.flip(Stream.runCollect(fs.stream("missing"))),
      watch: Effect.flip(Stream.runCollect(fs.watch("missing")))
    }
    for (const [method, failure] of Object.entries(failures)) {
      const error = await Effect.runPromise(failure)
      expect(error.reason).toMatchObject({
        _tag: method === "watch" ? "Unknown" : "NotFound",
        module: "FileSystem",
        method,
        pathOrDescriptor: "missing"
      })
    }
  })

  it("preserves storage failures and identifies the failed child during recursive deletion", async () => {
    const cause = new Error("storage offline")
    const fs = CloudflareFileSystem.make({
      get: async () => Promise.reject(cause),
      put: async () => Promise.reject(cause),
      list: async () => ["a/child"],
      delete: async () => Promise.reject("busy")
    })
    const read = await Effect.runPromise(Effect.flip(fs.readFile("a")))
    expect(read.reason).toMatchObject({ _tag: "Unknown", method: "readFile", description: cause.message })
    expect(read.cause).toBe(cause)
    const remove = await Effect.runPromise(Effect.flip(fs.remove("a", { recursive: true })))
    expect(remove.reason).toMatchObject({
      _tag: "Unknown",
      method: "remove",
      pathOrDescriptor: "a/child",
      description: "busy"
    })
  })

  it("hides directory markers and preserves adjacent prefixes on recursive removal", async () => {
    const { fs, values } = fixture()
    await Effect.runPromise(fs.makeDirectory("a"))
    await Effect.runPromise(fs.makeDirectory("a/child"))
    await Effect.runPromise(fs.writeFile("a/child/file", new Uint8Array([1])))
    await Effect.runPromise(fs.writeFile("ab/file", new Uint8Array([2])))

    for (const path of ["a", "a/"]) {
      await expect(Effect.runPromise(fs.readDirectory(path))).resolves.toEqual(["child"])
    }
    await Effect.runPromise(fs.remove("a", { recursive: true }))
    expect([...values.keys()]).toEqual(["ab/file"])
  })
})
