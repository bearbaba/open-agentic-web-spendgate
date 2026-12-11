// SpendGate verification: policy scenarios, parity with the verified
// TrustGate engine, page/action integration, and MVP-profile conformance.
//
// Run from the project root: node --test "tests/*.test.mjs"
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  AuditChain,
  Decision,
  OWNER_ID,
  VENDORS,
  countEvidence,
  demoScenarios,
  reviewIntent,
} from "../js/spend-core.js";
import { App } from "../js/app.js";
import { registerActions as registerSiteActions } from "../site-actions.js";
import { registerActions as registerBridgeActions } from "../bridge/bridge-actions.js";
import { AgentNetwork, validateNetwork } from "../runtime/kernel.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (name) => JSON.parse(readFileSync(join(root, name), "utf8"));

const goodBadge = { valid: true, status: "Active" };
const baseIntent = {
  payer: "agent:buyer-001",
  payeeTokenAddress: VENDORS[0].tokenAddress,
  payeeWallet: VENDORS[0].wallet,
  amountMicro: 500_000n,
  purpose: "market-data lookup",
  evidence: [
    { id: "quote-1", kind: "price-quote", hash: "a".repeat(64) },
    { id: "card-1", kind: "agent-card", hash: "b".repeat(64) },
  ],
  nonce: "n1",
};

// --- Scenario A-D (must match policy.mjs / the recorded TrustGate run) ---

test("A: allows a small payment with valid badge and distinct evidence", async () => {
  const r = await reviewIntent(baseIntent, { badge: goodBadge, spentTodayMicro: 0n });
  assert.equal(r.decision, Decision.ALLOW);
  assert.match(r.reasons[0], /within policy/);
});

test("B: blocks duplicate evidence padding", async () => {
  const intent = {
    ...baseIntent,
    evidence: [
      { id: "quote-1", kind: "price-quote", hash: "a".repeat(64) },
      { id: "quote-1", kind: "price-quote", hash: "a".repeat(64) },
    ],
  };
  const r = await reviewIntent(intent, { badge: goodBadge, spentTodayMicro: 0n });
  assert.equal(r.decision, Decision.BLOCK);
  assert.match(r.reasons[0], /duplicate evidence presented \(2 items, 1 distinct\)/);
});

test("C: requires owner approval above the auto-limit (REVIEW), then ALLOWs with hash-bound approval", async () => {
  const intent = { ...baseIntent, amountMicro: 5_000_000n };
  const review = await reviewIntent(intent, { badge: goodBadge, spentTodayMicro: 0n });
  assert.equal(review.decision, Decision.REVIEW);
  assert.match(review.reasons[0], /owner approval required/);

  const allowed = await reviewIntent(intent, {
    badge: goodBadge,
    spentTodayMicro: 0n,
    ownerApproval: { signer: OWNER_ID, intentHash: review.intentHash },
  });
  assert.equal(allowed.decision, Decision.ALLOW);
  assert.equal(allowed.intentHash, review.intentHash);
});

test("C-invalid: blocks approval bound to a different intent hash or signer", async () => {
  const intent = { ...baseIntent, amountMicro: 5_000_000n };
  const wrongHash = await reviewIntent(intent, {
    badge: goodBadge,
    spentTodayMicro: 0n,
    ownerApproval: { signer: OWNER_ID, intentHash: "0".repeat(64) },
  });
  assert.equal(wrongHash.decision, Decision.BLOCK);
  assert.match(wrongHash.reasons[0], /owner approval signature invalid/);

  const review = await reviewIntent(intent, { badge: goodBadge, spentTodayMicro: 0n });
  const wrongSigner = await reviewIntent(intent, {
    badge: goodBadge,
    spentTodayMicro: 0n,
    ownerApproval: { signer: "not-the-owner", intentHash: review.intentHash },
  });
  assert.equal(wrongSigner.decision, Decision.BLOCK);
});

