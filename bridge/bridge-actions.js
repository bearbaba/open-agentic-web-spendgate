// The read actions SpendGate shares with other agent sites, through its
// action bridge. bridge/agent-manifest.json loads this module in the bridge
// frame, which has no review console. So it builds fresh core state: the
// public policy and demo registry, zero session spend, and an empty audit
// chain. Each action keeps the name the page's own action has
// (site-actions.js), so the network's instructions fit both.
//
// Peer sites get grounded verdict previews and evidence counts. Recording
// a receipt and reading a visitor's session receipts stay on the SpendGate
// page itself: a peer can preview a spend here, but only the visitor on
// SpendGate's own page can record it.
import {
  AuditChain,
  DEMO_EVIDENCE,
  OWNER_ID,
  POLICY,
  VENDORS,
  countEvidence,
  microToUsd,
  reviewIntent,
  vendorByTokenAddress,
} from "../js/spend-core.js";

class BridgeActions {
  /**
   * The sites allowed to call these actions. These reads return only what
   * the public SpendGate page shows (policy, demo registry, demo evidence)
   * plus pure computations over caller-supplied intents, so "*" is safe:
   * no visitor session data, receipts or spend history is shared.
   */
  static CALLERS = ["*"];

  static registerActions(actions) {
    actions.register(BridgeActions.readStateAction());
    actions.register(BridgeActions.countEvidenceAction());
    actions.register(BridgeActions.previewReviewAction());
    actions.register(BridgeActions.verifyChainAction());
  }

