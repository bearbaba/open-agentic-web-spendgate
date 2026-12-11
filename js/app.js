// SpendGate page state and manual review console.
//
// App.page holds the one page state. The manual form, the website_* site
// actions and the confirmation dialog all call the same App.page methods,
// which delegate every verdict to js/spend-core.js. There is no second
// copy of the policy anywhere on this site.
import {
  AuditChain,
  DEMO_EVIDENCE,
  Decision,
  OWNER_ID,
  POLICY,
  VENDORS,
  countEvidence,
  demoScenarios,
  formatUsd,
  microToUsd,
  reviewIntent,
  sha256Hex,
  usdToMicro,
  vendorByTokenAddress,
} from "./spend-core.js";

const STORAGE_KEY = "spendgate.chain.v1";

function loadChain() {
  try {
    if (typeof localStorage === "undefined") return new AuditChain();
    const raw = localStorage.getItem(STORAGE_KEY);
    return AuditChain.fromJSON(raw ? JSON.parse(raw) : []);
  } catch {
    return new AuditChain();
  }
}

function saveChain(chain) {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(chain.entries));
    }
  } catch {
    // Storage is a demo convenience; the in-memory chain stays authoritative.
  }
}

class SpendGatePage {
  constructor() {
    this.chain = loadChain();
    this.nonceCounter = 0;
    this.lastPreview = null; // {fingerprint, intent, result}
    this.chainBrokenOnLoad = false;
  }

  async init() {
    const check = await this.chain.verify();
    this.chainBrokenOnLoad = !check.ok;
    return this;
  }

  /** Policy, registry, session and capability facts for agents and the UI. */
  readState() {
    const spent = this.chain.spentLast24h();
    return {
      ok: true,
      site: "SpendGate — Agentic Web Spend Review",
      demoNote:
        "Demo registry and simulated settlement. SpendGate reviews spend intents and records verdicts; it never moves money and cannot pay anyone.",
      unit: "Amounts are integer micro-units. 1 USD = 1,000,000 micro. Example: 0.5 USD = 500000, 5 USD = 5000000.",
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
      session: {
        spentMicro: String(spent),
        spentUsd: microToUsd(spent),
        chainLength: this.chain.length,
        chainRoot: this.chain.root,
        chainBrokenOnLoad: this.chainBrokenOnLoad,
      },
      cannotDo: [
        "Pay anyone or move money (ALLOW settlement is simulated in this demo)",
        "Approve a spend on the owner's behalf",
        "Check a live external registry in this demo (badge status comes from the demo registry above)",
        "Change or delete a recorded receipt (the audit chain is append-only; reset clears the demo chain)",
      ],
    };
  }

  /** Validate raw action arguments into an intent, or refuse with a reason. */
  normalizeIntent(args) {
    if (!args || typeof args !== "object") return { ok: false, reason: "arguments must be an object" };
    const vendor = vendorByTokenAddress(args.payeeTokenAddress);
    if (!vendor) {
      return {
        ok: false,
        reason: `unknown counterparty "${args.payeeTokenAddress}"; use a tokenAddress from get_spendgate_state`,
      };
    }
    if (args.amountMicro === undefined || args.amountMicro === null) {
      return { ok: false, reason: "amountMicro is required (integer micro-units; 1 USD = 1000000)" };
    }
    let amountMicro;
    try {
      amountMicro = BigInt(args.amountMicro);
    } catch {
      return { ok: false, reason: "amountMicro must be an integer" };
    }
    const purpose = String(args.purpose ?? "").trim();
    if (!purpose) return { ok: false, reason: "purpose is required" };
    const evidence = Array.isArray(args.evidence) ? args.evidence : null;
    if (!evidence) return { ok: false, reason: "evidence must be an array (possibly empty; policy decides)" };
    for (const e of evidence) {
      if (!e || typeof e.id !== "string" || !e.id || typeof e.kind !== "string" || !e.kind) {
        return { ok: false, reason: "each evidence item needs a non-empty id and kind; hash is enforced by policy" };
      }
    }
    const intent = {
      payer: String(args.payer ?? "agent:buyer-001"),
      payeeTokenAddress: vendor.tokenAddress,
      payeeWallet: String(args.payeeWallet ?? vendor.wallet),
      amountMicro,
      purpose,
      evidence: evidence.map((e) => ({ id: e.id, kind: e.kind, ...(e.hash ? { hash: String(e.hash) } : {}) })),
      nonce: String(args.nonce ?? `n-${++this.nonceCounter}`),
    };
    return { ok: true, intent, vendor };
  }

  fingerprint(intent) {
    return JSON.stringify({
      payer: intent.payer,
      payeeTokenAddress: intent.payeeTokenAddress,
      payeeWallet: intent.payeeWallet,
      amountMicro: String(intent.amountMicro),
      purpose: intent.purpose,
      evidence: intent.evidence,
    });
  }

