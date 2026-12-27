import { Effect } from "effect"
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