  static evidenceField() {
    return {
      type: "array",
      maxItems: 10,
      description: "Evidence items {id, kind, hash}. Use demoEvidence from website_get_spendgate_state for quote-1, card-1 or invoice-1.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "kind"],
        properties: {
          id: { type: "string", minLength: 1, maxLength: 80, description: "Evidence id, unique per item." },
          kind: {
            type: "string",
            enum: ["price-quote", "agent-card", "invoice", "delivery-proof", "other"],
            description: "Evidence kind.",
          },
          hash: { type: "string", maxLength: 128, description: "SHA-256 content hash. Policy BLOCKs items without one." },
        },
      },
    };
  }

  static readStateAction() {
    return {
      name: "get_spendgate_state",
      description:
        "Read SpendGate's policy limits, demo counterparty registry with badge status, demo evidence items and owner id, as shared with peer agent sites. Session spend here is zero and the audit chain is the bridge's empty chain: recording receipts and reading session receipts happen on the SpendGate page.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: BridgeActions.readState,
    };
  }

  static readState() {
    return {
      ok: true,
      site: "SpendGate — Agentic Web Spend Review",
      scope: "bridge (peer-site reads): public policy and demo registry only; session spend 0; recording stays on the SpendGate page",
      demoNote: "Demo registry and simulated settlement. SpendGate reviews spend intents; it never moves money.",
      unit: "Amounts are integer micro-units. 1 USD = 1,000,000 micro.",
      policy: {
        autoLimitMicro: String(POLICY.autoLimitMicro),
        autoLimitUsd: microToUsd(POLICY.autoLimitMicro),
        hardLimitMicro: String(POLICY.hardLimitMicro),
        hardLimitUsd: microToUsd(POLICY.hardLimitMicro),
        dailyLimitMicro: String(POLICY.dailyLimitMicro),
        dailyLimitUsd: microToUsd(POLICY.dailyLimitMicro),
        minDistinctEvidence: POLICY.minDistinctEvidence,
        requireValidBadge: POLICY.requireValidBadge,
      },
      ownerId: OWNER_ID,
      vendors: VENDORS.map((v) => ({
        id: v.id,
        name: v.name,
        tokenAddress: v.tokenAddress,
        wallet: v.wallet,
        badge: { valid: v.badge.valid, status: v.badge.status, reason: v.badge.reason ?? null },
        note: v.note,
      })),
      demoEvidence: DEMO_EVIDENCE.map(({ id, kind, hash, text }) => ({ id, kind, hash, text })),
      session: { spentMicro: "0", spentUsd: 0, chainLength: 0, chainRoot: new AuditChain().root },
      cannotDo: [
        "Pay anyone or move money",
        "Record a receipt from a peer site (recording happens on the SpendGate page)",
        "Read a SpendGate visitor's session receipts from a peer site",
      ],
    };
  }

  static countEvidenceAction() {
    return {
      name: "count_evidence",
      description:
        "Count distinct evidence ids, list duplicate ids and items missing a content hash, and say whether the distinct minimum is met. Pure computation over the caller's evidence; changes nothing.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["evidence"],
        properties: { evidence: BridgeActions.evidenceField() },
      },
      execute: (args) => {
        if (!args || !Array.isArray(args.evidence)) return { ok: false, reason: "evidence must be an array of {id, kind, hash}" };
        return { ok: true, ...countEvidence(args.evidence) };
      },
    };
  }

  static previewReviewAction() {
    return {
      name: "preview_spend_review",
      description:
        "Run SpendGate's deterministic Policy Gate on a spend intent for a peer agent site, assuming zero session spend. Returns decision ALLOW, REVIEW or BLOCK with exact policy reasons and the intentHash. Records nothing: to record the receipt, the visitor uses the SpendGate page.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["payer", "payeeTokenAddress", "amountMicro", "purpose", "evidence"],
        properties: {
          payer: { type: "string", minLength: 1, maxLength: 80, description: "Payer agent id." },
          payeeTokenAddress: {
            type: "string",
            enum: VENDORS.map((v) => v.tokenAddress),
            description: "Counterparty agent id from website_get_spendgate_state.",
          },
          payeeWallet: { type: "string", maxLength: 80, description: "Payee wallet id. Optional." },
          amountMicro: {
            type: "integer",
            minimum: 0,
            maximum: 100000000000,
            description: "Amount in integer micro-units. 1 USD = 1000000.",
          },
          purpose: { type: "string", minLength: 1, maxLength: 200, description: "What the spend is for." },
          evidence: BridgeActions.evidenceField(),
          nonce: { type: "string", maxLength: 80, description: "Intent nonce." },
          ownerApproval: {
            type: "object",
            additionalProperties: false,
            required: ["signer", "intentHash"],
            description: "Owner approval bound to a REVIEW preview's intentHash.",
            properties: {
              signer: { type: "string", minLength: 1, maxLength: 80, description: "Approving owner id." },
              intentHash: { type: "string", minLength: 64, maxLength: 64, description: "Intent hash (64 hex chars) from the REVIEW preview." },
            },
          },
        },
      },
      execute: BridgeActions.previewReview,
    };
  }

  static async previewReview(args) {
    const vendor = vendorByTokenAddress(args?.payeeTokenAddress);
    if (!vendor) {
      return { ok: false, reason: `unknown counterparty "${args?.payeeTokenAddress}"; use a tokenAddress from website_get_spendgate_state` };
    }
    let amountMicro;
    try {
      amountMicro = BigInt(args.amountMicro);
    } catch {
      return { ok: false, reason: "amountMicro must be an integer" };
    }
    const intent = {
      payer: String(args.payer ?? "agent:buyer-001"),
      payeeTokenAddress: vendor.tokenAddress,
      payeeWallet: String(args.payeeWallet ?? vendor.wallet),
      amountMicro,
      purpose: String(args.purpose ?? "").trim(),
      evidence: (Array.isArray(args.evidence) ? args.evidence : []).map((e) => ({
        id: e.id,
        kind: e.kind,
        ...(e.hash ? { hash: String(e.hash) } : {}),
      })),
      nonce: String(args.nonce ?? "bridge-1"),
    };
    if (!intent.purpose) return { ok: false, reason: "purpose is required" };
    const result = await reviewIntent(intent, {
      badge: vendor.badge,
      spentTodayMicro: 0n,
      ownerApproval: args.ownerApproval ?? null,
    });
    return {
      ok: true,
      decision: result.decision,
      reasons: result.reasons,
      intentHash: result.intentHash,
      nonce: intent.nonce,
      vendorName: vendor.name,
      badge: { valid: vendor.badge.valid, status: vendor.badge.status },
      amountMicro: String(intent.amountMicro),
      amountUsd: microToUsd(intent.amountMicro),
      evidenceCount: countEvidence(intent.evidence),
      spentTodayMicro: "0",
      requiresOwnerApproval: result.decision === "REVIEW",
      ownerId: OWNER_ID,
      recorded: false,
      scope: "bridge preview with zero session spend; record the receipt on the SpendGate page",
    };
  }

  static verifyChainAction() {
    return {
      name: "verify_audit_chain",
      description:
        "Verify the bridge's audit chain (empty by design: peer sites share no session receipts). To verify a visitor's recorded receipts, use the SpendGate page. Changes nothing.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.CALLERS,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: async () => {
        const result = await new AuditChain().verify();
        return { ok: true, verified: result.ok, entries: result.entries, root: result.root, scope: "bridge chain (empty); session receipts live on the SpendGate page" };
      },
    };
  }
}

export const registerActions = BridgeActions.registerActions;
