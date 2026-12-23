import { z } from "zod"
import type { MarketingOptIn } from "@/lib/marketing-opt-in"
import { publicFormOriginSchema } from "@/lib/public-form-intake"

/**
 * Copy-and-paste form for the shop's own website. It follows the submission
 * contract in docs/architecture/PUBLIC_FORM_INTAKE.md: one submission id per
 * inquiry, reused unchanged until the outcome is known, no cookies, no
 * automatic retry. It asks for marketing consent only when given approved wording,
 * in a separate box that starts empty and is never required.
 *
 * The box people can't see is for bots: a filled one makes the inquiry invalid, and the server refuses it.
 *
 * Both inputs are validated before they reach the markup: an exact HTTPS
 * origin and a UUID cannot carry quotes, tags or script.
 */
const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)

export function publicFormInstallSnippet(input: { appOrigin: string; formId: string; optIn?: MarketingOptIn | null }): string | null {
  const origin = publicFormOriginSchema.safeParse(input.appOrigin)
  const formId = z.string().uuid().safeParse(input.formId)
  if (!origin.success || !formId.success) return null
  const id = `gradia-${formId.data}`
  const optIn = input.optIn && /^[a-z0-9-]{1,32}$/.test(input.optIn.version)
    ? `\n    <label style="display:flex;gap:8px;align-items:flex-start"><input type="checkbox" name="marketing_opt_in" value="${input.optIn.version}"> <span>${escapeHtml(input.optIn.text)}</span></label>`
    : ""
  return `<form id="${id}">
  <fieldset style="border:0;padding:0;margin:0;display:grid;gap:12px;max-width:480px">
    <label>Name <input name="display_name" maxlength="200" autocomplete="name"></label>
    <label>Phone <input name="phone" type="tel" minlength="5" maxlength="40" autocomplete="tel"></label>
    <label>Email <input name="email" type="email" maxlength="200" autocomplete="email"></label>
    <label>Vehicle <input name="vehicle_text" maxlength="200"></label>
    <label>Service <input name="service_text" maxlength="200"></label>
    <label>Message <textarea name="message" maxlength="4000" rows="4"></textarea></label>${optIn}
    <div aria-hidden="true" style="position:absolute;left:-9999px"><input name="gradia_check" tabindex="-1" autocomplete="off"></div>
  </fieldset>
  <button type="submit">Send inquiry</button>
  <p role="status" aria-live="polite"></p>
</form>
<script>
(function () {
  var form = document.getElementById("${id}");
  var fields = form.querySelector("fieldset");
  var button = form.querySelector("button");
  var note = form.querySelector("[role=status]");
  var pending = null;
  var busy = false;
  form.addEventListener("submit", function (event) {
    event.preventDefault();
    if (busy) return;
    if (!pending) {
      var inquiry = { submission_id: crypto.randomUUID() };
      new FormData(form).forEach(function (value, key) {
        if (String(value).trim()) inquiry[key] = String(value).trim();
      });
      if (!inquiry.phone && !inquiry.email) {
        note.textContent = "Add a phone number or an email so we can reply.";
        return;
      }
      pending = JSON.stringify(inquiry);
    }
    busy = true;
    fields.disabled = true;
    button.disabled = true;
    note.textContent = "Sending…";
    var stop = new AbortController();
    var timer = setTimeout(function () { stop.abort(); }, 20000);
    fetch("${origin.data}/api/intake/public-form/${formId.data}", {
      method: "POST", mode: "cors", credentials: "omit", redirect: "error", cache: "no-store",
      headers: { "Content-Type": "application/json" }, body: pending, signal: stop.signal
    }).then(function (response) {
      if (response.status !== 202) return response.status;
      return response.json().then(function (body) { return body && body.accepted === true ? 202 : 0; });
    }).catch(function () { return 0; }).then(function (status) {
      clearTimeout(timer);
      busy = false;
      if (status === 202) {
        pending = null;
        button.hidden = true;
        note.textContent = "Thanks. Your inquiry was received.";
        return;
      }
      button.disabled = false;
      if ([400, 403, 409, 413, 415].indexOf(status) !== -1) {
        pending = null;
        fields.disabled = false;
        note.textContent = "That didn't go through. Check your details, or contact us directly.";
        return;
      }
      button.textContent = "Try again";
      note.textContent = status === 429
        ? "We're getting a lot of inquiries. Wait a minute, then try again."
        : "We couldn't confirm that went through. Try again to resend the same inquiry.";
    });
  });
})();
</script>`
}
