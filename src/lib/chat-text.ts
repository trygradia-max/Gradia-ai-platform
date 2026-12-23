export type ChatLine = { kind: "text" | "strong" | "item"; text: string }

// Picture characters only. Digits, (c), TM and ordinary punctuation stay.
const EMOJI = /(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F)(?:\u200D(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F?))*\uFE0F?[ ]?/gu
const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim())

/**
 * What the assistant wrote, as plain lines the chat can draw. Models slip into Markdown however they are asked,
 * and raw ** and | marks look broken to an owner. Each table row becomes one line. `**bold**` and links are left
 * in the text for the caller to draw.
 */
export function chatLines(content: string): ChatLine[] {
  const lines = content.replace(EMOJI, "").split("\n")
  const out: ChatLine[] = []
  lines.forEach((raw, i) => {
    const line = raw.trim()
    if (/^([-*_])(?:\s*\1){2,}$/.test(line)) return
    if (line.startsWith("|")) {
      const isRule = (l: string | undefined) => /^\|?[\s:|-]+\|?$/.test(l?.trim() ?? "") && (l ?? "").includes("-")
      if (isRule(line) || isRule(lines[i + 1])) return
      out.push({ kind: "item", text: cells(line).filter(Boolean).join(" \u00B7 ") })
      return
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line)
    if (heading) return void out.push({ kind: "strong", text: heading[1].replaceAll("**", "") })
    const bullet = /^[-*\u2022]\s+(.*)$/.exec(line)
    if (bullet) return void out.push({ kind: "item", text: bullet[1] })
    // One blank line at most, and none at the top.
    if (!line && (out.length === 0 || out[out.length - 1].text === "")) return
    out.push({ kind: "text", text: line })
  })
  while (out.length > 0 && out[out.length - 1].text === "") out.pop()
  return out
}
