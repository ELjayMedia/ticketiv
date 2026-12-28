import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { SeriesEventRow } from "./series-event-row"
import type { SeriesDetailEvent } from "@/lib/data/public/series"

const event: SeriesDetailEvent = {
  id: "series-test",
  slug: "series-test",
  title: "Series test event",
  starts_at: null,
  ends_at: null,
  status: "published",
  cover_image_url: null,
  city: null,
  event_format: "single_day",
  venue: null,
  min_price_cents: 10000,
  currency: "SZL",
}

function row(overrides: Partial<SeriesDetailEvent> = {}, past = false) {
  return renderToStaticMarkup(createElement(SeriesEventRow, {
    event: { ...event, ...overrides },
    past,
  }))
}

describe("SeriesEventRow prices", () => {
  it("shows the face-value starting price in minor units, without inflating it", () => {
    expect(row()).toContain("From E100</p>")
    expect(row({ min_price_cents: 9950, currency: "ZAR" })).toContain("From R99.50</p>")
  })

  it("labels zero-priced events Free and hides absent and past prices", () => {
    expect(row({ min_price_cents: 0 })).toContain("Free</p>")
    expect(row({ min_price_cents: null })).not.toContain("From ")
    expect(row({}, true)).not.toContain("From ")
  })
})
