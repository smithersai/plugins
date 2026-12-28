import { Database } from "@smithers/database/Database"
import * as TestDatabase from "@smithers/database/test/TestDatabase"
import { Effect, Layer } from "effect"
import * as SqlClient from "effect/unstable/sql/SqlClient"
import { expect, it } from "vitest"
import * as VercelStore from "../src/VercelStore.ts"

it("uses the supplied SQL client for writes and rolls back failures through either layer", async () => {
  const program = Effect.gen(function*() {
    const { sql } = yield* Database
    yield* sql`CREATE TABLE jobs (id INTEGER PRIMARY KEY)`
    const direct = VercelStore.layer({ sql })
    const fromService = Layer.provide(VercelStore.layerFromService, Layer.succeed(SqlClient.SqlClient, sql))
    for (const layer of [direct, fromService]) {
      const db = yield* Effect.provide(Database, layer)
      expect(db.sql).toBe(sql)
      const aborted = db.write(Effect.andThen(db.sql`INSERT INTO jobs VALUES (1)`, Effect.fail("abort")))
      expect(yield* Effect.flip(aborted)).toBe("abort")
      expect(yield* sql`SELECT id FROM jobs`).toEqual([])
    }
    const db = yield* Effect.provide(Database, direct)
    yield* db.write(db.sql`INSERT INTO jobs VALUES (2)`)
    expect(yield* sql`SELECT id FROM jobs`).toEqual([{ id: 2 }])
  })
  await Effect.runPromise(Effect.provide(program, TestDatabase.layer))
})
