# Smithers Plugins

Smithers Plugins packages vendor adapters and projections for the Smithers
ecosystem.

- `@smithers/adapters` — declarative Claude Code and Codex CLI adapters plus Skills
  and MCP projections.
- `@smithers/host-cloudflare` — Cloudflare Workers `Host` and Durable Object
  database adapters.
- `@smithers/host-vercel` — Vercel Edge and Node `Host` layers plus Blob store
  bindings.

Platform host adapters live here rather than in the engine repository: they are
vendor integrations, not part of the closed `flows` workspace dependency set.
Their docs are under [`docs/`](docs/).

## Development

Keep this repository beside `agent` and `flows`:

```text
parent/
  agent/
  flows/
  plugins/
```

Each package links its agent-layer dependencies from `agent` and its durable
flows-layer dependencies from `flows`. The links use
relative symlink indirection so the `packages/*` workspace glob does not absorb
either sibling repository.

Install dependencies in both sibling checkouts before checking the plugins.
Node and TypeScript resolve each linked package from its real path, so a missing
sibling install can cause `TS2307: Cannot find module 'effect'`.

```sh
(cd ../agent && npm ci)
(cd ../flows && npm ci)
npm ci
npm run check
npm run lint
npm test
```

The Cloudflare and Vercel host packages type-check production and test
sources separately. This keeps the Node test harness out of the Worker
type environment. Vitest measures every TypeScript file under each host's
`src/`, including runtime-specific entry points that the browser bundle
must avoid. The host suites enforce 100% statement, branch, function and
line coverage. To run one suite from the root, use
`npm test --workspace @smithers/host-vercel` or
`npm test --workspace @smithers/host-cloudflare`. The tests use local
fixtures and require no provider credentials.

## CI

The [workflow](.github/workflows/ci.yml) reads two Git submodule pins from
the [superproject snapshot](https://github.com/smithersai/monorepo/commit/91c19df92f3095c12edce101af25f73a0f85dc78)
that recorded [the plugins lockfile](https://github.com/smithersai/plugins/commit/5334a01132f53e298506fd259bff60150a4d02f3).
It checks out [agent](https://github.com/smithersai/agent/commit/7ceecabccfcba251adf8ce3453bd6e18ce07274d)
for the `@smithers/*` harness packages and
[flows-proto](https://github.com/smithersai/flows-proto/commit/c364deef83446ea57f258a15bf397d43c5da067e)
as `flows/` for the npm-based engine, including `@smithers/host`. The
snapshot's original `smithersai/flows` URL now names a different repository.
Use these two revisions for local development too. CI installs both siblings
and the triggering plugins revision, then runs type checking, lint and tests
with coverage gates.

The first step fails before checkout when `SUBMODULE_CHECKOUT_TOKEN` is
missing or blank. A maintainer must configure this Actions secret with
`contents: read` on `smithersai/monorepo` and `smithersai/agent`. The
public checkouts use the default read token. GitHub withholds repository
secrets from fork pull requests.
Keep that boundary in place and run the full checks on a trusted revision.

The guard checks presence only. Checkout verifies access. To verify the pins,
run the following in a clone of `smithersai/monorepo` that contains the snapshot.

```sh
git ls-tree 91c19df92f3095c12edce101af25f73a0f85dc78 -- agent flows plugins
```

To upgrade, inspect the candidate snapshot the same way. Confirm its
`agent` and `flows` commits are available in the repositories above and
provide the linked packages and npm lockfiles. Update the superproject
`ref` and these links together. Run clean installs in all three directories,
then `npm run check`, `npm run lint` and `npm test` in `plugins/`.

Run `ruby .github/tests/checkout-input.rb` and
`ruby .github/tests/checkout-pins.rb` in `plugins/` to check the input
guard and pin reader offline. Both tests use synthetic inputs. The second
test also checks that the workflow reads the pins before using them,
installs each checkout in order, and requires type checking, lint and
tests to pass. Neither script needs access to the private repositories.

## CLI command benchmark

Run `npm run bench` from the root with Node.js 22.19 or later. It checks
flag preservation and renders the resumed command for one and 32 extra
directories. It verifies the exact quoting without running a command or
requiring sibling repositories. Each JSON line reports nine warm batches
and their median in microseconds per check and render. Compare samples on
the same machine and Node version.
