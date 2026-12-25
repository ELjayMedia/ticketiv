/**
 * Retry for the UAT fixture RPCs. The shared UAT database sits on a small VM,
 * and a busy moment there can cancel the seed with "canceling statement due
 * to statement timeout" even though it normally finishes in about 2 seconds
 * (UAT run 51670453991, 24 Dec 2026). Each seed or teardown RPC is one
 * transaction that resets before it writes, so running it again is safe.
 *
 * Only transient failures are retried; a real error in the fixtures fails at
 * once, so a broken seed still breaks the run.
 */

export interface RpcLikeError {
  message?: string | null
  code?: string | null
  status?: number | null
}

const TRANSIENT_MESSAGE = /statement timeout|canceling statement|connection (reset|refused|terminated)|fetch failed|ECONNRESET|ETIMEDOUT|socket hang up|timeout/i

export function isTransientRpcError(error: RpcLikeError | null | undefined): boolean {
  if (!error) return false
  // 57014 = query_canceled (statement timeout); 08xxx = connection exceptions.
  if (error.code === "57014" || (typeof error.code === "string" && error.code.startsWith("08"))) return true
  if (typeof error.status === "number" && [502, 503, 504].includes(error.status)) return true
  return TRANSIENT_MESSAGE.test(String(error.message ?? ""))
}

export async function withTransientRetry<T extends { error: RpcLikeError | null }>(
  run: () => PromiseLike<T>,
  options: { attempts?: number; delaysMs?: number[]; label?: string; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? 3)
  const delays = options.delaysMs ?? [5000, 15000]
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))

  let result = await run()
  for (let attempt = 1; attempt < attempts && isTransientRpcError(result.error); attempt += 1) {
    const wait = delays[Math.min(attempt - 1, delays.length - 1)] ?? 0
    console.warn(`${options.label ?? "rpc"} hit a transient error (${result.error?.message}); retrying in ${wait} ms (${attempt + 1}/${attempts}).`)
    await sleep(wait)
    result = await run()
  }
  return result
}
