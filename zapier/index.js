import { createRequire } from "node:module"
import zapier from "zapier-platform-core"

const { version } = createRequire(import.meta.url)("./package.json")

/** Gradia's own address. Set with `zapier env:set 1.0.0 GRADIA_URL=https://…`; never a test site for the public app. */
const at = (path) => `{{process.env.GRADIA_URL}}${path}`
/** The same address inside a function, where Zapier wants a plain string. */
const here = (path) => `${process.env.GRADIA_URL}${path}`

/** Gradia answers every refusal with a plain sentence, so the owner reads that instead of a status code. */
const explain = (response, z) => {
  if (response.status < 400) return response
  const message = response.data?.message || "Gradia couldn't do that just now. Try again shortly."
  if (response.status === 401) throw new z.errors.ExpiredAuthError(message)
  if (response.status === 429) throw new z.errors.ThrottledError(message, Number(response.getHeader("retry-after")) || 60)
  throw new z.errors.Error(message, "GradiaRefused", response.status)
}
const signIn = (request, _z, bundle) => {
  if (bundle.authData?.access_token) request.headers.Authorization = `Bearer ${bundle.authData.access_token}`
  return request
}

const authentication = {
  type: "oauth2",
  oauth2Config: {
    enablePkce: true,
    authorizeUrl: { url: at("/connect/zapier"), params: { client_id: "{{process.env.CLIENT_ID}}", state: "{{bundle.inputData.state}}", redirect_uri: "{{bundle.inputData.redirect_uri}}", response_type: "code" } },
    getAccessToken: {
      method: "POST",
      url: at("/api/zapier/token"),
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: { grant_type: "authorization_code", client_id: "{{process.env.CLIENT_ID}}", code: "{{bundle.inputData.code}}", code_verifier: "{{bundle.inputData.code_verifier}}", redirect_uri: "{{bundle.inputData.redirect_uri}}" },
    },
  },
  test: { url: at("/api/zapier/me") },
  connectionLabel: "{{shop}}",
}

const person = [
  { key: "name", label: "Name", helpText: "The customer's full name." },
  { key: "phone", label: "Phone", helpText: "Gradia needs a phone number or an email." },
  { key: "email", label: "Email" },
  { key: "vehicle", label: "Vehicle", helpText: "Year, make and model, like 2021 Tesla Model 3." },
]
const source = { key: "source", label: "Where it comes from", helpText: "The software you're sending this from, like OrbisX or Urable. Use the same name in every Zap." }

const send = (path) => async (z, bundle) => (await z.request({ method: "POST", url: here(path), body: bundle.inputData })).data
const read = (path) => async (z) => (await z.request({ url: here(path) })).data

const lead = {
  key: "lead", noun: "Lead",
  display: { label: "Create Lead", description: "Adds someone who just asked your shop for work. If Gradia is on, it answers them." },
  operation: {
    perform: send("/api/zapier/leads"),
    inputFields: [
      ...person,
      { key: "service", label: "Service they asked for" },
      { key: "message", label: "Their message", type: "text" },
      source,
      { key: "external_id", label: "Lead ID", helpText: "The lead's own ID in your other software. It stops the same lead being added twice." },
    ],
    sample: { id: "6f0b7a52-0c5e-4c0e-9a57-0f6d5f1f2a11", status: "added" },
  },
}
const customer = {
  key: "customer", noun: "Customer",
  display: { label: "Create or Update Customer", description: "Adds a customer, or fills in what's missing if Gradia already knows them. It doesn't message them." },
  operation: {
    perform: send("/api/zapier/customers"),
    inputFields: [...person, { key: "last_visit", label: "Last visit", type: "datetime", helpText: "When you last did work for them." }],
    sample: { id: "0d5c3c0e-52b3-4b0f-8b1c-3d0c1f0a7b22", status: "added" },
  },
}
const job = {
  key: "job", noun: "Job",
  display: { label: "Create or Update Job", description: "Puts a job on the Gradia calendar, or updates it. Your other software keeps sending the reminders, so nobody hears twice." },
  operation: {
    perform: send("/api/zapier/jobs"),
    inputFields: [
      { key: "external_id", label: "Job ID", required: true, helpText: "The job's own ID in your other software. It keeps one job as one job." },
      { key: "starts_at", label: "Starts", type: "datetime", required: true },
      { key: "ends_at", label: "Ends", type: "datetime" },
      ...person,
      { key: "service", label: "Service", helpText: "Use the same name as in your Gradia menu, so Gradia knows when they're due again." },
      { key: "status", label: "Status", helpText: "Such as Scheduled, Completed or Canceled. A canceled job comes off the calendar." },
      { key: "price", label: "Price" },
      source,
    ],
    sample: { id: "9b2f6d0a-7a41-4a55-8c1f-2f3e4d5c6b33", status: "added" },
  },
}

const newLead = {
  key: "new_lead", noun: "Lead",
  display: { label: "New Lead", description: "Triggers when Gradia catches a new lead." },
  operation: {
    type: "polling", perform: read("/api/zapier/leads"),
    sample: { id: "6f0b7a52-0c5e-4c0e-9a57-0f6d5f1f2a11", name: "Sam Rivera", phone: "+15035550123", email: "sam@example.com", vehicle: "2021 Tesla Model 3", notes: "Requested service: Ceramic coating", source: "website_form", created_at: "2026-12-29T18:00:00Z" },
  },
}
const newBooking = {
  key: "new_booking", noun: "Booking",
  display: { label: "New Booking", description: "Triggers when a job is booked in Gradia." },
  operation: {
    type: "polling", perform: read("/api/zapier/bookings"),
    sample: { id: "9b2f6d0a-7a41-4a55-8c1f-2f3e4d5c6b33", service: "Full Detail", starts_at: "2027-01-05T17:00:00Z", ends_at: "2027-01-05T20:00:00Z", price: "250.00", name: "Sam Rivera", phone: "+15035550123", email: "sam@example.com", created_at: "2026-12-29T18:00:00Z" },
  },
}

const App = {
  version,
  platformVersion: zapier.version,
  authentication,
  beforeRequest: [signIn],
  afterResponse: [explain],
  triggers: { [newLead.key]: newLead, [newBooking.key]: newBooking },
  creates: { [lead.key]: lead, [customer.key]: customer, [job.key]: job },
}

export default App
