import { describe, expect, it } from "vitest"

import {
  MANUAL_REFUND_COMPLETION_ROLES,
  ORDER_SUPPORT_ROLES,
  TICKET_REVOKE_ROLES,
  canSupportOrders,
} from "@/lib/organizer/order-support-roles"

describe("TICK-577 order support roles", () => {
  it("lets owners, admins and finance work an order", () => {
    for (const role of ["organizer_owner", "organizer_admin", "admin", "organizer", "finance"]) {
      expect(canSupportOrders(role), role).toBe(true)
    }
    expect(MANUAL_REFUND_COMPLETION_ROLES.has("finance")).toBe(true)
  })

  it("keeps door staff, scanners and strangers out", () => {
    for (const role of ["organizer_staff", "staff", "scanner", "organizer_scanner", "member", "", null, undefined]) {
      expect(canSupportOrders(role), String(role)).toBe(false)
    }
  })

  it("keeps revoking with event management", () => {
    expect(TICKET_REVOKE_ROLES.has("finance")).toBe(false)
    expect(TICKET_REVOKE_ROLES.has("organizer_owner")).toBe(true)
    for (const role of TICKET_REVOKE_ROLES) expect(ORDER_SUPPORT_ROLES.has(role)).toBe(true)
  })
})
