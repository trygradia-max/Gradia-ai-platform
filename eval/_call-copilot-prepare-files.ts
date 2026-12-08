/**
 * Completion orchestration: the ONLY files outside `src/lib/call-copilot/` (beyond PR F's review surface) that may name
 * Call Copilot. They add the owner's explicit "Prepare proposals" request path and the model-backed extractor behind the
 * provider boundary. Anything else naming Call Copilot must be added to a list like this on purpose, in review.
 */
export const PREPARE_FILES = [
  "src/app/actions/call-copilot-prepare.ts",
  "src/components/gradia/call-review/prepare-panel.tsx",
  "src/components/gradia/call-review/prepare-slot.tsx",
  "src/lib/call-review/prepare-result.ts",
  "src/lib/provider-boundary/call-extractor.ts",
] as const
