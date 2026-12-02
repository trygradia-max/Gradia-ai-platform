"use client"

import * as React from "react"
import { motion, useReducedMotion, type Variants } from "framer-motion"

import { cn } from "@/lib/utils"
import { EASE_OUT_EXPO } from "@/components/gradia/motion/page-stagger"

const container: Variants = {
  hidden: { opacity: 0 },
  show: {
    opacity: 1,
    transition: { staggerChildren: 0.08, delayChildren: 0.08 },
  },
}

const item: Variants = {
  hidden: { opacity: 0, y: 24 },
  show: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.6, ease: EASE_OUT_EXPO },
  },
}

/* Reduced motion starts from the same hidden state the server renders, then
 * shows at once with no movement (see PageStagger). */
const containerReduced: Variants = {
  hidden: container.hidden,
  show: { opacity: 1, transition: { duration: 0 } },
}

const itemReduced: Variants = {
  hidden: item.hidden,
  show: { opacity: 1, y: 0, transition: { duration: 0 } },
}

/**
 * Same stagger language as PageStagger, but fires on scroll-into-view
 * instead of on mount. Used on long marketing pages where sections
 * sit far below the fold and shouldn't animate before the operator
 * has scrolled to them.
 *
 * `once: true` so re-entering the viewport doesn't replay — feels
 * cheap on subsequent scrolls.
 */
export function RevealOnScroll({
  children,
  className,
  as = "div",
}: {
  children: React.ReactNode
  className?: string
  as?: "div" | "section" | "article" | "ul" | "ol"
}) {
  const reduce = useReducedMotion()
  const MotionTag = motion[as] as typeof motion.div

  // The client must always have a "show" to reach: the server rendered "hidden".
  return (
    <MotionTag
      variants={reduce ? containerReduced : container}
      initial="hidden"
      {...(reduce
        ? { animate: "show" }
        : { whileInView: "show", viewport: { once: true, amount: 0.15 } })}
      className={cn(className)}
    >
      {children}
    </MotionTag>
  )
}

export function RevealItem({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  const reduce = useReducedMotion()
  return (
    <motion.div
      variants={reduce ? itemReduced : item}
      className={cn(className)}
    >
      {children}
    </motion.div>
  )
}
