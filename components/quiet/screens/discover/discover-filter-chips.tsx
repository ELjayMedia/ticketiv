import Link from "next/link"
import { Icon } from "@/components/quiet/ui/icon"

const CATEGORY_LINKS = [
  { label: "Music", value: "Music" },
  { label: "Sports", value: "Sports" },
  { label: "Comedy", value: "Comedy" },
  { label: "Arts", value: "Arts" },
  { label: "Food", value: "Food" },
  { label: "Family", value: "Family" },
  { label: "Business", value: "Business" },
] as const

const WHEN_LINKS = [
  { label: "Tonight", value: "tonight" },
  { label: "This weekend", value: "weekend" },
  { label: "This week", value: "week" },
  { label: "Past events", value: "past" },
] as const

const linkClass = "inline-flex items-center gap-1.5 rounded-full border border-line-2 bg-surface px-3 py-2 text-xs font-semibold text-ink hover:bg-bg"

/** One quiet entry point. Existing quick routes remain available without JS. */
export function DiscoverFilterChips() {
  return (
    <div className="flex flex-wrap items-start gap-2">
      <Link href="/search?when=upcoming" className={linkClass}>Upcoming</Link>
      <details className="min-w-0 flex-1">
        <summary className={linkClass + " cursor-pointer list-none [&::-webkit-details-marker]:hidden"}>
          <Icon name="filter" size={14} /> Filters <Icon name="chevD" size={12} />
        </summary>
        <div className="mt-2 flex flex-col gap-3 rounded-[var(--radius-md)] border border-line bg-surface p-3">
          <div>
            <p className="mb-1.5 text-label">When</p>
            <div className="flex flex-wrap gap-1.5">
              {WHEN_LINKS.map(({ label, value }) => (
                <Link key={value} href={value === "past" ? "/search?past=1" : `/search?when=${value}`} className={linkClass}>{label}</Link>
              ))}
            </div>
          </div>
          <div>
            <p className="mb-1.5 text-label">Category</p>
            <div className="flex flex-wrap gap-1.5">
              {CATEGORY_LINKS.map(({ label, value }) => (
                <Link key={value} href={`/search?category=${encodeURIComponent(value)}`} className={linkClass}>{label}</Link>
              ))}
              <Link href="/search?onlyFree=1" className={linkClass}>Free</Link>
            </div>
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs font-semibold text-accent">
            <Link href="/search?filters=1">All search filters</Link>
            <Link href="/artists">Artists</Link>
            <Link href="/venues">Venues</Link>
            <Link href="/calendar">My calendar</Link>
          </div>
        </div>
      </details>
    </div>
  )
}
