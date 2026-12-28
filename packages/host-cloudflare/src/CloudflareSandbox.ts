import * as RemoteSandbox from "@smithers/host/RemoteSandbox"
import type * as Shell from "@smithers/host/Shell"
import { Effect, Layer, Stream } from "effect"

/**
 * The provider is deliberately injected so this package has no ambient Worker
 * binding or live network dependency. An adapter around `@cloudflare/sandbox`
 * supplies this service in a Worker entrypoint.
 *
 * @category models
 * @since 0.1.0
 */
export type SandboxProvider = RemoteSandbox.Provider

/** Provider-neutral Cloudflare Sandbox client surface. @category models @since 0.1.0 */
export interface Client {
  readonly exec: (
    command: string,
    options?: {
      readonly cwd?: string
      readonly env?: Record<string, string>
      readonly timeout?: number
    }
  ) => Promise<Shell.ShellResult>
  readonly execStream: (
    command: string,
    options?: {
      readonly cwd?: string
      readonly env?: Record<string, string>
      readonly timeout?: number
    }
  ) => Promise<ReadableStream<Uint8Array>>
  readonly destroy: () => Promise<void>
}

const providerError = (method: string, cause: unknown): RemoteSandbox.ProviderError =>
  new RemoteSandbox.ProviderError({
    code: "spawn_error",
    message: `Cloudflare Sandbox ${method} failed`,
    cause
  })

/**
 * Adapts a Cloudflare Sandbox client factory to the shared provider.
 *
 * @category constructors
 * @since 0.1.0
 */
export const fromBinding = (
  open: (session: string) => Client,
  session = "flows"
): SandboxProvider => {
  // Commands use the latest live acquisition. Scopes can close in either order.
  const active: Array<{ client: Client }> = []
  const current = (method: string, options: Shell.ShellOptions | undefined) =>
    Effect.suspend(() => {
      const entry = active.at(-1)
      if (entry === undefined) {
        return Effect.fail(providerError(method, new Error("sandbox is not open")))
      }
      if (options?.stdin !== undefined) {
        return Effect.fail(providerError(method, new Error("Cloudflare Sandbox does not expose command stdin")))
      }
      return Effect.succeed(entry.client)
    })
  const execOptions = (options: Shell.ShellOptions | undefined) => ({
    ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options?.env === undefined ? {} : { env: { ...options.env } }),
    ...(options?.timeoutMs === undefined ? {} : { timeout: options.timeoutMs })
  })

  return RemoteSandbox.Provider.of({
    session,
    open: Effect.fn("CloudflareSandbox.open")((requested) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const entry = { client: open(requested) }
          active.push(entry)
          return entry
        }),
        (entry) =>
          Effect.tryPromise({
            try: () => {
              active.splice(active.indexOf(entry), 1)
              return entry.client.destroy()
            },
            catch: (cause) => providerError("destroy", cause)
          }).pipe(Effect.ignore)
      ).pipe(Effect.asVoid)
    ),
    exec: Effect.fn("CloudflareSandbox.exec")((command, options) =>
      Effect.flatMap(current("exec", options), (sandbox) =>
        Effect.tryPromise({
          try: () => sandbox.exec(command, execOptions(options)),
          catch: (cause) => providerError("exec", cause)
        }).pipe(
          Effect.map((result) => ({
            stdout: result.stdout,
            stderr: result.stderr,
            exitCode: result.exitCode
          }))
        ))
    ),
    execStream: (command, options) =>
      Stream.unwrap(
        Effect.fn("CloudflareSandbox.execStream")(() =>
          Effect.flatMap(current("execStream", options), (sandbox) =>
            Effect.tryPromise({
              try: () => sandbox.execStream(command, execOptions(options)),
              catch: (cause) => providerError("execStream", cause)
            }).pipe(
              Effect.map((body) =>
                Stream.fromReadableStream({
                  evaluate: () => body,
                  onError: (cause) => providerError("execStream", cause)
                }).pipe(
                  Stream.map((chunk): Shell.ShellChunk => ({ kind: "stdout", chunk }))
                )
              )
            ))
        )()
      )
  })
}

/** Provides the provider-neutral remote sandbox service. @category layers @since 0.1.0 */
export const layer = (provider: SandboxProvider): Layer.Layer<RemoteSandbox.Provider> =>
  Layer.succeed(RemoteSandbox.Provider)(provider)

/** Replaces the local unavailable shell with the remote sandbox shell. @category layers @since 0.1.0 */
export const layerShell = (provider: SandboxProvider): Layer.Layer<Shell.Shell> => RemoteSandbox.layerShell(provider)
