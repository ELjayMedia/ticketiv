/**
 * TICK-535: the database refuses ticket quantities that add up to more than
 * the event's licensed capacity (app.enforce_event_licensed_capacity). These
 * helpers turn that refusal into words an organiser can act on.
 */

interface DbError {
  message?: string | null;
  details?: string | null;
  hint?: string | null;
}

export function isLicensedCapacityError(error: DbError | null | undefined): boolean {
  return Boolean(error?.message && error.message.includes("licensed_capacity_exceeded"));
}

export function licensedCapacityMessage(error: DbError | null | undefined): string | null {
  if (!isLicensedCapacityError(error)) return null;
  const capacity = Number.parseInt(String(error?.hint ?? ""), 10);
  return Number.isFinite(capacity)
    ? `That would take ticket quantities above the venue's licensed capacity of ${capacity.toLocaleString("en-SZ")}. Lower a ticket quantity or update the licensed capacity.`
    : "That would take ticket quantities above the venue's licensed capacity. Lower a ticket quantity or update the licensed capacity.";
}

/** Blank means "not set"; otherwise a whole number of 1 or more. */
export function parseLicensedCapacity(value: unknown): { ok: true; value: number | null } | { ok: false; error: string } {
  if (value === undefined || value === null || value === "") return { ok: true, value: null };
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return { ok: false, error: "Licensed capacity must be a whole number of 1 or more" };
  }
  return { ok: true, value: parsed };
}
