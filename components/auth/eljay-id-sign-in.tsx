import { eljayIdSignInAction } from "@/app/(auth)/eljay-id-actions"
import { AuthAlert } from "@/components/auth/auth-ui"
import { Button } from "@/components/quiet/ui/button"
import { Icon } from "@/components/quiet/ui/icon"

interface EljayIdSignInProps {
  mode: "login" | "signup"
  /** Same-site path to return to after sign-in. */
  next?: string | null
  /** Error or notice to show above the button. */
  error?: string | null
  notice?: string | null
}

/**
 * "Continue with ELJAY ID" (EID-33). ELJAY ID shows the Ticketiv-styled
 * sign-in, sign-up and forgotten-password pages, so this is the whole form.
 */
export function EljayIdSignIn({ mode, next, error, notice }: EljayIdSignInProps) {
  return (
    <div className="flex flex-col gap-5">
      {notice && <AuthAlert tone="info">{notice}</AuthAlert>}
      {error && <AuthAlert tone="error">{error}</AuthAlert>}
      <form action={eljayIdSignInAction}>
        {next && <input type="hidden" name="next" value={next} />}
        <Button type="submit" variant="primary" size="md" block>
          {mode === "signup" ? "Create your account with ELJAY ID" : "Continue with ELJAY ID"}
          <Icon name="arrowR" size={14} />
        </Button>
      </form>
      <p className="text-[12px] leading-5 text-ink-3">
        ELJAY ID is one EljayMedia account for Ticketiv, EljayTunes and NewsOnAfrica. Use your cellphone number or
        email and a password, or Google or Facebook.
      </p>
    </div>
  )
}
