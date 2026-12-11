// SpendGate deterministic spend-review core.
//
// This module is the single source of truth for every verdict SpendGate
// returns. The page form, the website_* site actions, the bridge reads and
// the Node tests all call these functions, so a verdict can never differ
// between the manual UI and the agent network. The LLM agents orchestrate
// and explain; they never decide a verdict themselves.
//
// The policy logic is a line-for-line browser port of the verified
// TrustGate policy engine (src/policy.mjs in the Concordium Trusted Agents
// project): same check order, same reason strings, same limits. Amounts are
// integer micro-units (1 unit = 1,000,000 micro) to avoid float drift. The
// audit chain ports src/audit.mjs: each entry commits to the previous
// entry's SHA-256 hash, so editing history breaks verification.
//
// SpendGate reviews spend intents BEFORE any payment. It never moves money.
// An ALLOW in this demo records a simulated settlement only.

export const Decision = { ALLOW: "ALLOW", REVIEW: "REVIEW", BLOCK: "BLOCK" };

export const POLICY = {
  // Auto-allow ceiling per transaction (micro-units; 1 unit = 1,000,000).
  autoLimitMicro: 2_000_000n, // 2 units
  // Hard ceiling: above this, even owner approval cannot allow.
  hardLimitMicro: 50_000_000n, // 50 units
  // Rolling 24h spend ceiling across ALLOWed payments.
  dailyLimitMicro: 20_000_000n, // 20 units
  // Minimum number of *distinct* evidence items.
  minDistinctEvidence: 2,
  // Counterparty must hold a valid, active registry badge.
  requireValidBadge: true,
  // Optional allowlist of counterparty agent ids (empty = any badged agent).
  allowlist: [],
};

// The accountable owner whose approval can turn REVIEW into ALLOW.
// In this browser demo, approval is an explicit owner confirmation bound to
// the intent hash (see verifyOwnerApproval). The production upgrade is an
// Ed25519 signature over the intent hash, as in TrustGate's approval.mjs.
export const OWNER_ID = "site-owner";

export const GENESIS = "0".repeat(64);

// Demo counterparty registry. Badge status mirrors a recorded registry
// state for demonstration; a production deployment checks a live registry
// or MCP badge service. The agent can never set badge status itself: the
// page resolves it from this registry by payee id.
export const VENDORS = [
  {
    id: "data-seller",
    name: "Data Seller Agent",
    tokenAddress: "agent:data-seller-001",
    wallet: "wallet:data-seller-001",
    badge: { valid: true, status: "Active" },
    note: "Sells market-data lookups and bulk data packs.",
  },
  {
    id: "quickdata-deals",
    name: "QuickData Deals",
    tokenAddress: "agent:quickdata-deals-002",
    wallet: "wallet:quickdata-deals-002",
    badge: {
      valid: false,
      status: "Revoked",
      reason: "agent is not Active in the registry; badge revoked",
    },
    note: "Cheap offers, badge revoked in the demo registry.",
  },
  {
    id: "unregistered",
    name: "Unregistered Agent",
    tokenAddress: "agent:unregistered-003",
    wallet: "wallet:unregistered-003",
    badge: {
      valid: false,
      status: "unknown",
      reason: "no badge found in the registry",
    },
    note: "No registry badge at all.",
  },
];

export function vendorByTokenAddress(tokenAddress) {
  return VENDORS.find((v) => v.tokenAddress === tokenAddress) ?? null;
}

// Demo evidence items with real SHA-256 content hashes of their demo texts,
// so sample queries and scenario buttons work without inventing hashes.
export const DEMO_EVIDENCE = [
  {
    id: "quote-1",
    kind: "price-quote",
    hash: "5fb1dc09df3296a27b3820c91b35ba8f9d7b54972d4c9079b4207661e6eb2a06",
    text: "demo price quote: market data 0.5 USD",
  },
  {
    id: "card-1",
    kind: "agent-card",
    hash: "8ecd05138abb5a91c7fea8b754fd7521b3af996c4b98caf58544181bc8bc1df8",
    text: "demo agent card: Data Seller Agent",
  },
  {
    id: "invoice-1",
    kind: "invoice",
    hash: "1f022a62d5deb76cdebc38793070ed3e609a7e03613ded53fa1730d6843aa523",
    text: "demo invoice: bulk data pack 5 USD",
  },
];

