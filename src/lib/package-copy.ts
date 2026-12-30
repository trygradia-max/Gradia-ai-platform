import { cheapestWith, isOffered, PACKAGES, type Feature } from "@/lib/packages"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.packages

/** Why a shop can't use something: which package it comes with, or that nobody can buy it yet. */
export function needsPackage(feature: Feature): string {
  const { name } = T.features[feature]
  return isOffered(feature) ? T.comesWith(name, PACKAGES[cheapestWith(feature)].name) : T.notYet(name)
}
