import { z } from "zod"

/** Supported, explicitly delegated operations. This is not an autonomy grant. */
export const TEAM_CAPABILITIES = [
  "crm.read",
  "notes.write",
  "jobs.progress",
  "assignments.manage",
  "delivery.reconcile",
  "approvals.messages",
  "leads.qualify",
  "baseline.draft",
  "approvals.quotes",
  "approvals.bookings",
] as const
export type TeamCapability = (typeof TEAM_CAPABILITIES)[number]
export type TeamRole = "owner" | "manager" | "staff"
export type TeamWorkspace = {
  id: string
  name: string
  role: TeamRole
  capabilities: TeamCapability[]
  location_id: string
}
/**
 * Whether a workspace grant can ever yield operations-queue rows. Owners always can; a manager
 * only with a grant that names a queue source. Staff never can: their Team home shows assigned
 * work, not the shop queue. This is a presentation rule only: the queue RPC re-checks live
 * membership and filters every source itself, so a `true` here grants nothing.
 */
export const OPERATIONS_QUEUE_GRANTS: readonly TeamCapability[] = ["crm.read", "approvals.messages", "delivery.reconcile"]
/** Any of these lets a manager open the approvals list. SQL decides which cards are on it. */
export const APPROVAL_GRANTS: readonly TeamCapability[] = ["approvals.messages", "approvals.quotes", "approvals.bookings"]
export function canOpenTeamApprovals(workspace: Pick<TeamWorkspace, "role" | "capabilities">): boolean {
  return workspace.role === "manager" && workspace.capabilities.includes("crm.read") && workspace.capabilities.some((c) => APPROVAL_GRANTS.includes(c))
}
export function canReadOperationsQueue(workspace: Pick<TeamWorkspace, "role" | "capabilities">): boolean {
  if (workspace.role === "owner") return true
  return workspace.role === "manager" && workspace.capabilities.some((capability) => OPERATIONS_QUEUE_GRANTS.includes(capability))
}
/**
 * The one delegated workspace the Starting point addresses for a session that owns no shop: the first
 * active manager membership holding `baseline.draft`, in `team_workspaces` order. The baseline action seam
 * and the Team home both call this, so a link is offered only for the workspace the action will address.
 * A presentation/addressing rule only: the baseline RPCs re-derive owner or delegated-manager authority
 * from live membership on every call and refuse staff, revoked and cross-shop callers.
 */
