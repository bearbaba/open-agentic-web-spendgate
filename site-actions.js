// Registers SpendGate's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the
// names in "actions.agentTools" become model tools, called website_<name>.
//
// Every action wraps an App.page method, so the assistant and the manual
// console share one deterministic policy engine (js/spend-core.js). The
// runtime validates arguments against inputSchema before execute runs, and
// asks the visitor to confirm the "irreversible" record action first.
// Operations return {ok: false, reason} when they refuse input, before
// changing anything.
import { App } from "./js/app.js";
import { VENDORS } from "./js/spend-core.js";

class SiteActions {
  static registerActions(actions) {
    actions.register(SiteActions.readStateAction());
    actions.register(SiteActions.countEvidenceAction());
    actions.register(SiteActions.previewReviewAction());
    actions.register(SiteActions.recordReviewAction());
    actions.register(SiteActions.verifyChainAction());
    actions.register(SiteActions.getReceiptAction());
  }

  static evidenceField() {
    return {
      type: "array",
      maxItems: 10,
      description:
        "Evidence items for the spend. Each needs id and kind; hash is the item's SHA-256 content hash (64 hex chars). Use demoEvidence from website_get_spendgate_state when the visitor names quote-1, card-1 or invoice-1. Duplicate ids are a policy BLOCK, so never repeat an id to reach the minimum.",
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
          hash: {
            type: "string",
            maxLength: 128,
            description: "SHA-256 content hash of the evidence. Policy BLOCKs items without one.",
          },
        },
      },
    };
  }

  static intentProperties() {
    return {
      payer: {
        type: "string",
        minLength: 1,
        maxLength: 80,
        description: "Payer agent id. Use agent:buyer-001 unless the visitor gives another.",
      },
      payeeTokenAddress: {
        type: "string",
        enum: VENDORS.map((v) => v.tokenAddress),
        description: "Counterparty agent id from website_get_spendgate_state. Badge status is resolved by the site, never by you.",
      },
      payeeWallet: {
        type: "string",
        maxLength: 80,
        description: "Payee wallet id. Optional; the site fills the registry wallet when omitted.",
      },
      amountMicro: {
        type: "integer",
        minimum: 0,
        maximum: 100000000000,
        description: "Amount in integer micro-units. 1 USD = 1000000. Examples: 0.5 USD = 500000, 5 USD = 5000000.",
      },
      purpose: {
        type: "string",
        minLength: 1,
        maxLength: 200,
        description: "What the spend is for, in the visitor's words.",
      },
      evidence: SiteActions.evidenceField(),
      nonce: {
        type: "string",
        maxLength: 80,
        description: "Intent nonce. Reuse the nonce from the preview result when recording or when adding owner approval, so the intent hash stays the same.",
      },
      ownerApproval: {
        type: "object",
        additionalProperties: false,
        required: ["signer", "intentHash"],
        description:
          "Owner approval for an above-auto-limit spend. signer must be the ownerId from website_get_spendgate_state and intentHash must be the exact intentHash from the REVIEW preview. Only include this after the owner explicitly approves that intent hash.",
        properties: {
          signer: { type: "string", minLength: 1, maxLength: 80, description: "Approving owner id." },
          intentHash: { type: "string", minLength: 64, maxLength: 64, description: "Intent hash (64 hex chars) from the REVIEW preview. Policy verifies it matches the intent exactly." },
        },
      },
    };
  }

  static intentSchema() {
    return {
      type: "object",
      additionalProperties: false,
      required: ["payer", "payeeTokenAddress", "amountMicro", "purpose", "evidence"],
      properties: SiteActions.intentProperties(),
    };
  }

  static readStateAction() {
    return {
      name: "get_spendgate_state",
      description:
        "Read SpendGate's policy limits (micro-units and USD), the demo counterparty registry with badge status, demo evidence items with hashes, the owner id for approvals, session spend so far, audit chain length and root, and what SpendGate cannot do. Call this first in every review turn: limits, badges and spend change as receipts are recorded.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.readState(),
    };
  }

  static countEvidenceAction() {
    return {
      name: "count_evidence",
      description:
        "Count distinct evidence ids, list duplicate ids and items missing a content hash, and say whether the distinct minimum is met. Changes nothing. This is the Evidence Counter's grounded count; report its numbers exactly.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["evidence"],
        properties: { evidence: SiteActions.evidenceField() },
      },
      execute: (args) => App.page.countEvidenceAction(args),
    };
  }

  static previewReviewAction() {
    return {
      name: "preview_spend_review",
      description:
        "Run the deterministic Policy Gate on a spend intent without recording anything. Returns decision ALLOW, REVIEW or BLOCK, the exact policy reasons, the intentHash, evidence counts and session spend. The verdict comes only from this result; never decide or soften it yourself. REVIEW means the amount is above the auto-limit and needs owner approval bound to the returned intentHash.",
      effect: "read",
      inputSchema: SiteActions.intentSchema(),
      execute: (args) => App.page.previewReview(args),
    };
  }

  static recordReviewAction() {
    return {
      name: "record_spend_review",
      description:
        "Record a spend review in SpendGate's hash-chained audit log. The site re-runs the policy check, appends the verdict (ALLOW, REVIEW or BLOCK) as a receipt, and updates session spend on ALLOW. The browser asks the visitor to confirm before this runs. No money moves: ALLOW settlement is simulated. Call preview first and pass the same arguments, including the preview nonce. Returns the receipt with its seq and hash.",
      // "irreversible" makes the runtime open a confirmation dialog before execute runs.
      effect: "irreversible",
      inputSchema: SiteActions.intentSchema(),
      execute: (args) => App.page.recordReview(args),
    };
  }

  static verifyChainAction() {
    return {
      name: "verify_audit_chain",
      description:
        "Verify SpendGate's hash-chained audit log end to end. Returns verified true with entry count and chain root, or verified false with the first broken entry. Changes nothing.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.verifyChain(),
    };
  }

  static getReceiptAction() {
    return {
      name: "get_receipt",
      description:
        "Fetch one recorded audit receipt by its sequence number (seq from a record result or the chain length in website_get_spendgate_state). Returns the full receipt: decision, reasons, intentHash, badge, payment and chain hash. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["seq"],
        properties: {
          seq: { type: "integer", minimum: 0, maximum: 100000, description: "Receipt sequence number." },
        },
      },
      execute: (args) => App.page.getReceipt(args.seq),
    };
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
