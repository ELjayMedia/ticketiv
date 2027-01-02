/**
 * TICK-579: the profile photo goes to the server in a Server Action, and
 * Next.js refuses Server Action bodies over 1 MB (its default, which we keep).
 * The form promised 5 MB, so a 1-5 MB photo failed with an unhandled "Body
 * exceeded 1 MB limit" error before our own checks ran. The limit below leaves
 * room for the form's own framing inside that 1 MB.
 */

export const MAX_AVATAR_BYTES = 1000 * 1024
export const MAX_AVATAR_LABEL = "1 MB"

export const AVATAR_TYPES: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
}

/** Why this file can't be used as a profile photo, or null if it can. */
export function avatarFileProblem(file: { size: number; type: string }): string | null {
  if (file.size === 0) return "Choose an image to upload."
  if (!AVATAR_TYPES[file.type]) return "Use a JPG, PNG, WebP or GIF image."
  if (file.size > MAX_AVATAR_BYTES) return `Image must be ${MAX_AVATAR_LABEL} or smaller. Try a smaller or cropped photo.`
  return null
}
