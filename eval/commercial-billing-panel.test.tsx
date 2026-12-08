// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  COMMERCIAL_CATALOG_VERSION,
  COMMERCIAL_PLAN_KEY,
  type CommercialBillingDto,
  type CommercialBillingState,
  type CommercialBlockingReason,
} from "@/lib/commercial-billing"

const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }))
const actions = vi.hoisted(() => ({
  requestFounderPilotCheckoutAction: vi.fn(),
  openCommercialBillingPortalAction: vi.fn(),
  getCommercialBillingState: vi.fn(),
}))
const redirect = vi.hoisted(() => ({ assignLocation: vi.fn() }))
vi.mock("next/navigation", () => ({ useRouter: () => nav }))
vi.mock("@/app/actions/commercial-billing", () => actions)
vi.mock("@/lib/browser-redirect", () => redirect)

import { CommercialBillingPanel } from "@/components/gradia/commercial-billing-panel"
import { STRINGS } from "@/lib/strings"

const s = STRINGS.pages.billing
const CHECKOUT_URL = "https://checkout.stripe.com/c/pay/cs_test_a1"
const PORTAL_URL = "https://billing.stripe.com/p/session/test_a1"

const dto = (
  state: CommercialBillingState,
  reason: CommercialBlockingReason | null,
  eligible = false,
  checkoutUrl: string | null = null
): CommercialBillingDto => ({
  state,
  eligibleToActivate: eligible,
  blockingReason: reason,
  checkoutUrl,
  catalogVersion: COMMERCIAL_CATALOG_VERSION,
  planKey: COMMERCIAL_PLAN_KEY,
  providerMode: "test",
})

const NOT_STARTED = dto("checkout_required", "checkout_required")
const OPEN = dto("checkout_pending", "checkout_required", false, CHECKOUT_URL)
const ACTIVE = dto("active", null, true)

const show = (initial: CommercialBillingDto, returnNotice: "success" | "canceled" | "portal" | null = null) =>
  render(<CommercialBillingPanel initial={initial} returnNotice={returnNotice} />)
const status = () => screen.getByTestId("billing-status")
const primary = () => screen.queryByTestId("billing-primary") as HTMLButtonElement | null
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

beforeEach(() => {
  for (const fn of [...Object.values(nav), ...Object.values(actions), ...Object.values(redirect)]) fn.mockReset()
})
afterEach(() => cleanup())

describe("what each server state renders", () => {
  const cases: [string, CommercialBillingDto, string, string | null][] = [
    ["active", ACTIVE, "active", "portal"],
    ["not started", NOT_STARTED, "not_started", "checkout"],
    ["checkout open (read, no URL)", dto("checkout_pending", "checkout_required"), "checkout_open", "continue_checkout"],
    ["checkout being created", dto("checkout_pending", "checkout_in_progress"), "checkout_starting", "check_again"],
    ["awaiting evidence", dto("checkout_pending", "checkout_completed_awaiting_evidence"), "awaiting_confirmation", "check_again"],
    ["conflict", dto("checkout_pending", "checkout_conflict"), "checkout_conflict", "check_again"],
    ["provider down", dto("checkout_required", "provider_unavailable"), "provider_unavailable", "retry_checkout"],
    ["price unverified", dto("checkout_required", "price_verification_failed"), "price_unverified", null],
    ["past due", dto("past_due", "subscription_past_due"), "past_due", "portal"],
    ["canceled", dto("canceled", "subscription_canceled"), "canceled", "portal"],
    ["incomplete", dto("incomplete", "subscription_incomplete"), "incomplete", "portal"],
    ["unconfigured", dto("unconfigured", "billing_unconfigured"), "unconfigured", null],
    ["misconfigured / live key", dto("unconfigured", "billing_misconfigured"), "misconfigured", null],
    ["not the owner", dto("unknown", "owner_required"), "owner_required", null],
    ["unreadable", dto("unknown", "billing_state_unavailable"), "unavailable", "check_again"],
    ["ambiguous provider outcome", dto("reconciliation_required", "session_outcome_unknown"), "reconciliation", null],
    ["unknown subscription", dto("unknown", "subscription_unknown"), "reconciliation", null],
  ]
  it.each(cases)("%s", (_label, input, kind, step) => {
    show(input)
    expect(status().getAttribute("data-billing-kind")).toBe(kind)
    expect(status().textContent).toContain(s.states[kind as keyof typeof s.states].title)
    if (step === null) expect(primary()).toBeNull()
    else expect(primary()!.getAttribute("data-step")).toBe(step)
    // Status is never colour alone: the pill carries text.
    expect(status().textContent).toContain(s.states[kind as keyof typeof s.states].label)
  })

  it("never renders an error as active or as a zero amount", () => {
    for (const input of [
      dto("unknown", "billing_state_unavailable"),
      { ...ACTIVE, providerMode: "live" } as unknown as CommercialBillingDto,
      { ...ACTIVE, eligibleToActivate: false },
      null as unknown as CommercialBillingDto,
    ]) {
      show(input)
      expect(status().getAttribute("data-billing-kind")).not.toBe("active")
      expect(status().textContent).not.toContain(s.states.active.label)
      expect(status().textContent).not.toMatch(/\$0(?!\.\d*[1-9])/)
      cleanup()
    }
  })

  it("controls are real 44px buttons and say they are test mode", () => {
    show(NOT_STARTED)
    const button = primary()!
    expect(button.tagName).toBe("BUTTON")
    expect(button.getAttribute("type")).toBe("button")
    expect(button.className).toContain("min-h-11")
    expect(screen.getByTestId("billing-test-mode").textContent).toContain(s.testModeLabel)
  })

  it("the return marker shows a neutral notice and changes no state", () => {
    show(NOT_STARTED, "success")
    expect(screen.getByRole("status").textContent).toBe(s.returnNotices.success)
    expect(status().getAttribute("data-billing-kind")).toBe("not_started")
  })
})

