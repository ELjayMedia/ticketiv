import Link from "next/link";
import { redirect } from "next/navigation";

import { Icon } from "@/components/quiet/ui/icon";
import { TicketPrintCard } from "@/components/tickets/ticket-print-card";
import { getMyTickets, getTicketHolderName } from "@/lib/data/attendee/tickets";
import { mapTicketView, printableTicketRows } from "@/lib/mappers/tickets";
import { createServerSupabaseClient } from "@/lib/supabase-server";

import { PrintButton } from "./print-button";

export const metadata = { title: "Print your tickets", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/**
 * `/tickets/print` — "Download all tickets" from My tickets.
 *
 * Every ticket that is valid for entry and not yet past, one printed strip
 * per A4 page (the same `TicketPrintCard` the single-ticket Print uses).
 * The browser's print dialog also saves it as a PDF. Reads go through
 * v_my_tickets, which is RLS-scoped to the signed-in owner.
 */
export default async function PrintTicketsPage() {
  const supabase = await createServerSupabaseClient();
  const user = supabase ? (await supabase.auth.getUser()).data.user : null;
  if (!user) redirect("/login?next=/tickets/print");

  const [rows, holderName] = await Promise.all([getMyTickets(), getTicketHolderName()]);
  const printable = printableTicketRows(rows);
  const tickets = printable.map((row) => {
    const inOrder = printable.filter((other) => other.order_id === row.order_id);
    return mapTicketView(row, {
      holderName,
      totalInOrder: inOrder.length,
      position: inOrder.findIndex((other) => other.order_item_id === row.order_item_id) + 1,
    });
  });

  return (
    <main className="mx-auto flex w-full max-w-[860px] flex-col gap-5 px-4 py-6 print:max-w-none print:p-0">
      <style>{`@media print { @page { size: A4 portrait; margin: 10mm; } html, body { background: #fff !important; } }`}</style>

      <header className="flex flex-col gap-3 print:hidden">
        <Link href="/tickets" className="inline-flex items-center gap-1 self-start text-[13px] text-ink-3 hover:text-ink">
          <Icon name="chevL" size={14} /> My tickets
        </Link>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h1 className="text-h2">Print your tickets</h1>
            <p className="text-[13px] text-ink-3">
              {tickets.length === 0
                ? "You have no upcoming tickets that are valid for entry."
                : `${tickets.length} ${tickets.length === 1 ? "ticket" : "tickets"}, one per page. Choose “Save as PDF” in the print dialog to keep a file.`}
            </p>
          </div>
          <PrintButton disabled={tickets.length === 0} />
        </div>
      </header>

      <div className="flex flex-col items-center gap-6 overflow-x-auto print:gap-0 print:overflow-visible">
        {tickets.map((ticket) => (
          <div key={ticket.id} className="rounded-[var(--radius-lg)] border border-line shadow-[var(--shadow-card)] print:rounded-none print:border-0 print:shadow-none">
            <TicketPrintCard ticket={ticket} standalone />
          </div>
        ))}
      </div>
    </main>
  );
}
