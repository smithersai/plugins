import type { DurableObjectStorage } from "@cloudflare/workers-types"
import { Database } from "@smithers/database/Database"
import * as RemoteSandbox from "@smithers/host/RemoteSandbox"
import { Effect } from "effect"
import { expect, it, vi } from "vitest"
import * as CloudflareSandbox from "../src/CloudflareSandbox.ts"
import * as CloudflareStore from "../src/CloudflareStore.ts"

it("binds the supplied Cloudflare provider without opening a session", async () => {
  const provider = RemoteSandbox.TestSandbox.make()
  const program = Effect.provide(RemoteSandbox.Provider, CloudflareSandbox.layer(provider))
  await expect(Effect.runPromise(program)).resolves.toBe(provider)
  expect(provider.state.openedSessions).toEqual([])
})

it("uses Durable Object transactions for writes and rolls back failed writes", async () => {
  const rollback = vi.fn()
  const transaction = vi.fn(async (run: (txn: { rollback: () => void }) => Promise<void>) => run({ rollback }))
  const exec = vi.fn(() => ({ columnNames: ["id"], raw: () => [[7]] }))
  const storage = { sql: { exec }, transaction } as unknown as DurableObjectStorage
  const program = Effect.gen(function*() {
    const db = yield* Database
    const rows = yield* db.write(db.sql`INSERT INTO jobs DEFAULT VALUES RETURNING id`)
    expect(rollback).not.toHaveBeenCalled()
    const failure = yield* Effect.flip(db.write(Effect.fail("abort")))
    return { rows, failure }
  })
  await expect(Effect.runPromise(Effect.provide(program, CloudflareStore.layer(storage)))).resolves.toEqual({
    rows: [{ id: 7 }],
    failure: "abort"
  })
  expect(exec).toHaveBeenCalledWith("INSERT INTO jobs DEFAULT VALUES RETURNING id")
  expect(transaction).toHaveBeenCalledTimes(2)
  expect(rollback).toHaveBeenCalledTimes(1)
})
