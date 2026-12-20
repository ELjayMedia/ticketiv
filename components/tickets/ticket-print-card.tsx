import * as React from "react";
import { TicketQrCode } from "@/components/tickets/ticket-qr-code";
import type { TicketViewProp } from "@/lib/mappers/tickets";

/* ──────────────────────────────────────────────────────────────
 * Printable ticket — Option A "Stub", A4 portrait.
 *
 * A white landscape strip (190 × 72 mm) with a violet edge on the event
 * half, a dashed tear line with notches, and the QR stub on the right.
 * Mostly white so it prints cleanly in black and white and uses little
 * ink. Below it: a cut hint and the entry rules.
 *
 * Hidden on screen and shown only by `@media print` (see the style
 * block in TicketView). The shared image (`renderTicketImage`) uses its
 * own portrait layout but reads the QR SVG from this card, so the code
 * in both always matches.
 * ────────────────────────────────────────────────────────────── */

export const TICKET_PRINT_ID = "ticket-print";

export function shortTicketCode(code: string): string {
  return code.replace(/-/g, "").slice(0, 8).toUpperCase();
}

export const TicketPrintCard = React.forwardRef<
  HTMLDivElement,
  {
    ticket: TicketViewProp;
    /**
     * Shown on screen too and laid out one per page, for /tickets/print
     * (every ticket at once). Without it the card is print-only and carries
     * the id TicketView's print stylesheet targets.
     */
    standalone?: boolean;
  }
>(function TicketPrintCard({ ticket, standalone = false }, ref) {
  const when = [ticket.dateLabel.toUpperCase(), ticket.timeLabel].filter(Boolean).join(" · ");
  const where = [ticket.venueName, ticket.venueAddress].filter(Boolean).join(" · ");

  return (
    <div
      ref={ref}
      id={standalone ? undefined : TICKET_PRINT_ID}
      aria-hidden={standalone ? undefined : true}
      className={`${standalone ? "flex max-w-full break-after-page bg-white p-[6mm] print:p-0" : "hidden print:flex"} w-[190mm] flex-col gap-[5mm] text-ink [print-color-adjust:exact] [-webkit-print-color-adjust:exact]`}
    >
      <div className="flex items-baseline justify-between text-[9pt] text-ink-3">
        <span className="text-[12pt] font-bold text-ink">ticketiv</span>
        <span>{ticket.positionLabel} · Order #{ticket.orderNumber}</span>
      </div>

      <div className="flex h-[72mm] overflow-hidden rounded-[4mm] border-[0.4mm] border-ink bg-white">
        {/* Event half */}
        <div className="flex min-w-0 flex-1 flex-col justify-between border-l-[6mm] border-accent p-[6mm]">
          <div className="font-mono text-[8pt] uppercase tracking-[0.12em] text-ink-3">
            Admit one · {ticket.typeLabel}
          </div>
          <div>
            <div className="line-clamp-2 font-[family-name:var(--font-display)] text-[26pt] font-black uppercase leading-[0.95]">
              {ticket.eventTitle}
            </div>
            <div className="mt-[2.5mm] text-[11pt] font-semibold">{when}</div>
            {where && <div className="mt-[1mm] text-[10pt] text-ink-2">{where}</div>}
          </div>
          <div className="flex gap-[10mm]">
            {ticket.holderName && <StripField label="Holder" value={ticket.holderName} />}
            <StripField label="Ticket" value={ticket.typeLabel} />
          </div>
        </div>

        {/* Tear line with notches */}
        <div className="relative w-0 border-l-[0.4mm] border-dashed border-ink">
          <span className="absolute -left-[3mm] -top-[3mm] h-[6mm] w-[6mm] rounded-full border-[0.4mm] border-ink bg-white" />
          <span className="absolute -bottom-[3mm] -left-[3mm] h-[6mm] w-[6mm] rounded-full border-[0.4mm] border-ink bg-white" />
        </div>

        {/* QR stub */}
        <div className="flex w-[56mm] shrink-0 flex-col items-center justify-center gap-[2mm]">
          <div className="text-[8pt] font-semibold uppercase tracking-[0.08em] text-ink-3">
            {ticket.isValid ? "Scan at gate" : "Not valid for entry"}
          </div>
          {ticket.isValid ? (
            <TicketQrCode
              value={ticket.qrCode}
              label={`Ticket QR code for ${ticket.eventTitle}`}
              size={512}
              className="w-[42mm] rounded-[2mm] p-[1.5mm] [&_svg]:h-auto [&_svg]:w-full"
            />
          ) : (
            <div className="h-[42mm] w-[42mm] rounded-[2mm] border border-dashed border-line-2" />
          )}
          {ticket.isValid && (
            <div className="font-mono text-[10pt] font-semibold tracking-[0.06em]">
              {shortTicketCode(ticket.qrCode)}
            </div>
          )}
        </div>
      </div>

      <div className="border-t border-dashed border-ink-4 pt-[2mm] text-center text-[9pt] text-ink-3">
        Cut along the edge, or bring the whole page
      </div>

      <div className="flex flex-col gap-[1.5mm] text-[10.5pt] leading-[1.45] text-ink-2">
        <div className="font-bold text-ink">Good to know</div>
        <div>One entry per QR code. The first scan is the one that counts, so keep it private.</div>
        <div>Bring ID matching the holder name if the organiser asks for it.</div>
        <div>Times are local to the venue. Lost this page? Open your tickets at ticketiv.app/tickets.</div>
        <div>Printing in black and white is fine.</div>
      </div>
    </div>
  );
});

function StripField({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="font-mono text-[7.5pt] uppercase tracking-[0.1em] text-ink-3">{label}</div>
      <div className="max-w-[60mm] truncate text-[11pt] font-bold">{value}</div>
    </div>
  );
}
