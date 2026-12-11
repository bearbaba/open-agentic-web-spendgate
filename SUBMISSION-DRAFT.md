# Devpost submission draft — SpendGate

For the Open Agentic Web Challenge (Cognizant × Mozilla × NANDA).
Deadline: January 11, 2027, 8:00 AM PT. Replace bracketed links after
deployment and video upload. Do not submit this file itself; paste the
sections into Devpost.

## Project title

SpendGate — Agentic Web Spend Review

## Tagline

An agentic website whose agent network checks another agent's spend —
distinct evidence, policy verdict, hash-chained receipt — before any
payment moves.

## Inspiration

The agentic web will only work if agents can pay agents. But the moment a
buying agent can spend, its owner needs an answer to three questions
before money moves: *Is the counterparty who it claims to be? Is the
evidence real, or the same item presented twice? Is this spend inside the
budget I approved?* Today those checks live inside closed platforms.
SpendGate makes them a public, portable agent network any website or agent
can call: a spend-review checkpoint for the open agentic web.

## What it does

SpendGate reviews a spend intent (payer, counterparty, amount, purpose,
evidence) and returns a deterministic verdict:

- **Evidence Counter** counts distinct evidence ids. Duplicate padding is
  a BLOCK, not a pass; every item needs a content hash.
- **Policy Gate** checks the counterparty's registry badge, the evidence
  minimum, a 2 USD auto-limit, a 50 USD hard limit and a rolling 24h
  limit. Above the auto-limit, the accountable owner must approve the
  exact intent hash (REVIEW → ALLOW). A revoked badge is a BLOCK.
- **Audit Keeper** appends every verdict — including BLOCKs — to a SHA-256
  hash-chained receipt log. Editing history breaks verification.

Two interfaces, one engine: a human review console (scenarios A–D,
evidence builder, owner-approval flow, audit viewer with tamper test) and
a chat agent network (`spendgate_reviewer` delegating to the three
specialists). Other agentic websites load the same network by URL and get
grounded verdict previews through the action bridge; recording a receipt
stays on the SpendGate page. Crucially, **verdicts come from deterministic
site actions, never from model text** — the agents orchestrate and
explain, the policy engine decides.

## How we used the spec

SpendGate follows the Worldwide Agentic Web MVP Profile 0.3 end to end:

- **Portable network (§2):** `spendgate_review` is a Neuro SAN network
  (HOCON source, resolved JSON published) with a front agent and three
  specialists, JSON Schema invocation inputs, and deny-by-default private
  context (no `sly_data` published).
- **Browser execution (§3):** the nsDeploy reference runtime runs the
  network in the visitor's browser; six registered site actions
  (`website_*`) are the grounded capabilities, with the state-changing
  `record_spend_review` marked irreversible so the browser confirms the
  exact receipt before writing. Public files follow §3.3:
  `agent-manifest.json`, the resolved network definition, `links.json`,
  plus the action bridge for peer sites.
- **Peer protocol (§3.2):** any conforming runtime can resolve
  `<site>/spendgate_review` → manifest → exact-name entry → network
  definition, validate it, and run it locally after visitor consent. Our
  `peer_check.mjs` and the spec's `check_partner.mjs` both pass; a wrong
  network name fails closed.
- **Pluggable inference (§4):** default router is Mozilla's Otari
  (`alibaba/qwen3.8-flash`); visitors bring their own key/provider in the
  settings panel. The host pays nothing, and a peer never sees the key.
- **Security (§5):** owner approval is bound to the intent hash (a changed
  intent invalidates it), badge status is resolved by the site — never
  asserted by an agent — and the bridge shares only public facts, never
  session receipts.

`CONFORMANCE.md` maps every Stage One requirement to its evidence.

## How we built it

Plain HTML/CSS/JavaScript modules, no dependencies, no build step for the
site. `js/spend-core.js` holds the deterministic engine (policy gate,
evidence counter, hash-chained audit log) shared by the console, the site
actions, the bridge and the tests — one source of truth, so UI and agents
cannot disagree. The network is authored in HOCON and built with the spec
repo's `build_network.mjs`. Verification: 26 Node tests (scenarios A–D,
every policy branch, runtime-loop tests with a scripted model driving the
real reference runner, conformance checks), a parity test proving
identical decisions/reasons/intent hashes against the verified TrustGate
policy engine, HTTP peer-resolution checks, and CORS verification of all
public artifacts.

## Challenges we ran into

- **Keeping the LLM honest.** A spend verdict must never be a model's
  opinion. We put every decision in deterministic site actions and wrote
  grounding rules that force agents to report tool results verbatim —
  including the uncomfortable ones (BLOCKs, declined confirmations).
- **Approval binding.** "Owner approved" is meaningless unless it binds to
  the exact intent. Approvals carry the preview's intent hash and a stable
  nonce; change any field and the hash changes, the approval dies, and
  the gate BLOCKs. The tests cover wrong-hash and wrong-signer approvals.
- **Runtime schema subset.** The reference runtime rejects unsupported
  JSON Schema keywords at action registration. Our scripted-model tests
  caught a `pattern` keyword that would have silently killed every
  website tool in production — exactly why the loop tests run the real
  registry.

