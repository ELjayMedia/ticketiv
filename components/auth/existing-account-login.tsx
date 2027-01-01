import { LoginForm } from "@/components/auth/login-form"

interface ExistingAccountLoginProps {
  /** Same-site path to return to after login. */
  next?: string | null
  /** Start open, e.g. right after a Ticketiv password reset. */
  defaultOpen?: boolean
}

/**
 * The Ticketiv password form, folded under the ELJAY ID button (EID-33).
 * ELJAY ID gives people a separate account, so anyone who already has a
 * Ticketiv account needs this to reach their tickets and events.
 */
export function ExistingAccountLogin({ next, defaultOpen = false }: ExistingAccountLoginProps) {
  return (
    <details open={defaultOpen} className="mt-8 border-t border-line pt-6">
      <summary className="cursor-pointer text-[14px] font-semibold text-ink underline-offset-4 hover:underline">
        Log in with your existing Ticketiv account
      </summary>
      <div className="mt-6">
        <LoginForm next={next} />
      </div>
    </details>
  )
}
