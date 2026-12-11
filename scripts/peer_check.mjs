// Peer-resolution check: simulate a caller site loading SpendGate's
// network exactly as the MVP spec §3.2 prescribes.
//
//   node scripts/peer_check.mjs http://127.0.0.1:8080/spendgate_review
//
// Steps: derive the site base from the network URL, fetch
// agent-manifest.json, select the entry whose name matches exactly,
// resolve its hocon value against the base, fetch the network definition,
// and validate it with the bundled reference runtime kernel. Exits 1 on
// any failure.
import { AgentNetwork, validateNetwork } from "../runtime/kernel.js";

const networkUrl = process.argv[2];
if (!networkUrl) {
  console.error("usage: node scripts/peer_check.mjs <network-url>");
  process.exit(1);
}

const url = new URL(networkUrl);
const requestedName = decodeURIComponent(url.pathname.split("/").filter(Boolean).pop());
const base = new URL(url.pathname.slice(0, url.pathname.length - requestedName.length), url.origin).href;
console.log(`network URL: ${networkUrl}`);
console.log(`requested network: ${requestedName}`);
console.log(`derived site base: ${base}`);

async function fetchJson(target) {
  const res = await fetch(target, { headers: { Origin: "http://caller.example" } });
  console.log(`GET ${target} -> ${res.status} (access-control-allow-origin: ${res.headers.get("access-control-allow-origin") ?? "none"})`);
  if (!res.ok) throw new Error(`fetch failed: ${target} (${res.status})`);
  return res.json();
}

const manifest = await fetchJson(new URL("agent-manifest.json", base).href);
const entry = (manifest.networks ?? []).find((n) => n.name === requestedName);
if (!entry) {
  console.error(`FAIL: no manifest entry named exactly "${requestedName}"`);
  process.exit(1);
}
console.log(`manifest entry: name=${entry.name} front_man=${entry.front_man} hocon=${entry.hocon}`);

const networkTarget = new URL(entry.hocon, base).href;
const config = await fetchJson(networkTarget);
const network = new AgentNetwork(config, entry.name);
const { errors, externals, mcps } = validateNetwork(network);
console.log(`front agent: ${network.findFrontMan()}`);
console.log(`agents: ${config.tools.map((a) => a.name).join(", ")}`);
console.log(`externals: ${externals.length}, mcps: ${mcps.length}`);
if (network.findFrontMan() !== entry.front_man) {
  console.error("FAIL: front agent does not match manifest front_man");
  process.exit(1);
}
if (errors.length) {
  console.error(`FAIL: validation errors: ${errors.join("; ")}`);
  process.exit(1);
}
console.log("OK: peer resolution and validation passed");
