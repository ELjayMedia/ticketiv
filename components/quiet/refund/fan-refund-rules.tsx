import Link from "next/link";
import { FAN_REFUND_POLICY_HREF, FAN_REFUND_RULES } from "@/lib/fan-refund-rules";

/**
 * TICK-529: the fan refund rules (cancelled, postponed, no-show), shown on
 * every event page and on the ticket. Server-safe: no client hooks.
 */
export function FanRefundRules({
  className,
  showPolicyLink = true,
}: {
  className?: string;
  showPolicyLink?: boolean;
}) {
  return (
    <div className={className} data-testid="fan-refund-rules">
      <ul className="flex flex-col gap-2">
        {FAN_REFUND_RULES.map((rule) => (
          <li key={rule.key} className="text-[13px] leading-relaxed text-ink-2">
            <span className="font-semibold text-ink">{rule.title}:</span> {rule.body}
          </li>
        ))}
      </ul>
      {showPolicyLink && (
        <Link
          href={FAN_REFUND_POLICY_HREF}
          className="mt-2 inline-block text-[13px] font-semibold text-accent hover:underline"
        >
          Full refund policy
        </Link>
      )}
    </div>
  );
}
