export default function FinanceLoading() {
  return (
    <div role="status" className="container mx-auto space-y-6 p-6">
      <p className="text-sm text-ink-2">Loading finance details…</p>
      <div aria-hidden="true" className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {[1, 2, 3, 4].map((key) => (
          <div key={key} className="h-28 rounded-[var(--radius)] border border-line bg-surface motion-safe:animate-pulse" />
        ))}
      </div>
    </div>
  )
}
