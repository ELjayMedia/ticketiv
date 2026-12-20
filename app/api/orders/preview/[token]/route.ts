import { renderOrderPreviewImage } from "@/lib/tickets/order-preview-image"

// GET /api/orders/preview/{orderToken} — the order link's preview card at a
// stable URL, used as the image header of the WhatsApp ticket template.
// Gated by the same signed order token as /o/{token}; an invalid or expired
// token gets a generic card with no event details. Never shows the QR.
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const image = await renderOrderPreviewImage(token)
  image.headers.set("Cache-Control", "private, max-age=300")
  return image
}
