import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  isLicensedCapacityError,
  licensedCapacityMessage,
  parseLicensedCapacity,
} from "@/lib/events/licensed-capacity";

describe("TICK-535 licensed capacity", () => {
  it("recognises the database refusal and names the capacity", () => {
    const error = { message: "licensed_capacity_exceeded", hint: "200" };
    expect(isLicensedCapacityError(error)).toBe(true);
    expect(licensedCapacityMessage(error)).toContain("licensed capacity of 200");
  });

  it("still explains the refusal when the hint is missing", () => {
    expect(licensedCapacityMessage({ message: "licensed_capacity_exceeded" })).toContain("licensed capacity");
  });

  it("ignores other errors", () => {
    expect(isLicensedCapacityError({ message: "duplicate key" })).toBe(false);
    expect(licensedCapacityMessage({ message: "duplicate key" })).toBeNull();
    expect(licensedCapacityMessage(null)).toBeNull();
  });

  it("parses the organiser's input", () => {
    expect(parseLicensedCapacity("")).toEqual({ ok: true, value: null });
    expect(parseLicensedCapacity(undefined)).toEqual({ ok: true, value: null });
    expect(parseLicensedCapacity("200")).toEqual({ ok: true, value: 200 });
    expect(parseLicensedCapacity(0).ok).toBe(false);
    expect(parseLicensedCapacity("12.5").ok).toBe(false);
    expect(parseLicensedCapacity("-3").ok).toBe(false);
  });

  it("is enforced in the database for every write path", () => {
    const sql = readFileSync("supabase/migrations/20261223150000_tick535_event_licensed_capacity.sql", "utf8");
    expect(sql).toMatch(/before insert or update of quota, event_id on public\.ticket_types/);
    expect(sql).toMatch(/before insert or update of licensed_capacity on public\.events/);
  });

  it("is asked for in the event venue step and saved by the venue API", () => {
    const step = readFileSync("components/event-wizard/steps/VenueStep.tsx", "utf8");
    const route = readFileSync("app/api/events/[eventId]/venue/route.ts", "utf8");
    expect(step).toContain("Licensed capacity for this event");
    expect(route).toContain("licensed_capacity");
  });
});
