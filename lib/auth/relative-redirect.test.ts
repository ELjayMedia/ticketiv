import { describe, expect, it } from "vitest"

import { relativeRedirect } from "@/lib/auth/relative-redirect"

const location = (path: string) => relativeRedirect(path).headers.get("location")

describe("relativeRedirect", () => {
  it("keeps the path, query and hash", () => {
    expect(location("/events/e1?success=joined_waitlist#top")).toBe("/events/e1?success=joined_waitlist#top")
  })

  it.each(["https://evil.example/x", "//evil.example", "/\\evil.example", "/\t/evil.example", "/.//evil.example"])(
    "sends %j to the home page instead of another site",
    (path) => expect(location(path)).toBe("/"),
  )

  it("uses 307 unless told otherwise", () => {
    expect(relativeRedirect("/").status).toBe(307)
    expect(relativeRedirect("/", 303).status).toBe(303)
  })
})
