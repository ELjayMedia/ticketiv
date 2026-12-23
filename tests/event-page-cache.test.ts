import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// TICK-536: the public event page is served from cache so buyers on weak
// data get it fast. Reading cookies, headers or the query string on the
// server would quietly turn it back into a page built on every visit.
const source = readFileSync(join(__dirname, "..", "app", "(focused)", "events", "[id]", "page.tsx"), "utf8");

describe("event page stays cacheable", () => {
  it("refreshes at most once a minute and builds pages on first visit", () => {
    expect(source).toMatch(/export const revalidate = 60;/);
    expect(source).toMatch(/export async function generateStaticParams\(\)/);
  });

  it("reads nothing request-specific on the server", () => {
    expect(source).not.toMatch(/searchParams/);
    expect(source).not.toMatch(/\bcookies\(\)/);
    expect(source).not.toMatch(/\bheaders\(\)/);
    expect(source).not.toMatch(/createServerSupabaseClient|createClient\(\)/);
  });
});
