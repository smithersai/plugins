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

```sh
npm install
npm run check
```

The siblings need their own `npm ci` too. Node and TypeScript resolve the
symlinked `file:` dependencies by realpath, so `effect` and `@smithers/*` are
looked up in `agent/node_modules` and `flows/node_modules`, not in this
repository's. A checkout that has not installed its siblings fails
`npm run check` with `TS2307: Cannot find module 'effect'`.

## CI

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) reproduces that layout by
checking out the superproject (`smithersai/monorepo`) with its submodules —
which pins `agent/` and `flows/` to the SHAs the superproject records — then
overlaying the pull request's own tree onto `plugins/`, installing all three,
and running `check`, `lint` and `test`.

The first step fails before checkout when `SUBMODULE_CHECKOUT_TOKEN` is
missing or blank. A maintainer must configure this Actions secret with
`contents: read` on `smithersai/monorepo` and its four submodules (`agent`,
`flows`, `plugins`, `ui`). The default token cannot read the private
repositories. GitHub withholds repository secrets from fork pull requests.
Keep that boundary in place and run the full checks on a trusted revision.

The guard checks presence only. Checkout still verifies access and requires
every pinned submodule commit to be available on its remote. Check those
pins if checkout fails after the guard passes. Type checking, linting and
coverage remain required.

Run `ruby .github/tests/checkout-input.rb` from the repository root to
exercise the workflow guard with unset, empty, blank and synthetic inputs.
The test needs no GitHub credentials.

## CLI command benchmark

Run `npm run bench` from the root with Node.js 22.19 or later. It checks
flag preservation and renders the resumed command for one and 32 extra
directories. It verifies the exact quoting without running a command or
requiring sibling repositories. Each JSON line reports nine warm batches
and their median in microseconds per check and render. Compare samples on
the same machine and Node version.
