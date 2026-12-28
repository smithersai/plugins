import * as Jj from "@smithers/host/Jj"
import * as Pty from "@smithers/host/Pty"
import * as Shell from "@smithers/host/Shell"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import * as CloudflareHost from "../src/CloudflareHost.ts"

const store = { get: async () => undefined, put: async () => {}, delete: async () => {}, list: async () => [] }
describe("CloudflareHost", () => {
  it("routes shell execution through the sandbox and closes the session", async () => {
    const sessions: Array<string> = []
    const provider = CloudflareHost.CloudflareSandbox.fromBinding((session) => {
      sessions.push(session)
      return {
        exec: async (command) => ({ stdout: command, stderr: "", exitCode: 0 }),
        execStream: async () => new ReadableStream<Uint8Array>(),
        destroy: async () => {
          sessions.push("closed")
        }
      }
    })
    const program = Effect.gen(function*() {
      const shell = yield* Shell.Shell
      return yield* shell.exec("pwd")
    })
    const layer = CloudflareHost.layerWithSandbox(store, provider)
    const result = await Effect.runPromise(program.pipe(Effect.provide(layer)))
    expect(result).toEqual({ stdout: "pwd", stderr: "", exitCode: 0 })
    expect(sessions).toEqual(["flows", "closed"])
  })

  it("provides typed unavailable local process services", async () => {
    const layer = CloudflareHost.layer(store)
    const errors = await Effect.runPromise(
      Effect.gen(function*() {
        const shell = yield* Shell.Shell
        const pty = yield* Pty.Pty
        const jj = yield* Jj.Jj
        return {
          shell: yield* Effect.flip(shell.exec("echo no")),
          pty: yield* Effect.scoped(Effect.flip(pty.spawn("sh", { cols: 1, rows: 1 }))),
          jj: yield* Effect.flip(jj.status())
        }
      }).pipe(Effect.provide(layer))
    )

    expect(errors.shell.code).toBe("shell_unavailable")
    expect(errors.pty.code).toBe("unsupported")
    expect(errors.jj.code).toBe("not_installed")
  })
})
