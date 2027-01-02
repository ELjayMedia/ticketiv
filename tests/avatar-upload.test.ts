import { readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { MAX_AVATAR_BYTES, avatarFileProblem } from "@/lib/account/avatar-upload"

const source = (path: string) => readFileSync(join(process.cwd(), path), "utf8")

describe("TICK-579 profile photo size", () => {
  it("fits inside the Server Action body limit, which stays at the 1 MB default", () => {
    expect(MAX_AVATAR_BYTES).toBeLessThan(1024 * 1024)
    expect(source("next.config.mjs")).not.toContain("bodySizeLimit")
  })

  it("explains a photo that is too large, empty or the wrong type", () => {
    expect(avatarFileProblem({ size: MAX_AVATAR_BYTES + 1, type: "image/jpeg" })).toContain("1 MB or smaller")
    expect(avatarFileProblem({ size: 0, type: "image/jpeg" })).toBe("Choose an image to upload.")
    expect(avatarFileProblem({ size: 1000, type: "image/heic" })).toContain("JPG, PNG, WebP or GIF")
    expect(avatarFileProblem({ size: MAX_AVATAR_BYTES, type: "image/png" })).toBeNull()
  })

  it("checks on the screen before sending, and on the server again", () => {
    const screen = source("components/quiet/screens/account/account-settings-screen.tsx")
    const action = source("app/(app)/account/settings/actions.ts")
    const check = screen.indexOf("avatarFileProblem(file)")
    expect(check).toBeGreaterThan(-1)
    expect(check).toBeLessThan(screen.indexOf("await updateAvatarAction(formData)"))
    expect(screen).not.toContain("up to 5 MB")
    expect(action).toContain("avatarFileProblem(file)")
  })
})
