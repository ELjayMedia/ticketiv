import "server-only"

const ORIGIN = "https://eljaytunes.com"
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_RELEASES = 5

export interface EljayTunesRelease {
  id: number
  title: string
  href: string
}

export interface EljayTunesArtist {
  href: string
  bio: string | null
  releases: EljayTunesRelease[]
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function positiveId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
}

function plainText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null
  // Display as React text only. Do not inherit provider markup or links.
  return value.slice(0, max * 3)
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max) || null
}

function pathSlug(text: string, fallback: string): string {
  return text.normalize("NFKD").toLowerCase().replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || fallback
}

function pilotMapping(): Record<string, unknown> | null {
  // Operator-reviewed pilot only; never sourced from a public profile field.
  if (process.env.DEPLOYMENT_ENV !== "uat") return null
  const configured = process.env.ELJAYTUNES_UAT_ARTIST_MAP
  if (!configured || configured.length > 4096) return null
  try {
    return record(JSON.parse(configured))
  } catch {
    return null
  }
}

function configuredArtist(ticketivArtistId: string): number | null {
  if (!UUID.test(ticketivArtistId)) return null
  const mapping = pilotMapping()
  if (!mapping) return null
  const id = mapping[ticketivArtistId.toLowerCase()]
  // Decline ambiguous configuration instead of showing the same artist on two profiles.
  return positiveId(id) && Object.values(mapping).filter((value) => value === id).length === 1 ? id : null
}

export function getPilotTicketivArtistId(externalId: string): string | null {
  if (!/^[1-9][0-9]{0,15}$/.test(externalId)) return null
  const id = Number(externalId)
  if (!positiveId(id)) return null
  const mapping = pilotMapping()
  const matches = Object.entries(mapping ?? {}).filter(([, value]) => value === id)
  if (matches.length !== 1) return null
  const key = matches[0][0]
  return UUID.test(key) && key === key.toLowerCase() ? key : null
}

async function getJson(path: string, signal: AbortSignal): Promise<unknown> {
  try {
    const response = await fetch(new URL(path, ORIGIN), {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal,
    })
    if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) return null
    return await response.json()
  } catch {
    return null
  }
}

export async function getEljayTunesArtist(ticketivArtistId: string): Promise<EljayTunesArtist | null> {
  const id = configuredArtist(ticketivArtistId)
  if (id === null) return null
  const deadline = AbortSignal.timeout(1200)
  const [artistJson, albumsJson] = await Promise.all([
    getJson(`/api/v1/artists/${id}?loader=artistPage&tab=about`, deadline),
    getJson(`/api/v1/artists/${id}/albums?viewMode=grid&page=1`, deadline),
  ])
  const artist = record(record(artistJson)?.artist)
  if (!artist || artist.id !== id) return null
  const disabled = artist.disabled
  if (disabled !== false && disabled !== 0 && disabled !== "0") return null
  const name = plainText(artist.name, 120)
  if (!name) return null
  const rows = record(record(albumsJson)?.pagination)?.data
  const releases: EljayTunesRelease[] = []
  const seen = new Set<number>()
  if (Array.isArray(rows)) {
    for (const value of rows.slice(0, 25)) {
      const row = record(value)
      if (!row || !positiveId(row.id) || seen.has(row.id)) continue
      const releaseDate = typeof row.release_date === "string" ? Date.parse(row.release_date) : NaN
      if (!Number.isFinite(releaseDate) || releaseDate > Date.now()) continue
      const title = plainText(row.name, 120)
      if (!title) continue
      seen.add(row.id)
      releases.push({
        id: row.id,
        title,
        href: `${ORIGIN}/album/${row.id}/${pathSlug(name, "artist")}/${pathSlug(title, "release")}`,
      })
      if (releases.length === MAX_RELEASES) break
    }
  }
  return {
    href: `${ORIGIN}/artist/${id}`,
    bio: plainText(record(artist.profile)?.description, 1000),
    releases,
  }
}