test("D: blocks when the counterparty badge is invalid", async () => {
  const r = await reviewIntent(baseIntent, {
    badge: { valid: false, status: "Revoked", reason: "agent is not Active in the registry; badge revoked" },
    spentTodayMicro: 0n,
  });
  assert.equal(r.decision, Decision.BLOCK);
  assert.match(r.reasons[0], /counterparty badge invalid/);
});

test("demo scenarios A-D produce their expected verdicts", async () => {
  for (const scenario of demoScenarios()) {
    const r = await reviewIntent(scenario.intent, { badge: scenario.badge, spentTodayMicro: 0n });
    assert.equal(r.decision, scenario.expected, `scenario ${scenario.key}`);
    if (scenario.expectedWithApproval) {
      const approved = await reviewIntent(scenario.intent, {
        badge: scenario.badge,
        spentTodayMicro: 0n,
        ownerApproval: { signer: OWNER_ID, intentHash: r.intentHash },
      });
      assert.equal(approved.decision, scenario.expectedWithApproval, `scenario ${scenario.key} with approval`);
    }
  }
});

// --- Remaining policy branches (mirrors policy.test.mjs coverage) ---

test("blocks when evidence is below the distinct minimum", async () => {
  const intent = { ...baseIntent, evidence: [{ id: "only", kind: "quote", hash: "a".repeat(64) }] };
  const r = await reviewIntent(intent, { badge: goodBadge, spentTodayMicro: 0n });
  assert.equal(r.decision, Decision.BLOCK);
  assert.match(r.reasons[0], /insufficient distinct evidence: 1 < 2/);
});

test("blocks evidence missing a content hash", async () => {
  const intent = {
    ...baseIntent,
    evidence: [
      { id: "quote-1", kind: "price-quote", hash: "a".repeat(64) },
      { id: "card-1", kind: "agent-card" },
    ],
  };
  const r = await reviewIntent(intent, { badge: goodBadge, spentTodayMicro: 0n });
  assert.equal(r.decision, Decision.BLOCK);
  assert.match(r.reasons[0], /missing content hash/);
});

test("blocks above the hard limit even with approval", async () => {
  const intent = { ...baseIntent, amountMicro: 100_000_000n };
  const r = await reviewIntent(intent, {
    badge: goodBadge,
    spentTodayMicro: 0n,
    ownerApproval: { signer: OWNER_ID, intentHash: "f".repeat(64) },
    verifyApproval: () => true,
  });
  assert.equal(r.decision, Decision.BLOCK);
  assert.match(r.reasons[0], /exceeds hard limit/);
});

test("blocks when the daily limit would be exceeded", async () => {
  const r = await reviewIntent(baseIntent, { badge: goodBadge, spentTodayMicro: 19_800_000n });
  assert.equal(r.decision, Decision.BLOCK);
  assert.match(r.reasons[0], /daily limit exceeded/);
});

test("blocks non-positive amounts", async () => {
  const r = await reviewIntent({ ...baseIntent, amountMicro: 0n }, { badge: goodBadge, spentTodayMicro: 0n });
  assert.equal(r.decision, Decision.BLOCK);
  assert.match(r.reasons[0], /amount must be positive/);
});

test("countEvidence reports duplicates and missing hashes", () => {
  const counted = countEvidence([
    { id: "a", kind: "quote", hash: "x" },
    { id: "a", kind: "quote", hash: "x" },
    { id: "b", kind: "card" },
  ]);
  assert.equal(counted.presented, 3);
  assert.equal(counted.distinct, 2);
  assert.deepEqual(counted.duplicateIds, ["a"]);
  assert.deepEqual(counted.missingHashIds, ["b"]);
  assert.equal(counted.ok, false);
});

test("audit chain verifies, totals spend, and detects tampering", async () => {
  const chain = new AuditChain();
  await chain.append({ decision: "ALLOW", intentHash: "x", payment: { settled: true, amountMicro: "500000" } });
  await chain.append({ decision: "BLOCK", intentHash: "y" });
  assert.equal((await chain.verify()).ok, true);
  assert.equal(chain.spentLast24h(), 500_000n);
  const tampered = await chain.verifyTamperedCopy();
  assert.equal(tampered.ok, false);
  assert.equal((await chain.verify()).ok, true, "real chain unchanged by tamper test");
});

