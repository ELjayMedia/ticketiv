export const IDENTITY_BUCKET = "identity-documents"
export const DOCUMENT_TYPES = ["national_id", "passport", "drivers_licence"] as const
export type DocumentType = (typeof DOCUMENT_TYPES)[number]
export const DOCUMENT_LABEL: Record<DocumentType, string> = {
  national_id: "National ID card",
  passport: "Passport",
  drivers_licence: "Driver's licence",
}
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024
export const DOCUMENT_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "application/pdf": "pdf",
}

/** Where a merge document goes: `{user}/{batch}/{kind}.{ext}`. */
export function mergeDocumentPath(userId: string, batchId: string, kind: "id" | "selfie", mimeType: string): string | null {
  const ext = DOCUMENT_EXTENSIONS[mimeType]
  return ext ? `${userId}/${batchId}/${kind}.${ext}` : null
}

/** "ada@example.com" → "a••@example.com"; "+26876123456" → "•••• 3456". */
export function maskIdentifier(identifier: { kind: "email"; email: string } | { kind: "phone"; phone: string }): string {
  if (identifier.kind === "email") {
    const [user, domain] = identifier.email.split("@")
    return `${user.slice(0, 1)}••@${domain}`
  }
  return `•••• ${identifier.phone.slice(-4)}`
}
