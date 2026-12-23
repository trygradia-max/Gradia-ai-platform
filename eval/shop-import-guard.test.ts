import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(async () => ({ data: { user: { id: "owner" } } })),
  stage: vi.fn(async () => ({ jobId: "import-1" })),
  from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: {} }) }) }) })),
  service: vi.fn(() => ({})),
}))
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: mocks.getUser }, from: mocks.from }),
}))
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: mocks.service }))
vi.mock("@/lib/shop", () => ({ getOptionalShop: async () => ({ id: "shop-now" }) }))
vi.mock("@/lib/pricing", () => ({ getPricing: async () => ({}) }))
vi.mock("@/lib/credits", () => ({ loadShopCreditFields: async () => ({}), checkFeatureAccess: async () => ({ ok: true }) }))
vi.mock("@/lib/recovery/ingest", () => ({ ingestImport: mocks.stage }))
import { POST } from "@/app/api/recovery/import/route"

function request(shopId?: string) {
  const form = new FormData()
  if (shopId !== undefined) form.append("expected_shop_id", shopId)
  form.append("source_type", "structured_csv")
  form.append("file", new File(["Name,Email\nDemo,test@example.com"], "contacts.csv"))
  return new Request("http://localhost/api/recovery/import", { method: "POST", body: form })
}
beforeEach(() => vi.clearAllMocks())

describe("Customer import workspace binding", () => {
  it.each(["different-shop", "", undefined])("refuses stale or absent shop %s before staging", async (id) => {
    expect((await POST(request(id))).status).toBe(409)
    expect(mocks.service).not.toHaveBeenCalled()
    expect(mocks.stage).not.toHaveBeenCalled()
  })
  it("stages for the authenticated active shop", async () => {
    const response = await POST(request("shop-now"))
    expect(response.status).toBe(200)
    expect(mocks.stage).toHaveBeenCalledWith({}, "shop-now", expect.objectContaining({ sourceType: "structured_csv" }))
  })
})
