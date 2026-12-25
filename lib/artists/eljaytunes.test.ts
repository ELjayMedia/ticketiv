import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getEljayTunesArtist, getPilotTicketivArtistId } from "@/lib/artists/eljaytunes"

const uuid = "00000000-0000-4000-8000-000000000610"
const second = "00000000-0000-4000-8000-000000000611"
const artist = { id: 7, name: "Pilot artist", disabled: 0, profile: { description: "<p>A public biography.</p>" } }
const release = { id: 19, name: "Pilot single", release_date: "2025-01-01", src: "ignored" }
const fetcher = vi.fn<typeof fetch>()

function reply(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } })
}

beforeEach(() => {
  vi.stubEnv("DEPLOYMENT_ENV", "uat")
  vi.stubEnv("ELJAYTUNES_UAT_ARTIST_MAP", JSON.stringify({ [uuid]: 7 }))
  vi.stubGlobal("fetch", fetcher)
  fetcher.mockReset()
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe("EljayTunes UAT REST client", () => {
  it("returns only safe fields and published release links from two existing REST routes", async () => {
    fetcher.mockResolvedValueOnce(reply({ artist, top_tracks: [{ src: "ignored" }] }))
    fetcher.mockResolvedValueOnce(reply({ pagination: { data: [
      release,
      { ...release, id: 20, release_date: "2099-01-01" },
      { ...release, id: 21, release_date: null },
      release,
    ] } }))
    expect(await getEljayTunesArtist(uuid)).toEqual({
      href: "https://eljaytunes.com/artist/7",
      bio: "A public biography.",
      releases: [{ id: 19, title: "Pilot single", href: "https://eljaytunes.com/album/19/pilot-artist/pilot-single" }],
    })
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      "https://eljaytunes.com/api/v1/artists/7?loader=artistPage&tab=about",
      "https://eljaytunes.com/api/v1/artists/7/albums?viewMode=grid&page=1",
    ])
    expect(fetcher.mock.calls[0][1]).toMatchObject({
      method: "GET", redirect: "error", cache: "no-store", headers: { Accept: "application/json" },
    })
  })

  it("makes no requests outside UAT", async () => {
    vi.stubEnv("DEPLOYMENT_ENV", "production")
    expect(await getEljayTunesArtist(uuid)).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it("makes no requests for unmapped or ambiguous identities", async () => {
    expect(await getEljayTunesArtist(second)).toBeNull()
    vi.stubEnv("ELJAYTUNES_UAT_ARTIST_MAP", JSON.stringify({ [uuid]: 7, [second]: 7 }))
    expect(await getEljayTunesArtist(uuid)).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it("resolves the reverse link only for one exact, valid pilot artist", () => {
    expect(getPilotTicketivArtistId("7")).toBe(uuid)
    expect(getPilotTicketivArtistId("07")).toBeNull()
    expect(getPilotTicketivArtistId("8")).toBeNull()
    vi.stubEnv("ELJAYTUNES_UAT_ARTIST_MAP", JSON.stringify({ [uuid]: 7, [second]: 7 }))
    expect(getPilotTicketivArtistId("7")).toBeNull()
    vi.stubEnv("DEPLOYMENT_ENV", "production")
    expect(getPilotTicketivArtistId("7")).toBeNull()
  })

  it("makes no requests on malformed config", async () => {
    vi.stubEnv("ELJAYTUNES_UAT_ARTIST_MAP", "{")
    expect(await getEljayTunesArtist(uuid)).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([{ ...artist, disabled: 1 }, { ...artist, id: 9 }])("rejects disabled or mismatched artists", async (candidate) => {
    fetcher.mockResolvedValueOnce(reply({ artist: candidate }))
    fetcher.mockResolvedValueOnce(reply({ pagination: { data: [release] } }))
    expect(await getEljayTunesArtist(uuid)).toBeNull()
  })

  it("keeps the biography when the catalog is unavailable", async () => {
    fetcher.mockResolvedValueOnce(reply({ artist }))
    fetcher.mockResolvedValueOnce(reply({}, 503))
    expect(await getEljayTunesArtist(uuid)).toMatchObject({ bio: "A public biography.", releases: [] })
  })

  it("falls back to no enrichment on provider failure or non-JSON response", async () => {
    fetcher.mockRejectedValueOnce(new Error("network unavailable"))
    fetcher.mockResolvedValueOnce(reply({ pagination: { data: [release] } }))
    expect(await getEljayTunesArtist(uuid)).toBeNull()
    fetcher.mockResolvedValueOnce(new Response("<html>login</html>"))
    fetcher.mockResolvedValueOnce(reply({ pagination: { data: [release] } }))
    expect(await getEljayTunesArtist(uuid)).toBeNull()
  })
})
