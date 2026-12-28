import { Effect, Exit, Scope, Stream } from "effect"
import { describe, expect, it, vi } from "vitest"
import * as CloudflareSandbox from "../src/CloudflareSandbox.ts"

const fixture = () => {
  const client = {
    exec: vi.fn<CloudflareSandbox.Client["exec"]>(),
    execStream: vi.fn<CloudflareSandbox.Client["execStream"]>(),
    destroy: vi.fn(async () => {})
  }
  const open = vi.fn(() => client)
  return { client, open, provider: CloudflareSandbox.fromBinding(open, "workspace") }
}

describe("CloudflareSandbox", () => {
  it.each(["older", "newer"])("keeps the other session live when the %s scope closes first", async (first) => {
    const older = fixture().client
    const newer = fixture().client
    const provider = CloudflareSandbox.fromBinding((session) => session === "older" ? older : newer)
    const unavailable = { code: "spawn_error", cause: { message: "sandbox is not open" } }
    const [released, remaining] = first === "older" ? [older, newer] : [newer, older]
    remaining.exec.mockResolvedValue({ stdout: "live", stderr: "", exitCode: 0 })
    const program = Effect.gen(function*() {
      const a = yield* Scope.make()
      const b = yield* Scope.make()
      yield* Effect.provideService(provider.open("older"), Scope.Scope, a)
      yield* Effect.provideService(provider.open("newer"), Scope.Scope, b)
      const [early, late] = first === "older" ? [a, b] : [b, a]
      yield* Scope.close(early, Exit.void)
      expect(released.destroy).toHaveBeenCalledTimes(1)
      expect(remaining.destroy).not.toHaveBeenCalled()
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
      expect(client.destroy).toHaveBeenCalledTimes(1)
    }
  })

  it("forwards execution options and preserves results and stdout chunks within the session", async () => {
    const { client, open, provider } = fixture()
    const bytes = new Uint8Array([0, 255])
    const result = { stdout: "echo", stderr: "warning", exitCode: 7 }
    client.exec.mockResolvedValue(result)
    client.execStream.mockResolvedValue(
      new ReadableStream({
        start(controller) {
          controller.enqueue(bytes)
          controller.close()
        }
      })
    )
    const program = Effect.gen(function*() {
      yield* provider.open(provider.session)
      const executed = yield* provider.exec("echo", { cwd: "/work", env: { MODE: "test" }, timeoutMs: 300 })
      const streamed = yield* Stream.runCollect(provider.execStream("read"))
      expect(client.destroy).not.toHaveBeenCalled()
      return { executed, streamed }
    })

    await expect(Effect.runPromise(Effect.scoped(program))).resolves.toEqual({
      executed: result,
      streamed: [{ kind: "stdout", chunk: bytes }]
    })
    expect(open).toHaveBeenCalledWith("workspace")
    expect(client.exec).toHaveBeenCalledWith("echo", { cwd: "/work", env: { MODE: "test" }, timeout: 300 })
    expect(client.execStream).toHaveBeenCalledWith("read", {})
    expect(client.destroy).toHaveBeenCalledTimes(1)
  })

  it("rejects calls before open and unsupported stdin without contacting the client", async () => {
    const { client, provider } = fixture()
    const errors = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function*() {
          const closed = yield* Effect.flip(provider.exec("cat"))
          const closedStream = yield* Effect.flip(Stream.runDrain(provider.execStream("cat")))
          yield* provider.open(provider.session)
          const options = { stdin: "input" }
          const stdin = yield* Effect.flip(provider.exec("cat", options))
          const stdinStream = yield* Effect.flip(Stream.runDrain(provider.execStream("cat", options)))
          return { closed, closedStream, stdin, stdinStream }
        })
      )
    )

    for (const error of [errors.closed, errors.closedStream]) {
      expect(error).toMatchObject({ code: "spawn_error", cause: { message: "sandbox is not open" } })
    }
    for (const error of [errors.stdin, errors.stdinStream]) {
      expect(error).toMatchObject({ code: "spawn_error", cause: { message: expect.stringContaining("stdin") } })
    }
    expect(client.exec).not.toHaveBeenCalled()
    expect(client.execStream).not.toHaveBeenCalled()
  })

  it("preserves the command failure even if releasing the client fails", async () => {
    const { client, provider } = fixture()
    const cause = new Error("command rejected")
    client.exec.mockRejectedValue(cause)
    client.destroy.mockRejectedValue(new Error("cleanup failed"))
    const program = Effect.gen(function*() {
      yield* provider.open(provider.session)
      return yield* provider.exec("echo")
    })
    const error = await Effect.runPromise(Effect.flip(Effect.scoped(program)))
    expect(error.code).toBe("spawn_error")
    expect(error.cause).toBe(cause)
    expect(client.destroy).toHaveBeenCalledTimes(1)
  })

  it("retains the cause of errors starting and reading a command stream", async () => {
    const { client, provider } = fixture()
    const start = new Error("stream rejected")
    const read = new Error("stream interrupted")
    client.execStream.mockRejectedValueOnce(start).mockResolvedValueOnce(
      new ReadableStream({
        start(controller) {
          controller.error(read)
        }
      })
    )
    const program = Effect.gen(function*() {
      yield* provider.open(provider.session)
      const first = yield* Effect.flip(Stream.runDrain(provider.execStream("echo")))
      const second = yield* Effect.flip(Stream.runDrain(provider.execStream("echo")))
      return [first, second] as const
    })
    const [first, second] = await Effect.runPromise(Effect.scoped(program))
    expect(first.code).toBe("spawn_error")
    expect(first.cause).toBe(start)
    expect(second.code).toBe("spawn_error")
    expect(second.cause).toBe(read)
  })
})
