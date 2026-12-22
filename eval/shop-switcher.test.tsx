// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ShopSwitcher } from "@/components/gradia/shop-switcher"

const mocks = vi.hoisted(() => ({ select: vi.fn(), refresh: vi.fn() }))
vi.mock("@/app/actions/shop", () => ({ setActiveShop: mocks.select }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))

const shops = [{ id: "one", name: "Main Street" }, { id: "two", name: "Demo shop" }]

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe("switching workspaces", () => {
  it("opens the real menu, names the shop group, and refreshes after the owner selects a shop", async () => {
    mocks.select.mockResolvedValue({ ok: true })
    render(<ShopSwitcher shops={shops} activeShopId="one" />)
    const trigger = screen.getByRole("button", { name: /Main Street/i })
    trigger.focus()
    fireEvent.keyDown(trigger, { key: "ArrowDown" })
    const group = within(await screen.findByRole("group", { name: "Switch shop" }))
    expect(group.getAllByRole("menuitem")).toHaveLength(2)
    expect(screen.getByRole("menuitem", { name: "Add another shop" }).getAttribute("href")).toBe("/onboarding?new=1")
    expect(mocks.select).not.toHaveBeenCalled()
    fireEvent.click(group.getByRole("menuitem", { name: "Demo shop" }))
    expect(mocks.select).toHaveBeenCalledExactlyOnceWith("two")
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1))
  })

  it("does not offer a switch to owners with only one shop", () => {
    render(<ShopSwitcher shops={shops.slice(0, 1)} activeShopId="one" />)
    expect(screen.queryByRole("button")).toBeNull()
  })
})
