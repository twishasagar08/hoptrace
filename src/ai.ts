// The AI part: turns a finished case note into a reply for the merchant.
// The AI never decides the culprit. It only rewrites what the SQL rules already found.
//
// The replies are written AHEAD OF TIME by scripts/write-replies.ts (run on a laptop with the key),
// and saved in public/replies.json. The website only reads that file, so no key is ever sent to a browser.

export const MODEL = "gpt-5.4-mini";

export const INSTRUCTIONS = `You write replies that a payments support engineer sends to a merchant.
You get a case note written for the support team. "Culprit" is who caused the problem. "Next step" is what the SUPPORT TEAM does, not the merchant.

The reader is the merchant. Wherever the case note says "the merchant" or "the merchant's", write "you" or "your" (so "the merchant's bank" is "your bank").
"We" and "our" mean only the support team's company, never the merchant or their bank.
Status checks, payment calls and webhooks to or from the gateway are always ours ("our status checks"), never the merchant's.

Write the reply like this:
- Say in plain words what happened to their order.
- Say what we are doing about it, taken from "Next step". Never tell the merchant to do our team's tasks.
- Ask the merchant to act only if the culprit is Merchant, and then be polite and exact.
- If the culprit is Customer, say whether the customer can simply try again. Only suggest the merchant contacts the customer if the case note says so.
- Leave out how we investigate (screens, "highlighted lines", response bodies). Say what we found and what we will do.

Use only facts from the case note. Do not add numbers, times, causes or promises that are not in it.
Short sentences, under 150 words. No subject line. Sign off as "Merchant Success team".`;

/** One saved reply: the case note it was written from, a fingerprint of (model, instructions, note), and the reply. */
export interface SavedReply { note: string; fingerprint: string; reply: string }

/** Asks OpenAI for a reply. Used only by scripts/write-replies.ts, never by the website. */
export async function askOpenAI(caseNote: string, key: string): Promise<string> {
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: MODEL,
      messages: [
        { role: "system", content: INSTRUCTIONS },
        { role: "user", content: caseNote },
      ],
    }),
  });
  if (!response.ok) throw new Error(`OpenAI answered ${response.status}: ${await response.text()}`);
  const data = await response.json();
  return String(data.choices[0].message.content).trim();
}
