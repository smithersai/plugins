import assert from "node:assert/strict"
import { assertResumePreservesFlags, renderArgv } from "../packages/adapters/src/CommandSpec.ts"

for (const [directories, iterations] of [[1, 5_000], [32, 500]]) {
  const paths = Array.from({ length: directories }, (_, i) => `project ${i}/src`)
  const fresh = {
    command: "adapter",
    args: ["exec", "--json", ...paths.flatMap(path => ["--add-dir", path]), "today's notes"],
    cleanup: [],
    env: {}
  }
  const resumed = { ...fresh, args: [...fresh.args, "resume", "example-1"] }
  const expected = [
    "adapter exec --json",
    ...paths.map(path => `--add-dir '${path}'`),
    `'today'"'"'s notes' resume example-1`
  ].join(" ")
  function render() {
    assertResumePreservesFlags(fresh, resumed)
    return renderArgv(resumed)
  }

  assert.equal(render(), expected)
  function sample() {
    let length = 0
    const start = performance.now()
    for (let i = 0; i < iterations; i++) length += render().length
    const elapsed = performance.now() - start
    assert.equal(length, iterations * expected.length)
    return elapsed * 1000 / iterations
  }

  sample()
  const samplesUs = Array.from({ length: 9 }, sample)
  const medianUs = [...samplesUs].sort((a, b) => a - b)[4]
  console.log(JSON.stringify({ node: process.version, directories, iterations, medianUs, samplesUs }))
}