describe("Checkout", () => {
  it("asks the server with only the allowlisted return key and follows the returned open session", async () => {
    actions.requestFounderPilotCheckoutAction.mockResolvedValue(OPEN)
    show(NOT_STARTED)
    await userEvent.click(primary()!)
    expect(actions.requestFounderPilotCheckoutAction).toHaveBeenCalledTimes(1)
    expect(actions.requestFounderPilotCheckoutAction).toHaveBeenCalledWith("billing")
    await waitFor(() => expect(redirect.assignLocation).toHaveBeenCalledWith(CHECKOUT_URL))
    // Still locked while the browser leaves.
    expect(primary()!.disabled).toBe(true)
    expect(actions.openCommercialBillingPortalAction).not.toHaveBeenCalled()
  })

  it("works from the keyboard", async () => {
    actions.requestFounderPilotCheckoutAction.mockResolvedValue(OPEN)
    show(NOT_STARTED)
    primary()!.focus()
    await userEvent.keyboard("{Enter}")
    await waitFor(() => expect(redirect.assignLocation).toHaveBeenCalledWith(CHECKOUT_URL))
  })

  it("a double click sends one request", async () => {
    const pending = deferred<CommercialBillingDto>()
    actions.requestFounderPilotCheckoutAction.mockReturnValue(pending.promise)
    show(NOT_STARTED)
    const button = primary()!
    act(() => {
      button.click()
      button.click()
    })
    await userEvent.click(button)
    expect(actions.requestFounderPilotCheckoutAction).toHaveBeenCalledTimes(1)
    expect(button.disabled).toBe(true)
    expect(button.getAttribute("aria-busy")).toBe("true")
    expect(button.textContent).toContain(s.actions.opening)
    await act(async () => pending.resolve(OPEN))
    expect(redirect.assignLocation).toHaveBeenCalledTimes(1)
  })

  it("does not redirect for any answer other than an open session, and shows that answer", async () => {
    for (const [answer, kind] of [
      [dto("checkout_pending", "checkout_completed_awaiting_evidence"), "awaiting_confirmation"],
      [dto("checkout_pending", "checkout_in_progress"), "checkout_starting"],
      [dto("checkout_required", "provider_unavailable"), "provider_unavailable"],
      [dto("reconciliation_required", "session_outcome_unknown"), "reconciliation"],
      [dto("unknown", "owner_required"), "owner_required"],
      [dto("unconfigured", "return_origin_unconfigured"), "misconfigured"],
      [ACTIVE, "active"],
    ] as const) {
      actions.requestFounderPilotCheckoutAction.mockResolvedValueOnce(answer)
      show(NOT_STARTED)
      await userEvent.click(primary()!)
      await waitFor(() => expect(status().getAttribute("data-billing-kind")).toBe(kind))
      cleanup()
    }
    expect(redirect.assignLocation).not.toHaveBeenCalled()
  })

  it("refuses to follow a link that fails the provider check", async () => {
    actions.requestFounderPilotCheckoutAction.mockResolvedValue({ ...OPEN, checkoutUrl: "https://evil.example/pay" })
    show(NOT_STARTED)
    await userEvent.click(primary()!)
    expect((await screen.findByRole("alert")).textContent).toBe(s.checkout.invalidLink)
    expect(redirect.assignLocation).not.toHaveBeenCalled()
    expect(primary()!.disabled).toBe(false)
  })

  it("a request that throws says the outcome is unknown and re-enables only after it settles", async () => {
    actions.requestFounderPilotCheckoutAction.mockRejectedValue(new Error("network"))
    show(NOT_STARTED)
    await userEvent.click(primary()!)
    expect((await screen.findByRole("alert")).textContent).toBe(s.checkout.requestFailed)
    expect(status().getAttribute("data-billing-kind")).toBe("not_started")
    expect(redirect.assignLocation).not.toHaveBeenCalled()
    expect(primary()!.disabled).toBe(false)
  })

  it("Continue to checkout replays through the same action (no URL is kept in the page)", async () => {
    actions.requestFounderPilotCheckoutAction.mockResolvedValue(OPEN)
    show(dto("checkout_pending", "checkout_required"))
    expect(primary()!.textContent).toContain(s.actions.continueCheckout)
    await userEvent.click(primary()!)
    await waitFor(() => expect(redirect.assignLocation).toHaveBeenCalledWith(CHECKOUT_URL))
  })

  it("unlocks when the browser restores the page from its back-forward cache", async () => {
    actions.requestFounderPilotCheckoutAction.mockResolvedValue(OPEN)
    show(NOT_STARTED)
    await userEvent.click(primary()!)
    await waitFor(() => expect(primary()!.disabled).toBe(true))
    act(() => {
      const event = new Event("pageshow") as PageTransitionEvent
      Object.defineProperty(event, "persisted", { value: true })
      window.dispatchEvent(event)
    })
    expect(primary()!.disabled).toBe(false)
  })
})