  /** Evidence Counter action: pure counting, no state change. */
  countEvidenceAction(args) {
    if (!args || !Array.isArray(args.evidence)) {
      return { ok: false, reason: "evidence must be an array of {id, kind, hash}" };
    }
    for (const e of args.evidence) {
      if (!e || typeof e.id !== "string" || !e.id) {
        return { ok: false, reason: "each evidence item needs a non-empty id" };
      }
    }
    return { ok: true, ...countEvidence(args.evidence) };
  }

  /** Policy Gate preview: compute the verdict without recording anything. */
  async previewReview(args) {
    const normalized = this.normalizeIntent(args);
    if (!normalized.ok) return normalized;
    const { intent, vendor } = normalized;
    const spentTodayMicro = this.chain.spentLast24h();
    const result = await reviewIntent(intent, {
      badge: vendor.badge,
      spentTodayMicro,
      ownerApproval: args.ownerApproval ?? null,
    });
    const counted = countEvidence(intent.evidence);
    const preview = {
      ok: true,
      decision: result.decision,
      reasons: result.reasons,
      intentHash: result.intentHash,
      nonce: intent.nonce,
      vendorName: vendor.name,
      badge: { valid: vendor.badge.valid, status: vendor.badge.status },
      amountMicro: String(intent.amountMicro),
      amountUsd: microToUsd(intent.amountMicro),
      evidenceCount: counted,
      spentTodayMicro: String(spentTodayMicro),
      requiresOwnerApproval: result.decision === Decision.REVIEW,
      ownerId: OWNER_ID,
      recorded: false,
    };
    this.lastPreview = { fingerprint: this.fingerprint(intent), intent, result: preview };
    return preview;
  }

  /** Read-only check used by the confirmation dialog before recording. */
  async checkRecord(args) {
    return this.previewReview(args);
  }

  /**
   * Record a review: re-run the policy check, then append the verdict —
   * ALLOW, REVIEW or BLOCK — to the hash-chained audit log. ALLOW records a
   * simulated settlement; no money moves.
   */
  async recordReview(args) {
    const preview = await this.previewReview(args);
    if (!preview.ok) return preview;
    const { intent, vendor } = this.normalizeIntent({ ...args, nonce: preview.nonce });
    const payment =
      preview.decision === Decision.ALLOW
        ? { settled: true, simulated: true, amountMicro: String(intent.amountMicro) }
        : null;
    const receipt = await this.chain.append({
      scenario: `browser review: ${intent.purpose} (${formatUsd(intent.amountMicro)})`,
      intentHash: preview.intentHash,
      decision: preview.decision,
      reasons: preview.reasons,
      payeeTokenAddress: intent.payeeTokenAddress,
      badge: { valid: vendor.badge.valid, status: vendor.badge.status },
      ownerApproval: args.ownerApproval ?? null,
      payment,
    });
    saveChain(this.chain);
    return {
      ok: true,
      recorded: true,
      decision: preview.decision,
      reasons: preview.reasons,
      intentHash: preview.intentHash,
      receipt,
      chainLength: this.chain.length,
      chainRoot: this.chain.root,
      spentTodayMicro: String(this.chain.spentLast24h()),
      settlement: payment ? "simulated in-browser; no money moved" : "no payment sent",
    };
  }

  /** Audit Keeper action: verify the whole hash chain. */
  async verifyChain() {
    const result = await this.chain.verify();
    return {
      ok: true,
      verified: result.ok,
      entries: result.entries ?? this.chain.length,
      root: result.root ?? this.chain.root,
      ...(result.ok ? {} : { brokenAt: result.at, reason: result.reason }),
    };
  }

  /** Audit Keeper action: fetch one receipt by sequence number. */
  getReceipt(seq) {
    const n = Number(seq);
    const receipt = this.chain.entries.find((e) => e.seq === n);
    if (!receipt) return { ok: false, reason: `no receipt with seq ${seq}; chain holds ${this.chain.length} entries` };
    return { ok: true, receipt };
  }

  async tamperTest() {
    const result = await this.chain.verifyTamperedCopy();
    return { ok: true, tamperDetected: !result.ok, ...result };
  }

  resetDemo() {
    this.chain = new AuditChain();
    this.lastPreview = null;
    this.chainBrokenOnLoad = false;
    saveChain(this.chain);
    return { ok: true, chainLength: 0, chainRoot: this.chain.root, spentTodayMicro: "0" };
  }
}

export class App {
  static page = new SpendGatePage();
}

// ---------------------------------------------------------------------------
// Manual console wiring (browser only). The assistant uses the same
// App.page methods through site-actions.js.
// ---------------------------------------------------------------------------

