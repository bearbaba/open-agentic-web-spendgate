# SpendGate — Agentic Web Spend Review

SpendGate is an **open agentic website** for the Open Agentic Web Challenge
(Cognizant × Mozilla × NANDA). Its agent network reviews another AI agent's
spend intent **before any payment**:

1. **Evidence Counter** — counts *distinct* evidence ids. The same item
   presented twice counts once; padding evidence is a BLOCK. Each item
   needs a content hash.
2. **Policy Gate** — checks the counterparty's registry badge, the evidence
   minimum, a 2 USD auto-limit, a 50 USD hard limit and a rolling 24h limit
   of 20 USD. Above the auto-limit the accountable owner must approve the
   exact intent hash (REVIEW → ALLOW).
3. **Audit Keeper** — appends every verdict, including BLOCKs, to a SHA-256
   hash-chained receipt log. Editing any historical receipt breaks
   verification.

People use the review console on the page. Other agentic websites load the
same network (`spendgate_review`) and call it as a peer: they get grounded
verdict previews through the action bridge, while recording a receipt stays
on the SpendGate page.

**The verdict engine is deterministic site code, never model text.** The
LLM agents orchestrate, delegate and explain; every ALLOW / REVIEW / BLOCK
comes from `website_preview_spend_review` / `website_record_spend_review`,
which run the policy engine in `js/spend-core.js`. The manual console calls
the same functions, so the UI and the agent network can never disagree.

Demo scope, stated plainly: counterparty badges come from a demo registry
(Data Seller Agent = Active, QuickData Deals = Revoked, Unregistered Agent
= no badge), ALLOW settlement is simulated in the browser, and owner
approval is an explicit confirmation bound to the intent hash. SpendGate
never moves money. Production upgrades are listed under Limits.

## Run it

Requires Node.js 22+ for serving and tests. No dependencies, no build step
for the site itself.

```shell
node scripts/serve_site.mjs . --port 8080
# open http://127.0.0.1:8080/
```

Use the local server rather than opening `index.html` from disk: browsers
do not run JavaScript modules from `file://` pages, and the server sends
the CORS headers peer sites need on the public artifacts.

Try the console first (no key needed): scenarios **A** ALLOW, **B** BLOCK
(duplicate evidence), **C** REVIEW → tick owner approval → Preview →
ALLOW → Record, **D** BLOCK (revoked badge). Then verify the audit chain
and run the tamper test.

For the chat, open **⚙ AI model settings** under *Ask SpendGate*, paste
your own [Otari](https://otari.ai) API key (default router
`https://api.otari.ai/api/v1`, model `alibaba/qwen3.8-flash`), and select
**Save and start**. Another OpenAI-compatible provider works too; the
router must allow browser calls (CORS). On loopback hosts the runtime also
keeps the key in a cookie other local sites can read — use a low-limit key,
then delete the setup and close the tab when done. Your messages and the
page data the assistant reads go to the provider you choose; the site host
pays nothing for model calls.

## Test it

```shell
node --test "tests/*.test.mjs"
```

26 tests, no LLM provider calls:

- `tests/spendgate.test.mjs` — scenarios A–D, every policy branch
  (insufficient/missing-hash evidence, invalid approval, hard/daily
  limits), evidence counting, hash-chain verify + tamper detection,
  page/action integration, bridge reads, and MVP-profile conformance
  (manifest artifacts, runtime validation, invalid-network rejection).
- `tests/runtime-loop.test.mjs` — the real reference runtime driven by a
  scripted model: front-agent delegation to `policy_gate` and
  `evidence_counter`, website-tool execution, and the
  irreversible-action confirmation (declining records nothing).
- **Parity test** — the same intents run through SpendGate's core and the
  verified TrustGate engine (`policy.mjs`) must produce identical
  decisions, reason strings and intent hashes. It runs when that file is
  present next to this project and skips with a note otherwise.

Peer-resolution check (serve first, then):

```shell
node scripts/peer_check.mjs http://127.0.0.1:8080/spendgate_review
```

This derives the site base from the network URL, fetches
`agent-manifest.json`, selects the exact `spendgate_review` entry, resolves
and fetches the network definition, and validates it with the bundled
runtime kernel — the MVP spec §3.2 loading protocol. A wrong network name
fails closed.

Rebuild the published network after editing `spendgate_review.hocon` or
`agent-manifest.json` (never edit generated files by hand):

```shell
node <agentic-web>/skills/agentify-website/scripts/build_network.mjs \
  spendgate_review.hocon --manifest agent-manifest.json
```

## Agent network and actions

Network `spendgate_review`, front agent `spendgate_reviewer`:

| Agent | Job | Grounded capability |
| --- | --- | --- |
| `spendgate_reviewer` (front) | Orchestrates the review, collects owner approval via a CRUSE form, records receipts | `website_record_spend_review` (irreversible; browser confirms) |
| `evidence_counter` | Distinct-evidence counting | `website_count_evidence` (read) |
| `policy_gate` | Policy verdict preview | `website_preview_spend_review` (read) |
| `audit_keeper` | Chain verification, receipt lookup | `website_verify_audit_chain`, `website_get_receipt` (reads) |

