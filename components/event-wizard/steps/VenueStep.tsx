"use client"

import { useEffect, useMemo, useState } from "react"
import { Button } from "@/components/quiet/ui/button";
import { Input } from "@/components/quiet/ui/form";
import { Icon } from "@/components/quiet/ui/icon"


export function VenueStep({ eventId, onSaving }: { eventId: string; onSaving: () => void }) {
  const [venueId, setVenueId] = useState("")
  const [venueName, setVenueName] = useState("")
  const [city, setCity] = useState("")
  const [address, setAddress] = useState("")
  const [capacity, setCapacity] = useState("")
  // TICK-535: the venue's licensed capacity for this event; ticket quantities can't add up to more.
  const [licensedCapacity, setLicensedCapacity] = useState("")
  const [venues, setVenues] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [searching, setSearching] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")

  useEffect(() => {
    loadVenueData()
  }, [eventId])

  useEffect(() => {
    const query = venueName.trim()
    const timeout = window.setTimeout(() => {
      searchVenues(query)
    }, 250)
    return () => window.clearTimeout(timeout)
  }, [venueName])

  const selectedVenue = useMemo(() => venues.find((venue) => venue.id === venueId), [venues, venueId])
  const showSuggestions = !venueId && venues.length > 0

  async function loadVenueData() {
    setLoading(true)
    setError("")
    try {
      const response = await fetch(`/api/events/${eventId}/venue`, { cache: "no-store" })
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error || "Failed to load venues")

      setVenues(payload.venues ?? [])
      if (payload.currentVenue) selectVenue(payload.currentVenue, payload.venues ?? [])
      setLicensedCapacity(payload.licensedCapacity == null ? "" : String(payload.licensedCapacity))
    } catch (err: any) {
      console.error("[v0] Error loading venue data:", err)
      setError(err?.message || "Failed to load venue data")
    } finally {
      setLoading(false)
    }
  }

  async function searchVenues(query: string) {
    if (loading) return
    try {
      setSearching(true)
      const url = query ? `/api/events/${eventId}/venue?q=${encodeURIComponent(query)}` : `/api/events/${eventId}/venue`
      const response = await fetch(url, { cache: "no-store" })
      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error || "Failed to search venues")
      setVenues(payload.venues ?? [])
    } catch (err: any) {
      console.error("[v0] Error searching venues:", err)
    } finally {
      setSearching(false)
    }
  }

  function selectVenue(venue: any, venueList = venues) {
    setVenueId(venue.id)
    setVenueName(venue.name ?? "")
    setCity(venue.city ?? "")
    setAddress(venue.address ?? "")
    setCapacity(venue.capacity == null ? "" : String(venue.capacity))
    if (!venueList.some((item) => item.id === venue.id)) setVenues([venue, ...venueList])
  }

  function resetVenue() {
    setVenueId("")
    setVenueName("")
    setCity("")
    setAddress("")
    setCapacity("")
  }

  async function saveVenue() {
    if (!venueId && !venueName.trim()) {
      setError("Enter a venue name or select an existing venue")
      return
    }

    try {
      setSaving(true)
      setError("")
      onSaving()

      const response = await fetch(`/api/events/${eventId}/venue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          venueId
            ? { venue_id: venueId, licensed_capacity: licensedCapacity.trim() }
            : { name: venueName, city, address, capacity, tz: "Africa/Mbabane", licensed_capacity: licensedCapacity.trim() },
        ),
      })

      const payload = await response.json()
      if (!response.ok) throw new Error(payload.error || "Failed to save venue")
      selectVenue(payload.venue)
      await loadVenueData()
    } catch (err: any) {
      console.error("[v0] Error saving venue:", err)
      setError(err?.message || "Failed to save venue")
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <div className="p-2 text-sm text-ink-3">Loading venues…</div>

  return (
    <div className="space-y-5">
      <div className="rounded-lg border bg-surface-2/30 p-4">
        <div className="flex gap-3">
          <Icon name="building" className="mt-0.5 h-5 w-5 text-ink-3" />
          <div>
            <h3 className="font-medium">Reusable venue setup</h3>
            <p className="mt-1 text-sm text-ink-3">Type a venue name to search existing venues. Select a match to reuse it, or keep typing and add city, address and capacity to create a reusable venue safely.</p>
            <p className="mt-1 text-sm text-ink-3">
              Still looking for a place?{" "}
              <a href="/venues" target="_blank" rel="noopener noreferrer" className="font-medium text-accent hover:underline">
                Browse venues
              </a>{" "}
              and send a booking request. The venue replies in Bookings.
            </p>
          </div>
        </div>
      </div>

      {selectedVenue && (
        <div className="rounded-lg border border-accent/30 bg-accent/5 p-3 text-sm">
          <div className="flex items-start gap-2">
            <Icon name="checkCircle" className="mt-0.5 h-4 w-4 text-accent" />
            <div>
              <p className="font-medium">Selected existing venue</p>
              <p className="text-ink-3">{selectedVenue.name} {[selectedVenue.city, selectedVenue.address].filter(Boolean).join(" • ")}</p>
              {selectedVenue.verification_status === "verified" && selectedVenue.slug ? (
                <p className="mt-1 text-ink-3">
                  This venue manages its bookings on Ticketiv, and your published event will show on its calendar. Haven&apos;t agreed the date with them yet?{" "}
                  <a href={`/venues/${selectedVenue.slug}#request-booking`} target="_blank" rel="noopener noreferrer" className="font-medium text-accent hover:underline">
                    Send a booking request
                  </a>
                </p>
              ) : null}
            </div>
          </div>
        </div>
      )}

      <div className="space-y-2">
        <label className="text-sm font-medium">Venue name *</label>
        <div className="relative">
          <Icon name="search" className="absolute left-3 top-3 h-4 w-4 text-ink-3" />
          <Input
            value={venueName}
            onChange={(e) => {
              setVenueName(e.target.value)
              setVenueId("")
            }}
            placeholder="Start typing, e.g. Mavuso Trade Centre"
            className="pl-9"
            disabled={saving}
          />
        </div>
        {searching && <p className="text-xs text-ink-3">Searching venues…</p>}
      </div>

      {showSuggestions && (
        <div className="space-y-2">
          <p className="text-xs font-medium text-ink-3">Suggested existing venues</p>
          <div className="max-h-56 space-y-2 overflow-y-auto rounded-lg border bg-surface p-2">
            {venues.map((venue) => (
              <button key={venue.id} type="button" onClick={() => selectVenue(venue)} className="w-full rounded-md p-3 text-left text-sm transition hover:bg-surface-2">
                <span className="flex items-center gap-2 font-medium">
                  <Icon name="pin" className="h-4 w-4 text-ink-3" />
                  {venue.name}
                  {venue.verification_status === "verified" ? (
                    <span className="inline-flex items-center gap-1 text-xs font-normal text-success">
                      <Icon name="checkCircle" size={11} /> Verified venue
                    </span>
                  ) : null}
                </span>
                <span className="mt-1 block pl-6 text-xs text-ink-3">{[venue.city, venue.address, venue.capacity ? `${venue.capacity} capacity` : null].filter(Boolean).join(" • ") || "No location details yet"}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {!venueId && venueName.trim() && (
        <div className="rounded-lg border border-dashed p-3 text-sm text-ink-3">
          <div className="flex gap-2"><Icon name="plus" className="mt-0.5 h-4 w-4" /><span>“{venueName.trim()}” will be created or safely reused if the same venue and city already exist.</span></div>
        </div>
      )}

      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-2">
          <label className="text-sm font-medium">City</label>
          <Input value={city} onChange={(e) => setCity(e.target.value)} placeholder="e.g. Manzini" disabled={saving || Boolean(venueId)} />
        </div>
        <div className="space-y-2">
          <label className="text-sm font-medium">Capacity</label>
          <Input value={capacity} onChange={(e) => setCapacity(e.target.value)} type="number" min="0" placeholder="e.g. 5000" disabled={saving || Boolean(venueId)} />
        </div>
      </div>

      <div className="space-y-2">
        <label className="text-sm font-medium" htmlFor="licensed-capacity">Licensed capacity for this event</label>
        <Input
          id="licensed-capacity"
          value={licensedCapacity}
          onChange={(e) => setLicensedCapacity(e.target.value)}
          type="number"
          min="1"
          placeholder={capacity ? `e.g. ${capacity}` : "e.g. 200"}
          disabled={saving}
        />
        <p className="text-xs text-ink-3">The most people the venue is licensed to hold. All ticket types together, free tickets included, can't sell more than this.</p>
      </div>

      <div className="space-y-2">
        <label className="text-sm font-medium">Address</label>
        <Input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Street address or area" disabled={saving || Boolean(venueId)} />
      </div>

      {venueId && (
        <Button variant="outline" onClick={resetVenue} className="w-full gap-2" disabled={saving}>
          <Icon name="refresh" className="h-4 w-4" /> Use a different venue
        </Button>
      )}

      {error && <p className="text-sm text-danger">{error}</p>}

      <Button variant="accent" onClick={saveVenue} disabled={saving || (!venueId && !venueName.trim())} className="w-full">
        {saving ? "Saving venue…" : venueId ? "Use selected venue" : "Create / reuse venue"}
      </Button>
    </div>
  )
}
