import type { Metadata } from "next"
import Link from "next/link"
import type { ReactNode } from "react"

import {
  PRIVACY_CONTACT,
  PRIVACY_INTRO,
  PRIVACY_SECTIONS,
  PRIVACY_UPDATED,
  type PrivacyBlock,
} from "@/lib/privacy-notice"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.privacy

export const metadata: Metadata = {
  title: T.title,
  description: T.description,
}

const LINK = "break-words text-accent-text underline underline-offset-4"

/** The contact address is a link wherever the notice mentions it. */
function withContact(text: string): ReactNode {
  const [before, ...rest] = text.split(PRIVACY_CONTACT.email)
  if (rest.length === 0) return text
  return (
    <>
      {before}
      <a href={`mailto:${PRIVACY_CONTACT.email}`} className={LINK}>
        {PRIVACY_CONTACT.email}
      </a>
      {rest.join(PRIVACY_CONTACT.email)}
    </>
  )
}

function Block({ block }: { block: PrivacyBlock }) {
  if (typeof block === "string") return <p>{withContact(block)}</p>
  return (
    <ul className="list-disc space-y-2 pl-5 marker:text-muted-foreground">
      {block.map((item) =>
        typeof item === "string" ? (
          <li key={item}>{item}</li>
        ) : (
          <li key={item.term}>
            <strong className="font-medium text-foreground">{item.term}:</strong> {item.text}
          </li>
        )
      )}
    </ul>
  )
}

/**
 * Public privacy notice. No session, no data and no request input, so it is
 * prerendered and reads the same for a shop, its customer or a reviewer.
 * Content and contact details: src/lib/privacy-notice.ts.
 */
export default function PrivacyPage() {
  return (
    <div className="min-h-svh bg-background text-foreground">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-2xl items-center px-4 sm:px-6">
          <Link href="/" className="inline-flex min-h-11 items-center text-base font-semibold text-foreground">
            Gradia
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-2xl space-y-10 px-4 py-10 text-lg leading-relaxed text-muted-foreground sm:px-6 sm:py-14">
        <div className="space-y-3">
          <h1 className="text-2xl font-semibold text-foreground">{T.title}</h1>
          <p className="text-sm">{T.updated(PRIVACY_UPDATED)}</p>
          <p>{PRIVACY_INTRO}</p>
        </div>

        <nav aria-label={T.contents}>
          <ul className="grid gap-x-6 text-base sm:grid-cols-2">
            {PRIVACY_SECTIONS.map((section) => (
              <li key={section.id}>
                <a
                  href={`#${section.id}`}
                  className="inline-flex min-h-11 items-center text-accent-text underline-offset-4 hover:underline"
                >
                  {section.title}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        {PRIVACY_SECTIONS.map((section) => (
          <section key={section.id} id={section.id} aria-labelledby={`${section.id}-title`} className="scroll-mt-6 space-y-4">
            <h2 id={`${section.id}-title`} className="text-xl font-semibold text-foreground">
              {section.title}
            </h2>
            {section.blocks.map((block, i) => (
              <Block key={i} block={block} />
            ))}
          </section>
        ))}
      </main>
    </div>
  )
}
