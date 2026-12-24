import { describe, expect, it, vi } from "vitest"

import { isTransientRpcError, withTransientRetry } from "@/lib/testing/uat-retry"

const noSleep = async () => {}

describe("isTransientRpcError", () => {
  it("treats a statement timeout and connection trouble as transient", () => {
    expect(isTransientRpcError({ message: "canceling statement due to statement timeout" })).toBe(true)
    expect(isTransientRpcError({ code: "57014", message: "" })).toBe(true)
    expect(isTransientRpcError({ code: "08006", message: "" })).toBe(true)
    expect(isTransientRpcError({ message: "TypeError: fetch failed" })).toBe(true)
    expect(isTransientRpcError({ status: 503, message: "" })).toBe(true)
  })

  it("does not retry a real fixture error", () => {
    expect(isTransientRpcError(null)).toBe(false)
    expect(isTransientRpcError({ code: "23505", message: "duplicate key value violates unique constraint" })).toBe(false)
    expect(isTransientRpcError({ code: "P0001", message: "fixture_currency_mismatch" })).toBe(false)
  })
})

describe("withTransientRetry", () => {
  it("retries a statement timeout and returns the later success", async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: { message: "canceling statement due to statement timeout" } })
      .mockResolvedValueOnce({ data: { seeded: true }, error: null })
    const result = await withTransientRetry(run, { sleep: noSleep })
    expect(run).toHaveBeenCalledTimes(2)
    expect(result).toEqual({ data: { seeded: true }, error: null })
  })

  it("gives up after the last attempt and returns the error", async () => {
    const timeout = { data: null, error: { message: "canceling statement due to statement timeout" } }
    const run = vi.fn().mockResolvedValue(timeout)
    const result = await withTransientRetry(run, { attempts: 3, sleep: noSleep })
    expect(run).toHaveBeenCalledTimes(3)
    expect(result).toBe(timeout)
  })

  it("fails a real error at once", async () => {
    const run = vi.fn().mockResolvedValue({ data: null, error: { code: "P0001", message: "fixture_currency_mismatch" } })
    await withTransientRetry(run, { sleep: noSleep })
    expect(run).toHaveBeenCalledTimes(1)
  })
})
