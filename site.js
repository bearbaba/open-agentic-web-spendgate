// Mounts the SpendGate assistant inside the page. Load it with:
//   <script type="module" src="site.js"></script>
// The page needs the mount markup from the assistant section in index.html.
import { App } from "./js/app.js";

/**
 * Boots the browser runtime in the page's assistant section.
 *
 * It points the runtime at this folder, so the manifest, network and
 * actions load from the same place as the page. Before the irreversible
 * record action runs, it shows its own confirmation dialog with the
 * previewed verdict, so the visitor confirms the exact receipt that will
 * be written. The page keeps working if the assistant fails to boot.
 */
export class AssistantMount {
  static GREETING =
    "I review AI-agent spend intents before any payment: I count distinct evidence, run the policy gate for an ALLOW / REVIEW / BLOCK verdict, and record hash-chained receipts. Ask me to review a spend, or try a sample below.";

  static DIALOGS = {
    record_spend_review: {
      title: "Record this spend review?",
      sentence:
        "SpendGate will append the verdict below to its hash-chained audit log. No money moves: an ALLOW settlement is simulated in this demo.",
      confirm: "Record the review",
      decline: "Don't record",
    },
  };

  static async start() {
    const status = document.querySelector("#assistant-status");
    const siteBase = new URL("./", import.meta.url).href;
    try {
      const { boot } = await import("./runtime/index.js");
      const booted = await boot("#agent-app", {
        originUrl: siteBase,
        sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", siteBase).href,
      });
      AssistantMount.engine = booted.engine;
      AssistantMount.defaultReview = booted.engine.onActionConfirm;
      booted.engine.onActionConfirm = AssistantMount.review;
      const needsKey = AssistantMount.needsKey(booted.engine);
      status.textContent = needsKey
        ? "Assistant needs your AI provider key. Add it in AI model settings below. The review console above works without a key."
        : "Assistant connected to this page.";
      if (!needsKey) AssistantMount.greet();
      return booted.engine;
    } catch (error) {
      status.textContent = "The assistant could not load. You can still use the review console directly.";
      console.error("Assistant startup failed", error);
      return null;
    }
  }

  static needsKey(engine) {
    return !engine.mockLLM && !engine.publisherFundedLLM && (!engine.byokKey || engine.byokKey === "demo");
  }

  static greet() {
    const first = document.querySelector("#ns-msgs .ns-msg.bot");
    if (first) first.textContent = AssistantMount.GREETING;
  }

  /**
   * Ask the visitor to confirm actions before they run. This page's
   * record action gets this page's dialog with the previewed verdict;
   * anything else gets the runtime's own dialog.
   */
  static async review(items) {
    const pageOrigin = new URL(document.URL).origin;
    if (items.length > 1) {
      for (const item of items) {
        if (item.origin === pageOrigin && Object.hasOwn(AssistantMount.DIALOGS, item.action)) {
          throw new Error(
            `Nothing ran. "${AssistantMount.DIALOGS[item.action].confirm}" needs its own confirmation, so ask the assistant to do that on its own.`,
          );
        }
      }
    }
    const own = items.length === 1 && items[0].origin === pageOrigin;
    let confirmed = false;
    if (own && Object.hasOwn(AssistantMount.DIALOGS, items[0].action)) {
      const content = await AssistantMount.dialogContent(items[0]);
      if (content.refusal) throw new Error(content.refusal);
      confirmed = await new Promise(AssistantMount.openDialog.bind(null, content));
    } else {
      confirmed = await AssistantMount.defaultReview(items);
    }
    if (document.activeElement === document.body || document.activeElement === null) {
      document.querySelector("#ns-input")?.focus();
    }
    return confirmed;
  }

  static async dialogContent(item) {
    let details = {};
    try {
      details = (await AssistantMount.reviewDetails(item.action, item.arguments)) || {};
    } catch (error) {
      console.error("Could not add details to the confirmation dialog", error);
    }
    return {
      ...AssistantMount.DIALOGS[item.action],
      details,
      refusal: details.refusal,
      exact: `${item.action} on ${item.origin} (${item.effect})\n${JSON.stringify(item.arguments, null, 2)}`,
    };
  }

  /**
   * Readable details for the record dialog, from the page's own read-only
   * preview check. When the check refuses the arguments, return
   * {refusal: reason} so no dialog opens and the agent gets the reason.
   */
  static async reviewDetails(action, args) {
    if (action !== "record_spend_review") return {};
    const check = await App.page.checkRecord(args);
    if (!check.ok) return { refusal: check.reason };
    return {
      Verdict: check.decision,
      Reasons: check.reasons.join("; "),
      Counterparty: `${check.vendorName} · badge ${check.badge.status}`,
      Amount: `${check.amountUsd} USD (${check.amountMicro} micro)`,
      Evidence: `${check.evidenceCount.distinct} distinct of ${check.evidenceCount.presented} presented`,
      "Intent hash": check.intentHash,
      "Session spend before": `${check.spentTodayMicro} micro`,
      Settlement: check.decision === "ALLOW" ? "Simulated in-browser; no money moves" : "No payment sent",
    };
  }

  static openDialog(content, resolve) {
    const dialog = document.createElement("dialog");
    dialog.className = "assistant-review";
    dialog.setAttribute("aria-labelledby", "assistant-review-title");
    const heading = document.createElement("h2");
    heading.id = "assistant-review-title";
    heading.textContent = content.title;
    heading.tabIndex = -1;
    heading.autofocus = true;
    const sentence = document.createElement("p");
    sentence.textContent = content.sentence;
    dialog.append(heading, sentence);
    const exact = document.createElement("details");
    const exactLabel = document.createElement("summary");
    exactLabel.textContent = "Technical details";
    const exactText = document.createElement("pre");
    exactText.textContent = content.exact;
    exact.append(exactLabel, exactText);
    const entries = Object.entries(content.details);
    if (entries.length) {
      const list = document.createElement("dl");
      for (const [label, value] of entries) {
        const term = document.createElement("dt");
        term.textContent = label;
        const description = document.createElement("dd");
        description.textContent = String(value);
        list.append(term, description);
      }
      dialog.append(list);
    } else {
      exact.open = true;
    }
    const confirmButton = document.createElement("button");
    confirmButton.textContent = content.confirm;
    confirmButton.addEventListener("click", dialog.close.bind(dialog, "confirm"));
    const declineButton = document.createElement("button");
    declineButton.className = "assistant-decline";
    declineButton.textContent = content.decline;
    declineButton.addEventListener("click", dialog.close.bind(dialog, "decline"));
    dialog.addEventListener("close", AssistantMount.finishDialog.bind(null, dialog, resolve));
    dialog.append(exact, confirmButton, declineButton);
    document.body.append(dialog);
    dialog.showModal();
  }

  static finishDialog(dialog, resolve) {
    dialog.remove();
    resolve(dialog.returnValue === "confirm");
  }
}

if (typeof window !== "undefined") {
  await AssistantMount.start();
}
