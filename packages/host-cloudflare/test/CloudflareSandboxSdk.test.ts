import { Effect } from "effect"
import { expect, it, vi } from "vitest"
import { fromNamespace, type SandboxNamespace } from "../src/CloudflareSandboxSdk.ts"

const getSandbox = vi.hoisted(() => vi.fn())
vi.mock("@cloudflare/sandbox", () => ({ getSandbox }))

it("opens a named Cloudflare sandbox lazily and releases the SDK client", async () => {
  const namespace = {} as SandboxNamespace
  const destroy = vi.fn(async () => {})
  const exec = vi.fn(async () => ({ stdout: "ready", stderr: "", exitCode: 0 }))
  getSandbox.mockReturnValue({ destroy, exec })
  const provider = fromNamespace(namespace)
  expect(provider.session).toBe("flows")
  expect(getSandbox).not.toHaveBeenCalled()
  const program = Effect.gen(function*() {
    yield* provider.open("job-7")
    return yield* provider.exec("check")
  })
  await expect(Effect.runPromise(Effect.scoped(program))).resolves.toEqual({ stdout: "ready", stderr: "", exitCode: 0 })
  expect(getSandbox).toHaveBeenCalledWith(namespace, "job-7")
  expect(exec).toHaveBeenCalledWith("check", {})
  expect(destroy).toHaveBeenCalledTimes(1)
})
