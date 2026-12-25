# Ticketiv ↔ EljayTunes REST contract: UAT pilot

TICK-512, TICK-514, TICK-516, TICK-518, TICK-522. This is a read-only first slice, not artist self-service or a cross-site playback entitlement.

| Direction | Existing EljayTunes route | Ticketiv projection |
| --- | --- | --- |
| EljayTunes → Ticketiv | GET /api/v1/artists/{id}?loader=artistPage&tab=about | artist.id, name, disabled, profile.description. Exclude everything else. |
| EljayTunes → Ticketiv | GET /api/v1/artists/{id}/albums?viewMode=grid&page=1 | pagination.data release id, name and past/current release date. Display up to five links to EljayTunes. |

| Ticketiv → EljayTunes | GET /api/v1/integrations/eljaytunes/artists/{id}/shows (Ticketiv UAT) | Bounded `shows` with title, next start, and UAT ticket URL. Unknown mapping returns 404; unavailable data returns 503. No EljayTunes UI wired yet. |

Source inspected: EljayTunes routes/api.php, ArtistController, ArtistLoader, ArtistAlbumsController, PaginateAlbums, and BuildsPaginatedApiResources at 756a622fb9c7d68e635ad0b4511c0b94dfca9120. The API uses optional Sanctum authentication plus access policies; this client makes anonymous JSON requests and falls back on a policy denial. No authenticated live endpoint was assumed or configured. The album query uses releasedOnly; the client also excludes undated and future entries. The artist endpoint returns more than the pilot needs and can invoke Spotify refresh for configured external artists; keep the pilot to an approved locally managed artist and switch to a narrow public resource first if load or policy requires it.

## UAT only

- Default off. Confirm the artist/manager has approved the bio and release links, verify the EljayTunes ID and existing Ticketiv artist UUID independently, and set the server-only ELJAYTUNES_UAT_ARTIST_MAP to a JSON object of Ticketiv UUID → numeric EljayTunes ID. Do not match by display name. DEPLOYMENT_ENV must be uat. No database change or credential sharing.
- Confirm local bio wins; use an empty local bio for the source-attribution case. Links use EljayTunes’ public site; open one and verify it points to the right release. Verify unmatched/disabled artist, empty releases, API 403/404/429/500 or timeout, and unchanged booking and checkout. No caching of public content in this slice; 1.2 second shared deadline. Remove the map to disable.
- This integration PR contains no new migrations. The UAT branch still requires its independently reviewed schema rollout before a live UAT deployment.

## Next

Replace the operator-reviewed pilot map with a verified link/request/unlink and audit workflow (TICK-514). Confirm artwork and attribution rights before showing imported images. Track and player APIs exist, but do not treat source URLs or embed routes as cross-site playback permission: document provider entitlement, region/availability, withdrawal, embed origin and failure behavior before in-page playback (TICK-520). Then add event lineup controls (TICK-521) and consume the UAT Ticketiv upcoming shows REST route from the EljayTunes artist page (TICK-522), followed by end-to-end verification (TICK-523). No raw audio URLs, rehosting, direct database access or buyer data sharing.
