import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FanRefundRules } from "@/components/quiet/refund/fan-refund-rules";
import { FAN_REFUND_RULES } from "@/lib/fan-refund-rules";

describe("TICK-529 fan refund rules", () => {
  it("covers cancelled, postponed and no-show in that order", () => {
    expect(FAN_REFUND_RULES.map((r) => r.key)).toEqual(["cancelled", "postponed", "no_show"]);
  });

  it("states the decided outcome for each case", () => {
    const byKey = Object.fromEntries(FAN_REFUND_RULES.map((r) => [r.key, r.body]));
    expect(byKey.cancelled).toMatch(/full ticket price back/);
    expect(byKey.postponed).toMatch(/valid for the new date/);
    expect(byKey.postponed).toMatch(/ask for a refund/);
    expect(byKey.no_show).toMatch(/aren't refunded/);
  });

  it("renders every rule and links to the full policy", () => {
    const html = renderToStaticMarkup(createElement(FanRefundRules));
    for (const rule of FAN_REFUND_RULES) {
      expect(html).toContain(rule.title.replace(/'/g, "&#x27;"));
    }
    expect(html).toContain('href="/refund-policy"');
  });

  it("can hide the policy link", () => {
    const html = renderToStaticMarkup(createElement(FanRefundRules, { showPolicyLink: false }));
    expect(html).not.toContain("/refund-policy");
  });

  it("is shown on the event page FAQ and in the ticket's sheet", () => {
    const eventSections = readFileSync("components/quiet/screens/event-detail/event-sections.tsx", "utf8");
    const ticketView = readFileSync("components/quiet/screens/tickets/ticket-view.tsx", "utf8");
    expect(eventSections).toContain("<FanRefundRules");
    expect(ticketView).toContain("<FanRefundRules");
  });
});
