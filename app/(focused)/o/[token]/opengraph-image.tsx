import { ORDER_PREVIEW_SIZE, renderOrderPreviewImage } from "@/lib/tickets/order-preview-image"

// Link preview for the order bundle link (/o/{token}). The card is drawn in
// lib/tickets/order-preview-image.tsx: event details only, never the QR.

export const alt = "Your Ticketiv tickets"
export const size = ORDER_PREVIEW_SIZE
export const contentType = "image/png"

export default async function Image({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  return renderOrderPreviewImage(token)
}
