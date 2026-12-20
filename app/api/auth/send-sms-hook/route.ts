import { NextResponse } from "next/server"

import { smsCodeMessage, verifySmsHookRequest } from "@/lib/auth/sms-hook"
import { sendSms } from "@/lib/notifications/channels/sms"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * POST /api/auth/send-sms-hook — Supabase Auth's "Send SMS" hook.
 *
 * Supabase calls this instead of its own SMS provider whenever Auth needs to
 * text a code: phone sign-up confirmation and the password-reset code (the
 * only two flows the app starts). The code goes out through the SMS provider
 * configured in super-admin Integrations. Set the hook's secret as
 * SUPABASE_SEND_SMS_HOOK_SECRET.
 */
export async function POST(request: Request) {
  const body = await request.text()
  const verified = verifySmsHookRequest(
    {
      id: request.headers.get("webhook-id"),
      timestamp: request.headers.get("webhook-timestamp"),
      signature: request.headers.get("webhook-signature"),
      body,
    },
    process.env.SUPABASE_SEND_SMS_HOOK_SECRET,
  )
  if (!verified) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  let payload: { user?: { phone?: string | null }; sms?: { otp?: string } }
  try {
    payload = JSON.parse(body)
  } catch {
    return hookError("Malformed hook payload", 400)
  }
  const phone = payload.user?.phone?.replace(/\D/g, "")
  const otp = payload.sms?.otp
  if (!phone || !otp) return hookError("Missing phone or code", 400)

  const result = await sendSms({ to: `+${phone}`, body: smsCodeMessage(otp) })
  if (result.status !== "sent") {
    console.error("[send-sms-hook] code not sent", { provider: result.provider, status: result.status })
    // Supabase shows the user that the code couldn't be sent.
    return hookError("The code could not be sent. Try again shortly.", 500)
  }
  return NextResponse.json({})
}

function hookError(message: string, status: number) {
  return NextResponse.json({ error: { http_code: status, message } }, { status })
}