// --- Parity with the verified TrustGate engine (policy.mjs) ---

test("parity: identical decisions, reasons and intent hashes as policy.mjs", async (t) => {
  const policyPath = join(root, "..", "genlayer", "contests", "concordium", "src", "policy.mjs");
  if (!existsSync(policyPath)) {
    t.skip("policy.mjs not present next to this project; parity checked in the build workspace");
    return;
  }
  const original = await import(policyPath);
  const cases = [
    { intent: baseIntent, context: { badge: goodBadge, spentTodayMicro: 0n } },
    {
      intent: { ...baseIntent, evidence: [baseIntent.evidence[0], baseIntent.evidence[0]] },
      context: { badge: goodBadge, spentTodayMicro: 0n },
    },
    { intent: { ...baseIntent, amountMicro: 5_000_000n }, context: { badge: goodBadge, spentTodayMicro: 0n } },
    {
      intent: { ...baseIntent, amountMicro: 5_000_000n },
      context: {
        badge: goodBadge,
        spentTodayMicro: 0n,
        ownerApproval: { signer: "owner", signatureHex: "ff" },
        verifyApproval: () => true,
      },
    },
    {
      intent: { ...baseIntent, amountMicro: 5_000_000n },
      context: {
        badge: goodBadge,
        spentTodayMicro: 0n,
        ownerApproval: { signer: "owner", signatureHex: "ff" },
        verifyApproval: () => false,
      },
    },
    { intent: baseIntent, context: { badge: { valid: false, status: "Revoked" }, spentTodayMicro: 0n } },
    { intent: baseIntent, context: { badge: goodBadge, spentTodayMicro: 19_800_000n } },
    {
      intent: { ...baseIntent, amountMicro: 100_000_000n },
      context: { badge: goodBadge, spentTodayMicro: 0n, ownerApproval: { signer: "o", signatureHex: "ff" }, verifyApproval: () => true },
    },
  ];
  for (const [i, { intent, context }] of cases.entries()) {
    const expected = original.reviewIntent(intent, context);
    const actual = await reviewIntent(intent, context);
    assert.equal(actual.decision, expected.decision, `case ${i} decision`);
    assert.deepEqual(actual.reasons, expected.reasons, `case ${i} reasons`);
    assert.equal(actual.intentHash, expected.intentHash, `case ${i} intentHash`);
  }
});

// --- Page + site-action integration ---

function collectActions(register) {
  const defs = new Map();
  register({ register: (def) => defs.set(def.name, def) });
  return defs;
}

test("page flow: preview, record, verify, receipt; REVIEW becomes ALLOW after approval", async () => {
  const page = App.page;
  page.resetDemo();

  const preview = await page.previewReview({
    payer: "agent:buyer-001",
    payeeTokenAddress: VENDORS[0].tokenAddress,
    amountMicro: 5_000_000,
    purpose: "bulk data pack",
    evidence: [
      { id: "quote-1", kind: "price-quote", hash: "a".repeat(64) },
      { id: "invoice-1", kind: "invoice", hash: "c".repeat(64) },
    ],
    nonce: "flow-1",
  });
  assert.equal(preview.ok, true);
  assert.equal(preview.decision, "REVIEW");
  assert.equal(page.chain.length, 0, "preview records nothing");

  const recordedReview = await page.recordReview({
    payer: "agent:buyer-001",
    payeeTokenAddress: VENDORS[0].tokenAddress,
    amountMicro: 5_000_000,
    purpose: "bulk data pack",
    evidence: [
      { id: "quote-1", kind: "price-quote", hash: "a".repeat(64) },
      { id: "invoice-1", kind: "invoice", hash: "c".repeat(64) },
    ],
    nonce: "flow-1",
  });
  assert.equal(recordedReview.decision, "REVIEW");
  assert.equal(recordedReview.receipt.seq, 0);
  assert.equal(recordedReview.receipt.payment, null);

  const recordedAllow = await page.recordReview({
    payer: "agent:buyer-001",
    payeeTokenAddress: VENDORS[0].tokenAddress,
    amountMicro: 5_000_000,
    purpose: "bulk data pack",
    evidence: [
      { id: "quote-1", kind: "price-quote", hash: "a".repeat(64) },
      { id: "invoice-1", kind: "invoice", hash: "c".repeat(64) },
    ],
    nonce: "flow-1",
    ownerApproval: { signer: OWNER_ID, intentHash: preview.intentHash },
  });
  assert.equal(recordedAllow.decision, "ALLOW");
  assert.equal(recordedAllow.receipt.seq, 1);
  assert.equal(recordedAllow.receipt.payment.simulated, true);
  assert.equal(recordedAllow.spentTodayMicro, "5000000");

  const verified = await page.verifyChain();
  assert.equal(verified.verified, true);
  assert.equal(verified.entries, 2);

  const receipt = page.getReceipt(1);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.receipt.intentHash, preview.intentHash);
  assert.equal(page.getReceipt(99).ok, false);
});

