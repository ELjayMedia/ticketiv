import Link from "next/link";

import { DesktopNav } from "@/components/quiet/shell/desktop-nav";
import { MobileTabBar } from "@/components/quiet/shell/mobile-shell";
import { SupportChatBubble } from "@/components/quiet/screens/support/support-chat-bubble";
import { AccountDesktopLayout } from "@/components/quiet/shell/account-nav";
import type { UserContext } from "@/lib/data/identity/contexts";

const FOOTER_LINKS = [
  { href: "/help", label: "Help" },
  { href: "/support", label: "Support" },
  { href: "/refund-policy", label: "Refund policy" },
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
  { href: "/data-deletion", label: "Data deletion" },
] as const;

interface ConsumerFrameProps {
  children: React.ReactNode;
  signedIn?: boolean;
  displayName?: string;
  avatarUrl?: string;
  contexts?: UserContext[];
  activeContextKey?: string | null;
  desktopNav?: React.ReactNode;
}

/** Shared responsive shell for cached public discovery and consumer routes. */
export function ConsumerFrame({
  children,
  signedIn = false,
  displayName,
  avatarUrl,
  contexts = [],
  activeContextKey = null,
  desktopNav,
}: ConsumerFrameProps) {
  return (
    <div className="flex min-h-dvh flex-col">
      {/* Sticky so desktop pages always keep their way around. */}
      <div className="sticky top-0 z-40 hidden md:block">
        {desktopNav ?? (
          <DesktopNav
            signedIn={signedIn}
            displayName={displayName}
            avatarUrl={avatarUrl}
            contexts={contexts}
            activeContextKey={activeContextKey}
          />
        )}
      </div>

      <main className="flex-1 pb-20 md:pb-12">
        <AccountDesktopLayout>{children}</AccountDesktopLayout>
      </main>

      <footer className="border-t border-line bg-surface">
        <div className="page-frame flex flex-col gap-4 py-6 pb-28 md:flex-row md:items-center md:justify-between md:pb-6">
          <div>
            <p className="text-[13px] font-semibold text-ink">Ticketiv</p>
            <p className="mt-1 text-[12px] text-ink-3">
              Discover, book and manage tickets across Southern Africa.
            </p>
          </div>
          <nav
            aria-label="Legal and support"
            className="flex flex-wrap gap-x-4 gap-y-2 text-[12px] text-ink-3"
          >
            {FOOTER_LINKS.map((link) => (
              <Link key={link.href} href={link.href} className="hover:text-ink">
                {link.label}
              </Link>
            ))}
          </nav>
        </div>
      </footer>

      <div className="block md:hidden">
        <MobileTabBar />
      </div>
      <SupportChatBubble />
    </div>
  );
}
