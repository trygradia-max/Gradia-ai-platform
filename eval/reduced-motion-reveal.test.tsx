// @vitest-environment jsdom
import { act, type ReactElement } from "react"
import { hydrateRoot, type Root } from "react-dom/client"
import { renderToString } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"

/**
 * Reproduces the 2026-12-01 browser finding: with the operating system's "reduce
 * motion" setting on, the Approvals queue, customer timelines, the Ask Gradia chips
 * and /how-it-works stayed at opacity 0. The server cannot know the preference, so
 * it renders the hidden start state; the client must still animate to "show".
 */

const pref = vi.hoisted(() => ({ reduce: false }))
vi.mock("framer-motion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("framer-motion")>()
  return { ...actual, useReducedMotion: () => pref.reduce }
})

import { PageStagger, StaggerItem } from "@/components/gradia/motion/page-stagger"
import { RevealItem, RevealOnScroll } from "@/components/gradia/motion/reveal-on-scroll"

const roots: Root[] = []
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount())
  document.body.innerHTML = ""
})

async function serverThenReducedClient(ui: ReactElement) {
  pref.reduce = false // what the server sees
  const html = renderToString(ui)
  const host = document.createElement("div")
  host.innerHTML = html
  document.body.appendChild(host)
  pref.reduce = true // what the owner's device asks for
  await act(async () => {
    roots.push(hydrateRoot(host, ui))
  })
  // Long enough for the reduced 0.2s opacity fade (no movement) to finish.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 450))
  })
  return { html, host }
}

const opacities = (host: HTMLElement) =>
  [...host.querySelectorAll<HTMLElement>("[style]")].map((el) => el.style.opacity)

describe("reduced motion never leaves content invisible", () => {
  it("PageStagger (the Approvals queue and customer timeline)", async () => {
    const { html, host } = await serverThenReducedClient(
      <PageStagger className="grid">
        <StaggerItem>Draft quote card</StaggerItem>
        <StaggerItem>New lead card</StaggerItem>
      </PageStagger>
    )
    expect(html).toContain("opacity:0")
    expect(host.textContent).toContain("Draft quote card")
    expect(opacities(host).length).toBeGreaterThan(0)
    expect(opacities(host).every((o) => o === "1")).toBe(true)
  })

  it("RevealOnScroll (/how-it-works, linked from every page's help button)", async () => {
    const { html, host } = await serverThenReducedClient(
      <RevealOnScroll>
        <RevealItem>Every way a customer can reach you.</RevealItem>
      </RevealOnScroll>
    )
    expect(html).toContain("opacity:0")
    expect(opacities(host).every((o) => o === "1")).toBe(true)
    // No leftover offset from the server's start state.
    for (const el of host.querySelectorAll<HTMLElement>("[style]")) expect(el.style.transform || "none").toMatch(/none|translateY\(0px\)/)
  })
})