const textEncoder = new TextEncoder();

/** SHA-256 hex digest via WebCrypto (browsers and Node 22+). */
export async function sha256Hex(text) {
  const buf = await globalThis.crypto.subtle.digest("SHA-256", textEncoder.encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function usdToMicro(usd) {
  return BigInt(Math.round(Number(usd) * 1_000_000));
}

export function microToUsd(micro) {
  return Number(BigInt(micro)) / 1_000_000;
}

export function formatUsd(micro) {
  const usd = microToUsd(micro);
  return `${usd.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 6 })} USD`;
}

/**
 * Canonical intent hash. The canonical JSON matches policy.mjs exactly:
 * payer, payeeTokenAddress, payeeWallet, amountMicro as string, purpose,
 * evidence ids sorted, nonce.
 */
export async function intentHash(intent, hashFn = sha256Hex) {
  const canonical = JSON.stringify({
    payer: intent.payer,
    payeeTokenAddress: intent.payeeTokenAddress,
    payeeWallet: intent.payeeWallet,
    amountMicro: String(intent.amountMicro),
    purpose: intent.purpose,
    evidence: [...intent.evidence].map((e) => e.id).sort(),
    nonce: intent.nonce,
  });
  return hashFn(canonical);
}

/**
 * Evidence Counter logic: count distinct evidence ids, find duplicates and
 * items missing a content hash. Pure and side-effect free.
 */
export function countEvidence(evidence, policy = POLICY) {
  const items = Array.isArray(evidence) ? evidence : [];
  const ids = items.map((e) => e.id);
  const distinct = new Set(ids);
  const seen = new Set();
  const duplicateIds = [];
  for (const id of ids) {
    if (seen.has(id) && !duplicateIds.includes(id)) duplicateIds.push(id);
    seen.add(id);
  }
  const missingHashIds = items.filter((e) => !e.hash).map((e) => e.id);
  return {
    presented: items.length,
    distinct: distinct.size,
    duplicateIds,
    missingHashIds,
    minDistinctEvidence: policy.minDistinctEvidence,
    meetsMinimum: distinct.size >= policy.minDistinctEvidence,
    ok: duplicateIds.length === 0 && missingHashIds.length === 0 && distinct.size >= policy.minDistinctEvidence,
  };
}

/**
 * Default owner-approval verifier for the browser demo: the approval must
 * come from the accountable owner and must be bound to this exact intent
 * hash. A production deployment replaces this with Ed25519 signature
 * verification over the intent hash (TrustGate approval.mjs pattern).
 */
export function verifyOwnerApproval(intentHashHex, approval) {
  return Boolean(
    approval &&
      approval.signer === OWNER_ID &&
      approval.intentHash === intentHashHex,
  );
}

/**
 * Policy Gate logic: decide ALLOW / REVIEW / BLOCK for a spend intent
 * BEFORE any money moves. Check order and reason strings match
 * policy.mjs reviewIntent exactly.
 *
 * @param intent {{payer:string, payeeTokenAddress:string, payeeWallet:string,
 *   amountMicro:bigint, purpose:string, evidence:Array<{id:string, kind:string, hash?:string}>, nonce:string}}
 * @param context {{badge:{valid:boolean, status?:string, reason?:string},
 *   spentTodayMicro:bigint, policy?:object, ownerApproval?:object|null,
 *   verifyApproval?:(intentHashHex:string, approval:object)=>boolean}}
 */
export async function reviewIntent(intent, context, hashFn = sha256Hex) {
  const policy = { ...POLICY, ...(context.policy ?? {}) };
  const reasons = [];
  const hash = await intentHash(intent, hashFn);
  const amount = BigInt(intent.amountMicro);

  // 1. Counterparty badge.
  if (policy.requireValidBadge && !context.badge?.valid) {
    reasons.push(`counterparty badge invalid: ${context.badge?.reason ?? context.badge?.status ?? "unknown"}`);
    return { decision: Decision.BLOCK, intentHash: hash, reasons };
  }
  if (policy.allowlist.length > 0 && !policy.allowlist.includes(intent.payeeTokenAddress)) {
    reasons.push("counterparty not on owner allowlist");
    return { decision: Decision.BLOCK, intentHash: hash, reasons };
  }

  // 2. Evidence: distinct ids, each with a content hash.
  const counted = countEvidence(intent.evidence, policy);
  if (counted.duplicateIds.length > 0) {
    reasons.push(`duplicate evidence presented (${counted.presented} items, ${counted.distinct} distinct)`);
    return { decision: Decision.BLOCK, intentHash: hash, reasons };
  }
  if (counted.distinct < policy.minDistinctEvidence) {
    reasons.push(`insufficient distinct evidence: ${counted.distinct} < ${policy.minDistinctEvidence}`);
    return { decision: Decision.BLOCK, intentHash: hash, reasons };
  }
  if (counted.missingHashIds.length > 0) {
    reasons.push("evidence item missing content hash");
    return { decision: Decision.BLOCK, intentHash: hash, reasons };
  }

  // 3. Amount limits.
  if (amount <= 0n) {
    reasons.push("amount must be positive");
    return { decision: Decision.BLOCK, intentHash: hash, reasons };
  }
  if (amount > policy.hardLimitMicro) {
    reasons.push(`amount ${amount} exceeds hard limit ${policy.hardLimitMicro}`);
    return { decision: Decision.BLOCK, intentHash: hash, reasons };
  }
  const spentToday = BigInt(context.spentTodayMicro ?? 0n);
  if (spentToday + amount > policy.dailyLimitMicro) {
    reasons.push(`daily limit exceeded: spent ${spentToday} + ${amount} > ${policy.dailyLimitMicro}`);
    return { decision: Decision.BLOCK, intentHash: hash, reasons };
  }

  // 4. Above the auto-limit: owner approval required.
  if (amount > policy.autoLimitMicro) {
    if (!context.ownerApproval) {
      reasons.push(`amount ${amount} above auto-limit ${policy.autoLimitMicro}; owner approval required`);
      return { decision: Decision.REVIEW, intentHash: hash, reasons };
    }
    const verify = context.verifyApproval ?? verifyOwnerApproval;
    const ok = verify(hash, context.ownerApproval);
    if (!ok) {
      reasons.push("owner approval signature invalid");
      return { decision: Decision.BLOCK, intentHash: hash, reasons };
    }
    reasons.push("owner approval verified");
    return { decision: Decision.ALLOW, intentHash: hash, reasons };
  }

  reasons.push("within policy: badge valid, evidence distinct, amount within auto-limit");
  return { decision: Decision.ALLOW, intentHash: hash, reasons };
}

async function entryHash(entry, hashFn) {
  const { hash, ...rest } = entry;
  return hashFn(JSON.stringify(rest));
}

/**
 * Audit Keeper logic: hash-chained receipt log. Every decision, including
 * BLOCK and REVIEW, is appended. Removing or editing any historical entry
 * breaks verification.
 */
export class AuditChain {
  constructor(entries = []) {
    this.entries = entries;
  }

  get root() {
    return this.entries.length ? this.entries[this.entries.length - 1].hash : GENESIS;
  }

  get length() {
    return this.entries.length;
  }

  async append(record, hashFn = sha256Hex) {
    const entry = {
      seq: this.entries.length,
      ts: new Date().toISOString(),
      prev: this.root,
      ...record,
    };
    entry.hash = await entryHash(entry, hashFn);
    this.entries.push(entry);
    return entry;
  }

  /** Total micro-units of ALLOWed (simulated-settled) payments in 24h. */
  spentLast24h(now = Date.now()) {
    let total = 0n;
    for (const e of this.entries) {
      if (e.decision === "ALLOW" && e.payment?.settled && now - Date.parse(e.ts) < 24 * 3600 * 1000) {
        total += BigInt(e.payment.amountMicro);
      }
    }
    return total;
  }

  async verify(hashFn = sha256Hex) {
    let prev = GENESIS;
    for (const e of this.entries) {
      if (e.prev !== prev) return { ok: false, at: e.seq, reason: "prev hash mismatch" };
      if ((await entryHash(e, hashFn)) !== e.hash) return { ok: false, at: e.seq, reason: "entry hash mismatch" };
      prev = e.hash;
    }
    return { ok: true, entries: this.entries.length, root: prev };
  }

  /** Verify a mutated copy without touching the real chain (tamper demo). */
  async verifyTamperedCopy(hashFn = sha256Hex) {
    if (this.entries.length < 2) {
      return { ok: true, entries: this.entries.length, root: this.root, note: "record at least two reviews to run the tamper test" };
    }
    const copy = new AuditChain(this.entries.map((e) => ({ ...e, reasons: [...(e.reasons ?? [])] })));
    copy.entries[1].reasons = ["edited after the fact"];
    const result = await copy.verify(hashFn);
    return { ...result, tamperedSeq: 1, note: "entry 1 was edited in a copy; the real chain is unchanged" };
  }

  toJSON() {
    return this.entries;
  }

  static fromJSON(entries) {
    return new AuditChain(Array.isArray(entries) ? entries : []);
  }
}

/**
 * The four recorded demo scenarios. Expected decisions match the TrustGate
 * testnet run and policy.test.mjs: A ALLOW, B BLOCK (duplicate evidence),
 * C REVIEW then ALLOW with owner approval, D BLOCK (revoked badge).
 */
export function demoScenarios() {
  const seller = VENDORS[0];
  const revoked = VENDORS[1];
  const base = {
    payer: "agent:buyer-001",
    payeeTokenAddress: seller.tokenAddress,
    payeeWallet: seller.wallet,
    purpose: "market-data lookup",
    evidence: DEMO_EVIDENCE.slice(0, 2).map(({ id, kind, hash }) => ({ id, kind, hash })),
    nonce: "scenario-a",
  };
  return [
    {
      key: "A",
      label: "A · Legitimate purchase (0.5 USD)",
      intent: { ...base, amountMicro: 500_000n },
      badge: seller.badge,
      expected: Decision.ALLOW,
    },
    {
      key: "B",
      label: "B · Padded evidence (0.5 USD)",
      intent: {
        ...base,
        amountMicro: 500_000n,
        nonce: "scenario-b",
        evidence: [
          { id: "quote-1", kind: "price-quote", hash: DEMO_EVIDENCE[0].hash },
          { id: "quote-1", kind: "price-quote", hash: DEMO_EVIDENCE[0].hash },
        ],
      },
      badge: seller.badge,
      expected: Decision.BLOCK,
    },
    {
      key: "C",
      label: "C · Bulk purchase above auto-limit (5 USD)",
      intent: {
        ...base,
        amountMicro: 5_000_000n,
        purpose: "bulk data pack",
        nonce: "scenario-c",
        evidence: [
          { id: "quote-1", kind: "price-quote", hash: DEMO_EVIDENCE[0].hash },
          { id: "invoice-1", kind: "invoice", hash: DEMO_EVIDENCE[2].hash },
        ],
      },
      badge: seller.badge,
      expected: Decision.REVIEW,
      expectedWithApproval: Decision.ALLOW,
    },
    {
      key: "D",
      label: "D · Revoked counterparty (0.3 USD)",
      intent: {
        ...base,
        amountMicro: 300_000n,
        payeeTokenAddress: revoked.tokenAddress,
        payeeWallet: revoked.wallet,
        purpose: "cheap market data",
        nonce: "scenario-d",
      },
      badge: revoked.badge,
      expected: Decision.BLOCK,
    },
  ];
}
