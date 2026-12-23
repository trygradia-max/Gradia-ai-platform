import { describe, expect, it } from "vitest"
import { chatLines } from "@/lib/chat-text"

describe("what the assistant writes reads as plain text", () => {
  it("turns tables, headings and dividers into lines", () => {
    expect(chatLines("---\n\n### \u{1F525} Hottest Leads\n\n\n| Time | Customer |\n|------|:----:|\n| 8:00 AM | **Elena** |\n- [Approvals](/approvals)\n---\n")).toEqual([
      { kind: "strong", text: "Hottest Leads" },
      { kind: "text", text: "" },
      { kind: "item", text: "8:00 AM \u00B7 **Elena**" },
      { kind: "item", text: "[Approvals](/approvals)" },
    ])
  })
  it("leaves ordinary writing alone", () => {
    const plain = "1. Jordan Pike, $1,200 (3M\u2122 film) - #1 lead\nWant us to draft it?"
    expect(chatLines(plain).map((l) => l.text).join("\n")).toBe(plain)
  })
})
