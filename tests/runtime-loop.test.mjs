// Runtime-loop checks: the real reference runtime drives the published
// network with a scripted model (no LLM provider is called). These tests
// prove the agent loop delegates to specialists, executes the website_*
// tools, honors the irreversible-action confirmation, and lands verdicts
// from the deterministic core — the same path a visitor's browser runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ActionRegistry } from "../runtime/actions.js";
import { AgentNetwork } from "../runtime/kernel.js";
import { runAgent } from "../runtime/runner.js";
import { TraceBus } from "../runtime/trace.js";
import { ScriptedModel } from "./scripted_model.mjs";
import { registerActions } from "../site-actions.js";
import { registerActions as registerBridgeActions } from "../bridge/bridge-actions.js";
import { App } from "../js/app.js";
import { DEMO_EVIDENCE, VENDORS } from "../js/spend-core.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "http://localhost:8080";

function load() {
  const config = JSON.parse(readFileSync(join(root, "spendgate_review.network.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(join(root, "agent-manifest.json"), "utf8"));
  return { config, manifest, network: new AgentNetwork(config, "spendgate_review") };
}

async function registry() {
  const reg = new ActionRegistry();
  await registerActions({ register: reg.register.bind(reg, { base: BASE, network: "spendgate_review" }) });
  return reg;
}

function context(loaded, reg, model, confirm) {
  return {
    network: loaded.network,
    manifest: loaded.manifest,
    actions: reg,
    baseOrigin: BASE,
    displayOrigin: new URL(BASE).host,
    trace: new TraceBus(),
    isTop: true,
    frontMan: loaded.network.findFrontMan(),
    history: [],
    llm: model,
    confirmWebsiteActions: confirm,
    slyData: {},
    composition: {
      remoteCalls: 0,
      peerCalls: new Map(),
      maxRemoteCalls: 4,
      maxCallsPerPeer: 1,
      agentCalls: 0,
      maxAgentCalls: 24,
      deadline: Date.now() + 90_000,
    },
  };
}

const approve = async () => true;
const decline = async () => false;

const evidence = DEMO_EVIDENCE.slice(0, 2).map(({ id, kind, hash }) => ({ id, kind, hash }));
const intentArgs = {
  payer: "agent:buyer-001",
  payeeTokenAddress: VENDORS[0].tokenAddress,
  amountMicro: 500_000,
  purpose: "market-data lookup",
  evidence,
  nonce: "loop-1",
};

test("runtime loop: front agent delegates to policy_gate, previews ALLOW, records after confirmation", async () => {
  App.page.resetDemo();
  const loaded = load();
  const model = new ScriptedModel([
    { tool: "website_get_spendgate_state", arguments: {} },
    {
      tool: "policy_gate",
      arguments: {
        request:
          "Preview this spend: payer agent:buyer-001, payee agent:data-seller-001, amountMicro 500000, purpose market-data lookup, evidence quote-1 and card-1 with their demo hashes, nonce loop-1.",
      },
    },
    { tool: "website_preview_spend_review", arguments: intentArgs },
    { text: "Policy Gate verdict: ALLOW. Reasons: within policy: badge valid, evidence distinct, amount within auto-limit." },
    { tool: "website_record_spend_review", arguments: intentArgs },
    { text: "Recorded. Verdict ALLOW, receipt recorded in the audit chain. Settlement simulated; no money moved." },
  ]);
  const ctx = context(loaded, await registry(), model, approve);
  const result = await runAgent(ctx, ctx.frontMan, "Review a 0.5 USD payment to the Data Seller Agent and record it.", null, []);

  const offered = model.toolNames(0);
  for (const name of ["evidence_counter", "policy_gate", "audit_keeper", "website_preview_spend_review", "website_record_spend_review", "render_cruse"]) {
    assert.ok(offered.includes(name), `front agent offered ${name}`);
  }
  const previewResult = model.toolResults(3)[0];
  assert.equal(previewResult.status, "succeeded");
  assert.match(JSON.stringify(previewResult), /"decision":"ALLOW"/);
  assert.match(result.text, /ALLOW/);
  assert.equal(App.page.chain.length, 1);
  assert.equal(App.page.chain.entries[0].decision, "ALLOW");
  assert.equal(App.page.chain.entries[0].payment.simulated, true);
});

test("runtime loop: declining the record confirmation records nothing", async () => {
  App.page.resetDemo();
  const loaded = load();
  const model = new ScriptedModel([
    { tool: "website_record_spend_review", arguments: intentArgs },
    { text: "The visitor declined, so nothing was recorded." },
  ]);
  const ctx = context(loaded, await registry(), model, decline);
  const result = await runAgent(ctx, ctx.frontMan, "Record this review.", null, []);
  assert.match(result.text, /declined/);
  assert.equal(App.page.chain.length, 0);
});

test("bridge actions register in the real registry and preview for a peer caller", async () => {
  const reg = new ActionRegistry();
  const scope = { base: `${BASE}/bridge`, network: "spendgate_review" };
  await registerBridgeActions({ register: reg.register.bind(reg, scope) });
  const catalog = reg.catalog(scope);
  assert.deepEqual(
    catalog.map((a) => a.name).sort(),
    ["count_evidence", "get_spendgate_state", "preview_spend_review", "verify_audit_chain"],
  );
  const previewRef = catalog.find((a) => a.name === "preview_spend_review").ref;
  const plan = reg.prepare({ kind: "action", action: previewRef, arguments: intentArgs });
  const receipts = await reg.execute(plan, approve, "bridge-test");
  assert.equal(receipts[0].result.decision, "ALLOW");
  assert.equal(receipts[0].result.recorded, false);
});

test("runtime loop: evidence_counter delegation counts duplicates distinctly", async () => {
  App.page.resetDemo();
  const loaded = load();
  const duplicate = [evidence[0], evidence[0]];
  const model = new ScriptedModel([
    { tool: "evidence_counter", arguments: { request: "Count this evidence: quote-1 presented twice." } },
    { tool: "website_count_evidence", arguments: { evidence: duplicate } },
    { text: "Count: 2 presented, 1 distinct, duplicateIds [quote-1]." },
    { text: "The Evidence Counter reports 2 presented and 1 distinct: quote-1 is duplicated, so the Policy Gate would BLOCK this spend." },
  ]);
  const ctx = context(loaded, await registry(), model, approve);
  const result = await runAgent(ctx, ctx.frontMan, "What happens if the same evidence item is presented twice?", null, []);
  const countResult = model.toolResults(2)[0];
  assert.equal(countResult.status, "succeeded");
  assert.match(JSON.stringify(countResult), /"distinct":1/);
  assert.match(result.text, /BLOCK/);
});