All agents also read `website_get_spendgate_state` (policy, registry,
demo evidence, session spend, chain root). Amounts are integer micro-units
(1 USD = 1,000,000). Badge status is resolved by the site from its
registry; an agent cannot assert it. Owner approval must carry the
`ownerId` from state and the exact `intentHash` from the REVIEW preview;
changing any intent field changes the hash and invalidates the approval.

### Calling SpendGate from another site

Network URL: `<site-base>/spendgate_review`. A conforming runtime fetches
`<site-base>/agent-manifest.json` after visitor consent, loads
`spendgate_review.network.json`, and runs the network in the caller's
browser on the caller's model and key. Through `bridge/bridge-actions.js`
the peer gets four public reads — `get_spendgate_state`,
`count_evidence`, `preview_spend_review` (zero session spend) and
`verify_audit_chain` (bridge chain) — with `callerOrigins: ["*"]` because
they return only public facts and pure computations. Recording receipts
and reading a visitor's session receipts stay on this page.

To call SpendGate from your own network, add the network URL as a tool of
your calling agent, its origin to `allowed_peers`, and a `link_labels`
entry for the consent card (see the spec repo's linking reference).

## Files

- `index.html`, `styles.css`, `favicon.svg` — the page: review console,
  audit viewer, peer-calling guide, policy table, assistant mount.
- `js/spend-core.js` — deterministic engine: policy gate, evidence
  counter, hash-chained audit log, demo registry, scenarios A–D.
- `js/app.js` — `App.page` state (shared by console, actions and dialog)
  plus the manual console wiring. Chain persists in `localStorage`.
- `site-actions.js` — registers the six `website_*` tools.
- `site.js` — boots the runtime; owns the record-confirmation dialog.
- `spendgate_review.hocon` — agent network source of truth.
- `agent-manifest.json`, `links.json` — public discovery files.
- `spendgate_review.network.json`, `agent-mcp.json`, `.well-known/`,
  `bridge/action-bridge.html`, `bridge/agent-manifest.json` — generated by
  the build script; do not edit by hand.
- `bridge/bridge-actions.js` — the reads shared with peer sites.
- `runtime/` — nsDeploy reference browser runtime (Apache 2.0, see
  `runtime/LICENSE.txt`), copied unchanged from the spec repo's
  agentify-website skill.
- `scripts/serve_site.mjs` — local server with the public-file CORS
  headers. `scripts/peer_check.mjs` — peer-resolution check.
- `tests/` — Node tests with a scripted model.
- `CONFORMANCE.md` — Stage One checklist against the MVP spec.
- `SUBMISSION-DRAFT.md` — Devpost description draft and video script.

## Hosting

Deploy the folder as static files over HTTPS (any static host). Set:

- `Access-Control-Allow-Origin: *` on the public artifacts:
  `agent-manifest.json`, `spendgate_review.network.json`, `links.json`,
  `agent-mcp.json`, `.well-known/nsdeploy.json`,
  `.well-known/nsdeploy-agent.json`. (GitHub Pages already sends `*`.)
- `Content-Security-Policy: default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'`
  on `runtime/sandbox-worker.js`.
- Do not block framing of `bridge/action-bridge.html` (peer runtimes load
  it in a hidden frame), and do not send credentials on public-artifact
  requests.

## Limits and production upgrades

- **Demo registry.** Badge status is a local demo table. Production:
  resolve badges live from a registry or MCP badge service (the TrustGate
  design checks a CIS-8004 registry badge; a revoked or unverifiable
  badge is a BLOCK).
- **Demo owner approval.** Approval is an explicit owner confirmation bound
  to the intent hash, verified in `js/spend-core.js`. Production: verify
  an Ed25519 (or WebAuthn) signature over the intent hash against the
  owner's registered public key — the `verifyApproval` seam already
  isolates this.
- **Simulated settlement.** ALLOW records `payment.simulated: true`; no
  payment rail is integrated. Production: settle via the caller's payment
  protocol only after an ALLOW receipt, and anchor the chain root
  externally.
- **Bridge previews assume zero session spend** and cannot record; the
  authoritative daily-limit accounting lives on the SpendGate page
  session. A hosted deployment would move spend accounting server-side.
- **Static bundle.** `agent_mcp.available` is `false`: a public MCP facade
  needs an application host. The grounded capability baseline here is
  registered site actions, which the MVP profile accepts.
- **Runtime limits inherited from the reference runtime:** every agent can
  see every `website_*` tool (instructions assign ownership; the site
  re-validates everything), `write` actions would run without a dialog —
  SpendGate has none; its only state-changing action is `irreversible`
  and always confirmed. The network file, including instructions, is
  public by design. The visitor's LLM provider must allow CORS.

## Reuse disclosure

SpendGate is a new product built for the Worldwide Agentic Web MVP
profile. Its deterministic policy and audit logic reuses the verified
design of the author's earlier TrustGate prototype (distinct-evidence
counting, badge + budget + owner-approval gate, hash-chained receipts),
ported line-for-line into `js/spend-core.js` and proven equivalent by the
parity test. The agent network, site actions, bridge, console and
conformance harness are new. The browser runtime is the spec's reference
runtime (Apache 2.0), copied unchanged.