export function delegatedBaselineWorkspace<T extends Pick<TeamWorkspace, "role" | "capabilities">>(
  workspaces: readonly T[]
): T | undefined {
  return workspaces.find((w) => w.role === "manager" && w.capabilities.includes("baseline.draft"))
}
export type TeamMember = {
  id: string
  user_id: string
  display_name: string
  role: TeamRole
  active: boolean
  capabilities: TeamCapability[]
}
/** One tap for the three jobs most shops have. The owner can still choose each permission. */
export const ROLE_PRESETS = [
  { key: "technician", role: "staff", capabilities: [] },
  {
    key: "front_desk",
    role: "manager",
    capabilities: ["crm.read", "notes.write", "jobs.progress", "assignments.manage", "leads.qualify", "approvals.messages", "approvals.bookings"],
  },
  {
    key: "manager",
    role: "manager",
    capabilities: ["crm.read", "notes.write", "jobs.progress", "assignments.manage", "leads.qualify", "approvals.messages", "approvals.bookings", "approvals.quotes", "delivery.reconcile"],
  },
] as const satisfies readonly { key: string; role: "manager" | "staff"; capabilities: readonly TeamCapability[] }[]
export type RolePresetKey = (typeof ROLE_PRESETS)[number]["key"]
/** Which preset a member's grants match exactly, or null when the owner chose their own mix. */
export function presetFor(member: Pick<TeamMember, "role" | "capabilities">): RolePresetKey | null {
  const has = new Set(member.capabilities)
  return ROLE_PRESETS.find((p) => p.role === member.role && p.capabilities.length === has.size && p.capabilities.every((c) => has.has(c)))?.key ?? null
}
export const CAPABILITY_LABELS: Record<TeamCapability, string> = {
  "crm.read": "See all customers and jobs",
  "notes.write": "Add customer notes",
  "jobs.progress": "Update job progress",
  "assignments.manage": "Assign jobs and customers to technicians",
  "delivery.reconcile": "Check on messages that got stuck",
  "approvals.messages": "Approve texts and emails",
  "leads.qualify": "Record what a new lead needs",
  "baseline.draft": "Draft the shop's starting numbers",
  "approvals.quotes": "Approve quotes at menu prices",
  "approvals.bookings": "Approve bookings, moves and cancellations",
}
const id = z.string().uuid()
const grants = z.array(z.enum(TEAM_CAPABILITIES)).max(TEAM_CAPABILITIES.length)
const role = z.enum(["manager", "staff"])
export const teamCommandSchema = z
  .discriminatedUnion("operation", [
    z.object({
      operation: z.literal("invite"),
      shopId: id,
      email: z.email().max(254),
      name: z.string().trim().min(1).max(100),
      role,
      capabilities: grants,
    }),
    z.object({
      operation: z.literal("member"),
      shopId: id,
      memberId: id,
      role,
      active: z.boolean(),
      capabilities: grants,
    }),
    z.object({ operation: z.literal("cancel"), shopId: id, invitationId: id }),
    z.object({
      operation: z.literal("accept"),
      token: z.string().regex(/^[a-f0-9]{64}$/),
    }),
    z.object({
      operation: z.literal("assign"),
      shopId: id,
      memberId: id,
      customerId: id.nullable(),
      appointmentId: id.nullable(),
      remove: z.boolean(),
    }),
    z.object({
      operation: z.literal("note"),
      shopId: id,
      customerId: id,
      content: z.string().trim().min(1).max(4000),
    }),
    z.object({
      operation: z.literal("progress"),
      shopId: id,
      appointmentId: id,
      expected: z.string().max(30),
      status: z.enum(["checked_in", "in_progress", "on_hold", "completed"]),
    }),
  ])
  .superRefine((command, ctx) => {
    if (
      (command.operation === "invite" || command.operation === "member") &&
      command.role === "staff" &&
      command.capabilities.length
    )
      ctx.addIssue({
        code: "custom",
        message: "Staff cannot receive manager grants",
      })
    // Mirrors the database constraint: a reviewer must be able to read the evidence.
    if (
      (command.operation === "invite" || command.operation === "member") &&
      command.capabilities.some(
        (cap) =>
          cap === "delivery.reconcile" ||
          cap === "approvals.messages" ||
          cap === "approvals.quotes" ||
          cap === "approvals.bookings" ||
          cap === "leads.qualify"
      ) &&
      !command.capabilities.includes("crm.read")
    )
      ctx.addIssue({
        code: "custom",
        message:
          "Approvals, stuck messages and lead details also need “See all customers and jobs”",
      })
    if (
      command.operation === "assign" &&
      Boolean(command.customerId) === Boolean(command.appointmentId)
    )
      ctx.addIssue({ code: "custom", message: "Choose one record" })
  })
export type TeamCommand = z.infer<typeof teamCommandSchema>

/** UI/server precheck only. PostgreSQL independently rechecks live membership. */
export function canTeamCommand(
  workspace: TeamWorkspace,
  command: Exclude<TeamCommand, { operation: "accept" }>
): boolean {
  if (workspace.id !== command.shopId) return false
  if (workspace.role === "owner") return true
  if (["invite", "member", "cancel"].includes(command.operation)) return false
  if (command.operation === "assign")
    return (
      workspace.role === "manager" &&
      workspace.capabilities.includes("assignments.manage")
    )
  if (command.operation === "note")
    return (
      workspace.role === "staff" ||
      workspace.capabilities.includes("notes.write")
    )
  if (command.operation === "progress")
    return (
      workspace.role === "staff" ||
      workspace.capabilities.includes("jobs.progress")
    )
  return false
}
export const nextJobStatuses: Record<string, string[]> = {
  booked: ["checked_in"],
  confirmed: ["checked_in"],
  checked_in: ["in_progress"],
  in_progress: ["on_hold", "completed"],
  on_hold: ["in_progress"],
}

/**
 * Which shop a page opens on. An explicit `?shop=` is exact or nothing. Without one, stay on the shop the
 * owner is already working in, so Team, Conversations and Intake never jump to a different one.
 */
export function pickWorkspace<T extends { id: string }>(workspaces: readonly T[], requested: string | undefined, activeShopId: string | undefined): T | undefined {
  if (requested) return workspaces.find((w) => w.id === requested)
  return workspaces.find((w) => w.id === activeShopId) ?? workspaces[0]
}
