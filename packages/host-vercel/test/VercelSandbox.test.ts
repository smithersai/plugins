import type { Sandbox } from "@vercel/sandbox"
import { Effect, Exit, Scope, Stream } from "effect"
import { describe, expect, it, vi } from "vitest"
import * as VercelSandbox from "../src/VercelSandbox.ts"

describe("VercelSandbox", () => {
  it.each(["older", "newer"])("keeps the other session live when the %s scope closes first", async (first) => {
    const session = () => ({
      exec: vi.fn<VercelSandbox.Session["exec"]>(),
      execStream: vi.fn<VercelSandbox.Session["execStream"]>(),
      close: vi.fn(async () => {})
    })
    const older = session()
    const newer = session()
    const provider = VercelSandbox.fromBinding({
      open: async (name) => name === "older" ? older : newer
    })
    const unavailable = { code: "spawn_error", message: "Vercel Sandbox is not open" }
    const [released, remaining] = first === "older" ? [older, newer] : [newer, older]
    remaining.exec.mockResolvedValue({ stdout: "live", stderr: "", exitCode: 0 })
    const program = Effect.gen(function*() {
      const a = yield* Scope.make()
      const b = yield* Scope.make()
      yield* Effect.provideService(provider.open("older"), Scope.Scope, a)
      yield* Effect.provideService(provider.open("newer"), Scope.Scope, b)
      const [early, late] = first === "older" ? [a, b] : [b, a]
      yield* Scope.close(early, Exit.void)
      expect(released.close).toHaveBeenCalledTimes(1)
      expect(remaining.close).not.toHaveBeenCalled()
      expect((yield* provider.exec("echo")).stdout).toBe("live")
      const command = provider.exec("late")
      const stream = provider.execStream("late")
      yield* Scope.close(late, Exit.void)
      expect(yield* Effect.flip(command)).toMatchObject(unavailable)
      expect(yield* Effect.flip(Stream.runDrain(stream))).toMatchObject(unavailable)
    })
    await Effect.runPromise(program)
    expect(released.exec).not.toHaveBeenCalled()
    expect(remaining.exec).toHaveBeenCalledTimes(1)
    for (const client of [older, newer]) {
      expect(client.execStream).not.toHaveBeenCalled()
      expect(client.close).toHaveBeenCalledTimes(1)
    }
  })

  it("adapts a Vercel-shaped binding at the RemoteSandbox seam", async () => {
    const state = { closed: 0 }
    const provider = VercelSandbox.fromBinding({
      open: async () => ({
        exec: async (command) => ({ stdout: command, stderr: "", exitCode: 0 }),
        execStream: async function*() {
          yield { kind: "stdout" as const, chunk: new TextEncoder().encode("stream") }
        },
        close: async () => {
          state.closed += 1
        }
      })
    })
    const program = Effect.gen(function*() {
      yield* provider.open(provider.session)
      const result = yield* provider.exec("echo")
      const chunks = yield* Stream.runCollect(provider.execStream("echo"))
      return { result, chunks: chunks.length, closed: state.closed }
    })
    await expect(Effect.runPromise(Effect.scoped(program))).resolves.toMatchObject({
      result: { stdout: "echo" },
      chunks: 1,
      closed: 0
    })
    expect(state.closed).toBe(1)
  })

  it("preserves provider identity for callers using the shared seam", () => {
    const provider = VercelSandbox.fromBinding({
      open: async () => ({
        exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
        execStream: async function*() {},
        close: async () => {}
      })
    })
    expect(VercelSandbox.makeProvider(provider)).toBe(provider)
  })
})

