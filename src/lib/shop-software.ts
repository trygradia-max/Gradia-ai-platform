/** An export starts a reviewed import. It is never evidence of a connected CRM. */
export const SHOP_SOFTWARE = {
  jobber: {
    label: "Jobber",
    short: "Bring over your client list, including contacts with multiple properties.",
    instructions: "Export your clients from Jobber as a CSV. A client may appear once per property. Check the duplicate suggestions before accepting.",
    guide: "https://help.getjobber.com/en/articles/export-client-information/",
  },
  housecall: {
    label: "Housecall Pro",
    short: "Start with a customer export. No partner login or API key needed.",
    instructions: "Export Customers from Housecall Pro, then choose the customer CSV below. Use the customer list instead of a jobs report to avoid repeated contacts.",
    guide: "https://help.housecallpro.com/en/articles/6797101-how-to-import-export-jobs-and-customers",
  },
  urable: {
    label: "Urable",
    short: "Map customer details, vehicles and services from a spreadsheet.",
    instructions: "Choose a customer CSV. Keep one customer per row and use separate columns for vehicle year, make and model when available.",
    guide: null,
  },
} as const

export type ShopSoftware = keyof typeof SHOP_SOFTWARE
export const SHOP_SOURCES = Object.keys(SHOP_SOFTWARE) as ShopSoftware[]

export function parseShopSoftware(value: unknown): ShopSoftware | null {
  return typeof value === "string" && Object.hasOwn(SHOP_SOFTWARE, value)
    ? value as ShopSoftware
    : null
}