class ConsoleUI {
  constructor(page) {
    this.page = page;
    this.evidence = [];
    this.els = {};
  }

  el(id) {
    return document.getElementById(id);
  }

  async start() {
    await this.page.init();
    for (const id of [
      "vendor-select", "amount-usd", "purpose", "payer-id", "evidence-list", "evidence-kind",
      "evidence-text", "add-evidence", "dup-evidence", "clear-evidence", "evidence-count",
      "owner-id", "owner-approve", "approval-box", "approval-hash", "preview-btn", "record-btn",
      "verdict-card", "session-spent", "chain-body", "chain-status", "verify-btn", "tamper-btn",
      "reset-btn", "network-url",
    ]) {
      this.els[id] = this.el(id);
    }
    this.fillVendors();
    this.fillNetworkUrl();
    this.bind();
    await this.loadPreset("A");
    this.renderChain();
    this.renderSpent();
  }

  fillVendors() {
    this.els["vendor-select"].innerHTML = VENDORS.map(
      (v) => `<option value="${v.tokenAddress}">${v.name} · badge ${v.badge.status}</option>`,
    ).join("");
  }

  fillNetworkUrl() {
    const base = new URL("./", location.href).href.replace(/\/$/, "");
    this.els["network-url"].textContent = `${base}/spendgate_review`;
  }

  bind() {
    document.querySelectorAll("[data-preset]").forEach((btn) =>
      btn.addEventListener("click", () => this.loadPreset(btn.dataset.preset)),
    );
    this.els["add-evidence"].addEventListener("click", () => this.addEvidence());
    this.els["dup-evidence"].addEventListener("click", () => {
      if (this.evidence.length) {
        this.evidence.push({ ...this.evidence[0] });
        this.renderEvidence();
        this.markStale();
      }
    });
    this.els["clear-evidence"].addEventListener("click", () => {
      this.evidence = [];
      this.renderEvidence();
      this.markStale();
    });
    this.els["preview-btn"].addEventListener("click", () => this.preview());
    this.els["record-btn"].addEventListener("click", () => this.record());
    this.els["verify-btn"].addEventListener("click", () => this.verify());
    this.els["tamper-btn"].addEventListener("click", () => this.tamper());
    this.els["reset-btn"].addEventListener("click", () => this.reset());
    for (const id of ["vendor-select", "amount-usd", "purpose", "payer-id", "owner-approve", "owner-id"]) {
      this.els[id].addEventListener("input", () => this.markStale());
      this.els[id].addEventListener("change", () => this.markStale());
    }
  }

  async loadPreset(key) {
    const scenario = demoScenarios().find((s) => s.key === key);
    if (!scenario) return;
    this.els["vendor-select"].value = scenario.intent.payeeTokenAddress;
    this.els["amount-usd"].value = String(microToUsd(scenario.intent.amountMicro));
    this.els["purpose"].value = scenario.intent.purpose;
    this.els["payer-id"].value = scenario.intent.payer;
    this.evidence = scenario.intent.evidence.map((e) => ({ ...e }));
    this.els["owner-approve"].checked = false;
    this.renderEvidence();
    await this.preview();
  }

  async addEvidence() {
    const kind = this.els["evidence-kind"].value;
    const text = this.els["evidence-text"].value.trim() || `${kind} evidence ${this.evidence.length + 1}`;
    const hash = await sha256Hex(text);
    this.evidence.push({ id: `${kind}:${hash.slice(0, 8)}`, kind, hash });
    this.els["evidence-text"].value = "";
    this.renderEvidence();
    this.markStale();
  }

  renderEvidence() {
    const counted = countEvidence(this.evidence);
    this.els["evidence-count"].textContent =
      `${counted.presented} presented · ${counted.distinct} distinct · minimum ${counted.minDistinctEvidence}` +
      (counted.duplicateIds.length ? ` · duplicates: ${counted.duplicateIds.join(", ")}` : "");
    this.els["evidence-list"].innerHTML =
      this.evidence
        .map(
          (e, i) =>
            `<li><code>${e.id}</code> <span class="muted">${e.kind}</span> <code class="hash">${(e.hash ?? "missing hash").slice(0, 16)}…</code> <button type="button" data-remove="${i}">Remove</button></li>`,
        )
        .join("") || '<li class="muted">No evidence items yet.</li>';
    this.els["evidence-list"].querySelectorAll("[data-remove]").forEach((btn) =>
      btn.addEventListener("click", () => {
        this.evidence.splice(Number(btn.dataset.remove), 1);
        this.renderEvidence();
        this.markStale();
      }),
    );
  }

