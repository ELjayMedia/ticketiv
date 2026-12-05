import { describe, expect, it } from "vitest"

import { caseRecoveryHref, caseReturnHref, readCaseRecoveryContext } from "@/components/super-admin/case-recovery-navigation"

describe("support case recovery navigation", () => {
  it.each(["open", "pending", "resolved"] as const)("returns to the same %s inbox and conversation", (status) => {
    const recovery = new URL(caseRecoveryHref("order-id", { caseId: 81, status }), "https://ticketiv.test")
    expect(recovery.pathname).toBe("/super-admin/order/order-id")
    expect(recovery.hash).toBe("#ticket-recovery")
    const context = readCaseRecoveryContext(recovery.searchParams.get("caseId"), recovery.searchParams.get("caseStatus"))
    expect(context).toEqual({ caseId: 81, status })
    if (!context) throw new Error("Expected recovery context")
    expect(caseReturnHref(context)).toBe(`/super-admin/cases?status=${status}&c=81#case-conversation`)
  })

  it.each([
    ["81", "not-an-inbox"],
    ["81", "//other.example/"],
    ["//other.example/", "open"],
    ["1e2", "open"],
    ["1.5", "open"],
    ["0", "open"],
    ["-1", "open"],
    ["9007199254740992", "open"],
    [["81", "82"], "open"],
    [undefined, "open"],
  ])("rejects unrecognized case context %j / %j", (id, status) => {
    expect(readCaseRecoveryContext(id, status)).toBeNull()
  })
})
