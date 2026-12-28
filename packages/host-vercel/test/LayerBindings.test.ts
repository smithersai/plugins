import { Shell } from "@smithers/host/Shell"
import { Effect, FileSystem } from "effect"
import { expect, it, vi } from "vitest"
import * as VercelHost from "../src/VercelHost.ts"
import * as VercelSandbox from "../src/VercelSandbox.ts"

it("routes the edge shell through the scoped Vercel sandbox while retaining KV storage", async () => {
  const kv = {
    get: async () => new TextEncoder().encode("pwd"),
    set: async () => {},
    del: async () => {},
    scan: async () => []
  }
  const close = vi.fn(async () => {})
  const exec = vi.fn(async () => ({ stdout: "/work", stderr: "", exitCode: 0 }))
  const open = vi.fn(async () => ({ exec, execStream: async function*() {}, close }))
  const provider = VercelSandbox.fromBinding({ open }, "workspace")
  const layer = VercelHost.layerWithSandbox({ storage: { kv } }, provider)
  const program = Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    const shell = yield* Shell
    const command = yield* fs.readFileString("/command")
    return yield* shell.exec(command)
  })
  await expect(Effect.runPromise(Effect.provide(program, layer))).resolves.toEqual({
    stdout: "/work",
    stderr: "",
    exitCode: 0
  })
  expect(open).toHaveBeenCalledWith("workspace")
  expect(exec).toHaveBeenCalledWith("pwd", undefined)
  expect(close).toHaveBeenCalledTimes(1)
})