describe("Vercel Sandbox SDK adapter", () => {
  const sandboxDouble = () => {
    const runCommand = vi.fn(async () => ({
      stdout: async () => "output",
      stderr: async () => "warning",
      exitCode: 7,
      logs: async function*() {
        yield { stream: "stdout", data: "café" }
        yield { stream: "stderr", data: "warning" }
      }
    }))
    const stop = vi.fn(async () => {})
    const sandbox = { name: "job", runCommand, stop } as unknown as Sandbox
    return { provider: VercelSandbox.fromSandbox(sandbox), runCommand, stop }
  }

  it("forwards shell options and streams detached logs in order until the scope closes", async () => {
    const { provider, runCommand, stop } = sandboxDouble()
    expect(provider.session).toBe("job")
    const options = { cwd: "/work", env: { MODE: "test" }, timeoutMs: 1234 }
    const program = Effect.gen(function*() {
      yield* provider.open(provider.session)
      const result = yield* provider.exec("check", options)
      const logs = yield* Stream.runCollect(provider.execStream("watch", options))
      expect(stop).not.toHaveBeenCalled()
      return { result, logs: [...logs] }
    })
    await expect(Effect.runPromise(Effect.scoped(program))).resolves.toEqual({
      result: { stdout: "output", stderr: "warning", exitCode: 7 },
      logs: [
        { kind: "stdout", chunk: new TextEncoder().encode("café") },
        { kind: "stderr", chunk: new TextEncoder().encode("warning") }
      ]
    })
    expect(runCommand.mock.calls).toStrictEqual([
      [{ cmd: "sh", args: ["-lc", "check"], ...options }],
      [{ cmd: "sh", args: ["-lc", "watch"], ...options, detached: true }]
    ])
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it("preserves SDK failures and omits unset options even when cleanup fails", async () => {
    const { provider, runCommand, stop } = sandboxDouble()
    const launch = new Error("launch failed")
    const stream = new Error("stream failed")
    runCommand.mockRejectedValueOnce(launch).mockRejectedValueOnce(stream)
    stop.mockRejectedValueOnce(new Error("stop failed"))
    const program = Effect.gen(function*() {
      yield* provider.open(provider.session)
      return {
        exec: yield* Effect.flip(provider.exec("check")),
        stream: yield* Effect.flip(Stream.runCollect(provider.execStream("watch")))
      }
    })
    const errors = await Effect.runPromise(Effect.scoped(program))
    expect(errors.exec).toMatchObject({ code: "spawn_error", message: "Vercel Sandbox exec failed", cause: launch })
    expect(errors.stream).toMatchObject({ code: "spawn_error", message: "Vercel Sandbox stream failed", cause: stream })
    expect(runCommand.mock.calls).toStrictEqual([
      [{ cmd: "sh", args: ["-lc", "check"] }],
      [{ cmd: "sh", args: ["-lc", "watch"], detached: true }]
    ])
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it("rejects unsupported stdin before starting either kind of command", async () => {
    const { provider, runCommand, stop } = sandboxDouble()
    const options = { stdin: "input" }
    const program = Effect.gen(function*() {
      yield* provider.open(provider.session)
      return [
        yield* Effect.flip(provider.exec("read", options)),
        yield* Effect.flip(Stream.runCollect(provider.execStream("read", options)))
      ]
    })
    const errors = await Effect.runPromise(Effect.scoped(program))
    for (const error of errors) {
      expect(error).toMatchObject({
        code: "spawn_error",
        cause: new Error("Vercel Sandbox does not expose command stdin")
      })
    }
    expect(runCommand).not.toHaveBeenCalled()
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it("retains the cause of a failed open and leaves both command paths unavailable", async () => {
    const cause = new Error("session unavailable")
    const open = vi.fn(async () => {
      throw cause
    })
    const provider = VercelSandbox.fromBinding({ open }, "custom")
    const error = await Effect.runPromise(Effect.scoped(Effect.flip(provider.open(provider.session))))
    expect(open).toHaveBeenCalledWith("custom")
    expect(error).toMatchObject({ code: "spawn_error", message: "Vercel Sandbox open failed", cause })
    const unavailable = { code: "spawn_error", message: "Vercel Sandbox is not open" }
    await expect(Effect.runPromise(Effect.flip(provider.exec("check")))).resolves.toMatchObject(unavailable)
    const stream = Stream.runCollect(provider.execStream("watch"))
    await expect(Effect.runPromise(Effect.flip(stream))).resolves.toMatchObject(unavailable)
  })
})