test("page refuses unknown counterparties without recording", async () => {
  const page = App.page;
  page.resetDemo();
  const refused = await page.recordReview({
    payer: "agent:buyer-001",
    payeeTokenAddress: "agent:not-in-registry",
    amountMicro: 100,
    purpose: "test",
    evidence: [],
  });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /unknown counterparty/);
  assert.equal(page.chain.length, 0);
});

test("site actions match the manifest and the record action is irreversible", async () => {
  const manifest = readJson("agent-manifest.json");
  const defs = collectActions(registerSiteActions);
  assert.deepEqual([...defs.keys()].sort(), [...manifest.actions.agentTools].sort());
  assert.equal(defs.get("record_spend_review").effect, "irreversible");
  for (const name of ["get_spendgate_state", "count_evidence", "preview_spend_review", "verify_audit_chain", "get_receipt"]) {
    assert.equal(defs.get(name).effect, "read", name);
    assert.equal(defs.get(name).inputSchema.type, "object", name);
  }
  App.page.resetDemo();
  const state = defs.get("get_spendgate_state").execute({});
  assert.equal(state.ok, true);
  assert.equal(state.vendors.length, 3);
  const counted = defs.get("count_evidence").execute({ evidence: baseIntent.evidence });
  assert.equal(counted.distinct, 2);
});

test("bridge shares only public reads and previews with zero session spend", async () => {
  const defs = collectActions(registerBridgeActions);
  assert.deepEqual(
    [...defs.keys()].sort(),
    ["count_evidence", "get_spendgate_state", "preview_spend_review", "verify_audit_chain"],
  );
  for (const def of defs.values()) {
    assert.equal(def.effect, "read");
    assert.equal(def.availability, "bridge");
    assert.deepEqual(def.callerOrigins, ["*"]);
  }
  const preview = await defs.get("preview_spend_review").execute({
    payer: "agent:peer-001",
    payeeTokenAddress: VENDORS[0].tokenAddress,
    amountMicro: 500_000,
    purpose: "peer market-data lookup",
    evidence: [baseIntent.evidence[0], baseIntent.evidence[0]],
  });
  assert.equal(preview.decision, "BLOCK");
  assert.match(preview.reasons[0], /duplicate evidence/);
  assert.equal(preview.spentTodayMicro, "0");
});

// --- MVP-profile conformance (spec §2, §3.3, §6) ---