  currentArgs() {
    const args = {
      payer: this.els["payer-id"].value.trim() || "agent:buyer-001",
      payeeTokenAddress: this.els["vendor-select"].value,
      amountMicro: Number(usdToMicro(this.els["amount-usd"].value || 0)),
      purpose: this.els["purpose"].value.trim(),
      evidence: this.evidence.map((e) => ({ ...e })),
    };
    // Reuse the previewed nonce for an unchanged intent so an owner
    // approval stays bound to the previewed intent hash.
    const last = this.page.lastPreview;
    if (last) {
      const probe = this.page.normalizeIntent(args);
      if (probe.ok && this.page.fingerprint(probe.intent) === last.fingerprint) {
        args.nonce = last.intent.nonce;
        if (this.els["owner-approve"].checked) {
          args.ownerApproval = {
            signer: this.els["owner-id"].value.trim() || OWNER_ID,
            intentHash: last.result.intentHash,
          };
        }
      }
    }
    return args;
  }

  markStale() {
    const last = this.page.lastPreview;
    if (!last) return;
    const probe = this.page.normalizeIntent(this.currentArgs());
    const stale = !probe.ok || this.page.fingerprint(probe.intent) !== last.fingerprint;
    this.els["record-btn"].disabled = stale;
    if (stale) {
      this.els["verdict-card"].dataset.stale = "true";
    } else {
      delete this.els["verdict-card"].dataset.stale;
    }
  }

  async preview() {
    const result = await this.page.previewReview(this.currentArgs());
    this.renderVerdict(result, false);
    return result;
  }

  async record() {
    const result = await this.page.recordReview(this.currentArgs());
    this.renderVerdict(result, true);
    this.renderChain();
    this.renderSpent();
    return result;
  }

  renderVerdict(result, recorded) {
    const card = this.els["verdict-card"];
    if (!result.ok) {
      card.innerHTML = `<p class="verdict block">REFUSED</p><p>${result.reason}</p>`;
      this.els["record-btn"].disabled = true;
      return;
    }
    const cls = result.decision.toLowerCase();
    const receiptLine = recorded
      ? `<p>Receipt <strong>#${result.receipt.seq}</strong> · hash <code class="hash">${result.receipt.hash.slice(0, 16)}…</code> · ${result.settlement}</p>`
      : "<p class=\"muted\">Preview only — nothing recorded yet.</p>";
    card.innerHTML = `
      <p class="verdict ${cls}">${result.decision}${recorded ? " · recorded" : " · preview"}</p>
      <p>${result.reasons.join("; ")}</p>
      <p>Intent hash <code class="hash">${result.intentHash}</code></p>
      ${receiptLine}`;
    delete card.dataset.stale;
    this.els["record-btn"].disabled = false;
    const needsApproval = result.decision === Decision.REVIEW;
    this.els["approval-box"].hidden = !needsApproval;
    if (needsApproval) this.els["approval-hash"].textContent = result.intentHash;
  }

  renderSpent() {
    const spent = this.page.chain.spentLast24h();
    this.els["session-spent"].textContent = `${formatUsd(spent)} of ${formatUsd(POLICY.dailyLimitMicro)}`;
  }

  renderChain() {
    const entries = this.page.chain.entries;
    this.els["chain-body"].innerHTML =
      entries
        .map(
          (e) => `<tr>
            <td>${e.seq}</td>
            <td><span class="chip ${e.decision.toLowerCase()}">${e.decision}</span></td>
            <td>${e.scenario}</td>
            <td><code class="hash">${e.intentHash.slice(0, 12)}…</code></td>
            <td><code class="hash">${e.hash.slice(0, 12)}…</code></td>
            <td>${e.payment ? `${formatUsd(BigInt(e.payment.amountMicro))} simulated` : "—"}</td>
          </tr>`,
        )
        .join("") || '<tr><td colspan="6" class="muted">No receipts yet. Preview a scenario, then record it.</td></tr>';
    this.els["chain-status"].textContent = entries.length
      ? `${entries.length} receipt(s) · root ${this.page.chain.root.slice(0, 16)}…`
      : "Chain empty.";
  }

  async verify() {
    const result = await this.page.verifyChain();
    this.els["chain-status"].textContent = result.verified
      ? `Chain verified: ${result.entries} entries, root ${result.root.slice(0, 16)}…`
      : `Chain BROKEN at entry ${result.brokenAt}: ${result.reason}`;
  }

  async tamper() {
    const result = await this.page.tamperTest();
    this.els["chain-status"].textContent = result.tamperDetected
      ? `Tamper test: edited copy detected at entry ${result.brokenAt} (${result.reason}). Real chain unchanged.`
      : `Tamper test: ${result.note ?? "no tampering detected"}`;
  }

  async reset() {
    this.page.resetDemo();
    this.renderChain();
    this.renderSpent();
    await this.preview();
  }
}

if (typeof window !== "undefined") {
  await new ConsoleUI(App.page).start();
}
