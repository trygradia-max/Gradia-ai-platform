"use server"
import { randomUUID } from "node:crypto"
import { revalidatePath } from "next/cache"
import { z } from "zod"
import { POST as submitPublicForm } from "@/app/api/intake/public-form/[formId]/route"
import { publicFormOriginSchema } from "@/lib/public-form-intake"
import { createClient } from "@/lib/supabase/server"

const ids = z.object({ shopId: z.string().uuid(), formId: z.string().uuid() }).strict()
const removal = z.object({ shopId: z.string().uuid(), testId: z.string().uuid() }).strict()
const started = z.object({ id: z.string().uuid(), form_id: z.string().uuid(), allowed_origin: publicFormOriginSchema })
const evidence = z.array(z.object({
  form_id: z.string().uuid(), last_inquiry_at: z.string().nullable(),
  last_test_passed_at: z.string().nullable(), open_test_id: z.string().uuid().nullable(),
}))
export type PublicFormEvidence = z.infer<typeof evidence>[number]
export type PublicFormEvidenceResult = { ok: true; evidence: PublicFormEvidence[] } | { ok: false }

/** Reserved domain, no phone: nothing here can ever be contacted. */
const SYNTHETIC_INQUIRY = {
  display_name: "Gradia test inquiry (synthetic)",
  email: "gradia-intake-test@example.com",
  message: "Synthetic test from Settings. Not a customer. Remove it from Settings when you are done.",
}

// Session-only RPCs enforce the current active owner; no service-role fallback.
export async function listPublicIntakeEvidence(shopId: string): Promise<PublicFormEvidenceResult> {
  if (!z.string().uuid().safeParse(shopId).success) return { ok: false }
  try {
    const db = await createClient()
    const result = await db.rpc("public_intake_form_evidence", { p_shop: shopId })
    const parsed = result.error ? null : evidence.safeParse(result.data)
    return parsed?.success ? { ok: true, evidence: parsed.data } : { ok: false }
  } catch { return { ok: false } }
}

/**
 * Sends one registered synthetic inquiry through the same handler a visitor's
 * browser reaches, then reads back what intake stored. It proves Gradia's side
 * only: the form on the shop's website, its network path and CORS in a real
 * browser still need one inquiry sent from the site itself.
 */
export async function runPublicIntakeTest(input: unknown): Promise<{ ok: boolean; message: string }> {
  const parsed = ids.safeParse(input)
  if (!parsed.success) return { ok: false, message: "Choose a form to test." }
  const { shopId, formId } = parsed.data
  const testId = randomUUID()
  try {
    const db = await createClient()
    const start = await db.rpc("start_public_intake_test", { p_shop: shopId, p_form: formId, p_test: testId })
    if (start.error) {
      return { ok: false, message: ({
        PT409: "Remove the current test inquiry before sending another.",
        PT429: "Test limit reached for today. Try again tomorrow.",
        "22023": "Enable the form before testing it.",
      } as Record<string, string>)[start.error.code] ?? "The test could not be started. Refresh and try again." }
    }
    const registered = started.safeParse(start.data)
    if (!registered.success || registered.data.id !== testId || registered.data.form_id !== formId) {
      return { ok: false, message: "The test could not be confirmed. Refresh before trying again." }
    }
    const origin = registered.data.allowed_origin
    const response = await submitPublicForm(
      new Request(`${origin}/api/intake/public-form/${formId}`, {
        method: "POST", headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ submission_id: testId, ...SYNTHETIC_INQUIRY }),
      }),
      { params: Promise.resolve({ formId }) },
    )
    const confirmed = await db.rpc("confirm_public_intake_test", { p_shop: shopId, p_test: testId })
    revalidatePath("/settings"); revalidatePath("/intake"); revalidatePath("/dashboard")
    if (response.status === 202 && !confirmed.error && confirmed.data?.passed === true) {
      return { ok: true, message: "Test inquiry received and waiting in intake review. Remove it when you are done." }
    }
    return { ok: false, message: "The test inquiry did not reach intake review. Remove the test, then try again." }
  } catch { return { ok: false, message: "The result is uncertain. Refresh before trying again." } }
}

export async function removePublicIntakeTest(input: unknown): Promise<{ ok: boolean; message: string }> {
  const parsed = removal.safeParse(input)
  if (!parsed.success) return { ok: false, message: "Choose a test to remove." }
  try {
    const db = await createClient()
    const result = await db.rpc("remove_public_intake_test", { p_shop: parsed.data.shopId, p_test: parsed.data.testId })
    if (result.error || typeof result.data?.removed !== "number") {
      return { ok: false, message: "The test could not be removed. Refresh and try again." }
    }
    revalidatePath("/settings"); revalidatePath("/intake"); revalidatePath("/dashboard")
    return { ok: true, message: "Test inquiry removed." }
  } catch { return { ok: false, message: "The result is uncertain. Refresh before trying again." } }
}