test("conformance: manifest, network and links publish the required artifacts", () => {
  const manifest = readJson("agent-manifest.json");
  assert.equal(manifest.networks.length, 1);
  const entry = manifest.networks[0];
  assert.equal(entry.name, "spendgate_review");
  assert.equal(entry.front_man, "spendgate_reviewer");
  assert.ok(existsSync(join(root, entry.hocon.replace("./", ""))), "network definition file exists");
  assert.ok(manifest.llm_router.base_url, "default router published");
  assert.ok(manifest.llm_router.byok_router, "BYOK router published");
  assert.equal(manifest.peer_policy.mode, "closed");
  assert.equal(manifest.deployment.mode, "static");
  assert.equal(manifest.actions.bridge, "./bridge/action-bridge.html");
  assert.ok(existsSync(join(root, "bridge", "action-bridge.html")));
  assert.ok(existsSync(join(root, "bridge", "agent-manifest.json")));

  const links = readJson("links.json");
  assert.equal(links.version, 1);
  assert.ok("spendgate_review" in links.networks);

  const mcp = readJson("agent-mcp.json");
  assert.equal(mcp.network, "spendgate_review");
  assert.equal(mcp.front_man, "spendgate_reviewer");
});

test("conformance: network validates in the reference runtime with a resolvable front agent", () => {
  const manifest = readJson("agent-manifest.json");
  const config = readJson("spendgate_review.network.json");
  const network = new AgentNetwork(config, "spendgate_review");
  const { errors } = validateNetwork(network);
  assert.deepEqual(errors, []);
  assert.equal(network.findFrontMan(), "spendgate_reviewer");

  const names = config.tools.map((a) => a.name);
  assert.deepEqual(names.sort(), ["audit_keeper", "evidence_counter", "policy_gate", "spendgate_reviewer"]);
  const front = config.tools.find((a) => a.name === "spendgate_reviewer");
  assert.deepEqual([...front.tools].sort(), ["audit_keeper", "evidence_counter", "policy_gate"]);
  for (const agent of config.tools) {
    assert.ok(agent.function.description, `${agent.name} description`);
    assert.equal(agent.function.parameters.type, "object", `${agent.name} parameters`);
    assert.ok(agent.instructions.length > 100, `${agent.name} instructions`);
    for (const ref of agent.tools ?? []) {
      assert.ok(names.includes(ref), `${agent.name} tool ${ref} resolves`);
    }
  }
  assert.deepEqual(config.metadata.sample_queries, manifest.networks[0].sample_queries);
  assert.ok(config.llm_config.model_name, "default model hint present");
});

test("conformance: an invalid network is rejected before any model call", () => {
  const config = readJson("spendgate_review.network.json");
  const manifest = readJson("agent-manifest.json");

  // The reference kernel errors on a missing tool reference.
  const broken = structuredClone(config);
  broken.tools[0].tools = ["missing_agent"];
  const { errors } = validateNetwork(new AgentNetwork(broken, "spendgate_review"));
  assert.ok(errors.length > 0, "missing tool reference must error");

  // Front-agent agreement is enforced against the manifest: renaming the
  // front agent breaks the published front_man contract (the build gate,
  // build_network.mjs --check, rejects such a bundle at publish time).
  const renamed = structuredClone(config);
  renamed.tools[0].name = "renamed_reviewer";
  assert.notEqual(
    new AgentNetwork(renamed, "spendgate_review").findFrontMan(),
    manifest.networks[0].front_man,
    "renamed front agent must not match the manifest front_man",
  );
  assert.equal(
    new AgentNetwork(config, "spendgate_review").findFrontMan(),
    manifest.networks[0].front_man,
    "published network front agent matches the manifest",
  );
});

test("conformance: runtime is bundled and the page mounts it", () => {
  for (const file of ["runtime/index.js", "runtime/engine.js", "runtime/kernel.js", "runtime/LICENSE.txt", "site.js", "site-actions.js", "index.html"]) {
    assert.ok(existsSync(join(root, file)), file);
  }
  const html = readFileSync(join(root, "index.html"), "utf8");
  assert.match(html, /id="agent-app"/);
  assert.match(html, /data-ns-slot="settings"/, "BYOK settings mount present");
  assert.match(html, /src="site\.js"/);
  const siteJs = readFileSync(join(root, "site.js"), "utf8");
  assert.match(siteJs, /runtime\/index\.js/);
});