## Accomplishments we're proud of

- A spend-review network any agentic website can call by URL, with
  consent, bridge reads, and fail-closed resolution — verified with the
  spec's own partner checker.
- Verdict parity with a previously verified policy engine: same inputs,
  same decisions, same reason strings, same intent hashes.
- A tamper-evident audit trail a visitor can break and verify in the
  browser in ten seconds.
- Zero-cost hosting for the publisher: static files + visitor-funded
  inference, as the spec intends.

## What we learned

The spec's separation — portable declarative network, browser runtime,
site-owned actions — is what makes a trust checkpoint composable. Because
verdicts live in site actions, SpendGate can be called by a pizza site's
agent ordering supplies, a research agent buying data, or a human in the
console, and every caller gets the same grounded answer.

## What's next

- Live badge registry (MCP badge service) instead of the demo table.
- Ed25519/WebAuthn owner signatures over the intent hash (the
  `verifyApproval` seam is already isolated and tested).
- Real settlement after ALLOW (e.g. x402) with the audit root anchored
  externally, and server-side spend accounting for multi-session limits.
- A hosted MCP facade so non-browser agents can call SpendGate too.

## Reuse disclosure (required reading for judges)

SpendGate is a new product built for this challenge's spec. Its
deterministic policy and audit logic reuses the verified design of the
author's earlier TrustGate prototype (distinct-evidence counting, badge +
budget + owner-approval gate, hash-chained receipts), ported line-for-line
and proven equivalent by an automated parity test. The agent network,
site actions, bridge, console, conformance harness and this packaging for
the Worldwide Agentic Web profile are new. The browser runtime is the
spec's reference runtime (Apache 2.0), copied unchanged. Demo scope is
labeled in-product: demo badge registry, simulated settlement, hash-bound
demo approval. No real funds move.

## Built with

JavaScript, HTML, CSS, Neuro SAN HOCON, nsDeploy browser runtime, Otari,
WebCrypto (SHA-256), Node.js (tests)

## Links (fill after deploy)

- Live site: [https://…]
- Network URL: [https://…/spendgate_review]
- Manifest: [https://…/agent-manifest.json]
- Repository: [https://github.com/…]
- Video: [https://youtube.com/…]

---

## Video script (< 2:00, screen recording of the live site)

Record at 1080p, browser only, captions on. Total target ≈ 1:55.

| Time | Screen | Narration |
| --- | --- | --- |
| 0:00–0:14 | SpendGate hero, slow scroll to console | "Agents will pay agents. SpendGate checks the spend before any payment: distinct evidence, a policy verdict, and a tamper-evident receipt." |
| 0:14–0:32 | Scenario A → Preview (ALLOW) → Record; receipt appears | "Scenario A: half a dollar for market data, two distinct evidence items, valid badge. ALLOW — and the verdict is recorded as a hash-chained receipt." |
| 0:32–0:50 | Scenario B → Preview (BLOCK) | "Scenario B: the same evidence presented twice. SpendGate counts distinct evidence — padding is a BLOCK, not a pass." |
| 0:50–1:12 | Scenario C → Preview (REVIEW) → tick owner approval → Preview (ALLOW) → Record | "Five dollars is above the auto-limit, so REVIEW. The owner approves this exact intent hash — change the intent and the approval dies. Now ALLOW." |
| 1:12–1:26 | Scenario D (BLOCK revoked) quick cut; then Verify chain + Tamper test | "A revoked badge BLOCKs outright. Every verdict lands in a hash chain: verify it, tamper with a copy, and verification catches it." |
| 1:26–1:44 | Ask SpendGate chat (Otari key saved): sample query 1, show delegation + verdict; record via confirmation dialog | "The same engine runs as an agent network in your browser, on your own model key. It delegates to the Evidence Counter and Policy Gate — verdicts come from tools, never from model text." |
| 1:44–1:55 | Agent network section: network URL + manifest open in a tab | "Any agentic website can load SpendGate by URL and get grounded verdicts. SpendGate: check the spend before the agent pays." |

## Screenshots checklist (Devpost gallery)

1. Hero + "How a review runs" cards.
2. Console scenario C at REVIEW with the owner-approval box and intent hash.
3. Verdict card ALLOW (recorded) with receipt seq/hash.
4. Audit chain table after A–D recorded, "Chain verified" status visible.
5. Chat mid-review showing specialist delegation and the record confirmation dialog.
6. (Optional) `agent-manifest.json` / network JSON in a browser tab.

## Stage Two self-mapping (for the team's own check, not submitted)

- **Technological Implementation:** spec-complete bundle (manifest,
  resolved network, runtime, bridge, BYOK), deterministic core shared by
  UI/actions/tests, 26 passing tests incl. parity + runtime loop.
- **Design:** console-first UX that works without a key; chat adds
  delegation + CRUSE approval form; confirmation dialog shows the exact
  receipt before writing.
- **Potential Impact:** a reusable spend checkpoint for the agent economy
  — every buying agent needs badge/evidence/budget checks; SpendGate is
  callable by URL from any conforming site.
- **Quality of the Idea:** inverts the usual demo — instead of an agent
  that spends, an agent network that *governs* spending, with
  tamper-evident receipts as the trust artifact.
