import { createServer } from "node:http"
import assert from "node:assert/strict"
import zapier from "zapier-platform-core"
import schema from "zapier-platform-schema"

/** Runs the Zapier app against a stand-in for Gradia on this machine. `npm run check` before every push to Zapier. */
const seen = []
const server = createServer(async (req, res) => {
  let body = ""
  for await (const chunk of req) body += chunk
  seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body })
  const [status, reply] =
    req.url === "/api/zapier/token" ? [200, { access_token: "gzk_test", token_type: "Bearer" }]
    : req.headers.authorization !== "Bearer gzk_test" ? [401, { message: "Reconnect your Gradia account in Zapier." }]
    : req.url === "/api/zapier/me" ? [200, { id: "s1", shop: "Synthetic Shop" }]
    : req.method === "GET" ? [200, [{ id: "a1", name: "Sam" }]]
    : body.includes("bad") ? [400, { message: "Choose the job's start date and time." }]
    : [200, { id: "x1", status: "added" }]
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(reply))
})
await new Promise((ok) => server.listen(0, "127.0.0.1", ok))
process.env.GRADIA_URL = `http://127.0.0.1:${server.address().port}`
process.env.CLIENT_ID = "gradia-zapier"

try {
  const { default: App } = await import("./index.js")
  const run = zapier.createAppTester(App)
  const authData = { access_token: "gzk_test" }
  const oauth = App.authentication.oauth2Config

  // Zapier's own rules for the shape of an app.
  assert.deepEqual(schema.validateAppDefinition(JSON.parse(JSON.stringify(App, (_k, v) => (typeof v === "function" ? { source: "return 1" } : v)))).errors.map((e) => e.stack), [])
  const sent = new URL(await run(oauth.authorizeUrl, { inputData: { state: "st", redirect_uri: "https://zapier.com/r/" } }))
  assert.deepEqual([sent.pathname, sent.searchParams.get("client_id"), sent.searchParams.get("state"), sent.searchParams.get("response_type")], ["/connect/zapier", "gradia-zapier", "st", "code"])
  assert.equal((await run(oauth.getAccessToken, { inputData: { code: "c", code_verifier: "v", redirect_uri: "https://zapier.com/r/" } })).access_token, "gzk_test")
  assert.equal(new URLSearchParams(seen.at(-1).body).get("code_verifier"), "v")
  assert.equal((await run(App.authentication.test, { authData })).shop, "Synthetic Shop")

  for (const key of Object.keys(App.creates)) assert.equal((await run(App.creates[key].operation.perform, { authData, inputData: { name: "Sam" } })).id, "x1", key)
  for (const key of Object.keys(App.triggers)) assert.equal((await run(App.triggers[key].operation.perform, { authData }))[0].id, "a1", key)
  await assert.rejects(run(App.creates.job.operation.perform, { authData, inputData: { name: "bad" } }), /start date and time/)
  await assert.rejects(run(App.triggers.new_lead.operation.perform, { authData: { access_token: "old" } }), /Reconnect/)
  console.log(`Zapier app ${App.version}: sign-in, ${Object.keys(App.creates).length} actions and ${Object.keys(App.triggers).length} triggers work.`)
} finally {
  server.close()
}
