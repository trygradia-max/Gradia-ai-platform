import "server-only"

import { cache } from "react"

import { getUsageState } from "@/app/actions/billing"

/** One read a request, shared by the top bar and the limit notice. */
export const loadUsage = cache(() => getUsageState())