describe("Customer Portal", () => {
  it("follows only a returned, verified portal link", async () => {
    actions.openCommercialBillingPortalAction.mockResolvedValue({ ok: true, url: PORTAL_URL })
    show(ACTIVE)
    await userEvent.click(primary()!)
    expect(actions.openCommercialBillingPortalAction).toHaveBeenCalledWith("billing")
    await waitFor(() => expect(redirect.assignLocation).toHaveBeenCalledWith(PORTAL_URL))
    expect(actions.requestFounderPilotCheckoutAction).not.toHaveBeenCalled()
  })

  it("a double click opens one portal session", async () => {
    const pending = deferred<{ ok: true; url: string }>()
    actions.openCommercialBillingPortalAction.mockReturnValue(pending.promise)
    show(dto("past_due", "subscription_past_due"))
    const button = primary()!
    act(() => {
      button.click()
      button.click()
    })
    expect(actions.openCommercialBillingPortalAction).toHaveBeenCalledTimes(1)
    await act(async () => pending.resolve({ ok: true, url: PORTAL_URL }))
    expect(redirect.assignLocation).toHaveBeenCalledTimes(1)
  })

  it("a success with an unverifiable link is not followed", async () => {
    actions.openCommercialBillingPortalAction.mockResolvedValue({ ok: true, url: "https://checkout.stripe.com/p/x" })
    show(ACTIVE)
    await userEvent.click(primary()!)
    expect((await screen.findByRole("alert")).textContent).toBe(s.portal.invalidLink)
    expect(redirect.assignLocation).not.toHaveBeenCalled()
  })

  it.each([
    ["owner_required", s.portal.owner_required],
    ["no_platform_customer", s.portal.no_platform_customer],
    ["portal_unavailable", s.portal.portal_unavailable],
    ["billing_misconfigured", s.portal.switched_off],
    ["billing_state_unavailable", s.portal.fallback],
  ])("a refusal (%s) is explained and nothing is opened", async (reason, text) => {
    actions.openCommercialBillingPortalAction.mockResolvedValue({ ok: false, reason })
    show(dto("canceled", "subscription_canceled"))
    await userEvent.click(primary()!)
    expect((await screen.findByRole("alert")).textContent).toBe(text)
    expect(redirect.assignLocation).not.toHaveBeenCalled()
    expect(status().getAttribute("data-billing-kind")).toBe("canceled")
    expect(primary()!.disabled).toBe(false)
  })

  it("a thrown request opens nothing", async () => {
    actions.openCommercialBillingPortalAction.mockRejectedValue(new Error("network"))
    show(dto("incomplete", "subscription_incomplete"))
    await userEvent.click(primary()!)
    expect((await screen.findByRole("alert")).textContent).toBe(s.portal.requestFailed)
    expect(redirect.assignLocation).not.toHaveBeenCalled()
  })
})

describe("Check again", () => {
  it("only re-reads the server state; it calls no billing action", async () => {
    show(dto("checkout_pending", "checkout_completed_awaiting_evidence"))
    await userEvent.click(primary()!)
    expect(nav.refresh).toHaveBeenCalledTimes(1)
    expect(actions.requestFounderPilotCheckoutAction).not.toHaveBeenCalled()
    expect(actions.openCommercialBillingPortalAction).not.toHaveBeenCalled()
  })

  it("adopts the refreshed server answer", () => {
    const { rerender } = show(dto("checkout_pending", "checkout_completed_awaiting_evidence"))
    rerender(<CommercialBillingPanel initial={ACTIVE} returnNotice={null} />)
    expect(status().getAttribute("data-billing-kind")).toBe("active")
  })
})
