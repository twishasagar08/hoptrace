// Draws the payment path as an SVG: five parties, five hops, and where it broke.
import { PARTY } from "./text.ts";
import type { Verdict } from "./types.ts";

export type HopState = "ok" | "broke" | "unknown" | "skipped";

/** What happened at one hop, given the hop that broke. */
export function hopState(hop: number, verdict: Verdict): HopState {
  if (verdict.hop === null) return "ok";
  if (hop === verdict.hop) return "broke";
  if (hop > verdict.hop) return "skipped";
  // Hop 3 is "did the customer and both banks approve": we cannot know that while the status is still PENDING.
  return hop === 3 && verdict.final_status === "PENDING" ? "unknown" : "ok";
}

const NODES = ["customer", "merchant", "orchestrator", "gateway", "bank"];
const X = [70, 285, 500, 715, 930];
const OUT = 78, BACK = 122; // y of the lane going out (to the bank) and the lane coming back

// Each hop is an arrow between two parties. Out lane runs left to right, back lane right to left.
const ARROWS = [
  { hop: 1, from: 1, to: 2, y: OUT },
  { hop: 2, from: 2, to: 3, y: OUT },
  { hop: 3, from: 3, to: 4, y: OUT },
  { hop: 4, from: 3, to: 2, y: BACK },
  { hop: 5, from: 2, to: 1, y: BACK },
];

export function pathDiagram(verdict: Verdict): string {
  const arrows = ARROWS.map((a, i) => {
    const state = hopState(a.hop, verdict);
    const dir = a.to > a.from ? 1 : -1;
    const x1 = X[a.from] + dir * 46, x2 = X[a.to] - dir * 46;
    const mid = (x1 + x2) / 2;
    const cross = state === "broke"
      ? `<g class="cross" style="--i:${i}"><circle cx="${mid}" cy="${a.y}" r="13"/><path d="M${mid - 5} ${a.y - 5}l10 10M${mid + 5} ${a.y - 5}l-10 10"/></g>`
      : "";
    return `<g class="arrow ${state}" style="--i:${i}">
      <line x1="${x1}" y1="${a.y}" x2="${x2}" y2="${a.y}" pathLength="1"/>
      <path class="head" d="M${x2} ${a.y}l${-dir * 11} -6v12z"/>${cross}
    </g>`;
  }).join("");

  const nodes = NODES.map((party, i) => {
    const culprit = party === verdict.culprit;
    return `<g class="node${culprit ? " culprit" : ""}">
      <circle cx="${X[i]}" cy="100" r="40"/>
      <text x="${X[i]}" y="105">${PARTY[party].slice(0, 1)}</text>
      <text class="name" x="${X[i]}" y="168">${PARTY[party]}</text>
      ${culprit ? `<text class="tag" x="${X[i]}" y="190">culprit</text>` : ""}
    </g>`;
  }).join("");

  const label = verdict.hop === null ? "The payment passed every hop." : `The payment broke here. Culprit: ${PARTY[verdict.culprit]}.`;
  // the customer only talks to the merchant; no log lines exist for that part, so it is drawn as a dotted rail
  const rail = `<line class="rail" x1="${X[0] + 46}" y1="100" x2="${X[1] - 46}" y2="100"/>`;
  return `<svg class="path" viewBox="0 0 1000 200" role="img" aria-label="${label}">${rail}${arrows}${nodes}</svg>`;
}
