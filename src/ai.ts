// Optional: asks an AI model to turn the case note into a reply for the merchant.
// The AI never decides the culprit. It only rewrites what the rules already found.
// The key is typed by the user and kept in this browser only.

const KEY_NAME = "hoptrace.aiKey";
const URL = "https://api.groq.com/openai/v1/chat/completions";
const MODEL = "openai/gpt-oss-20b";

const INSTRUCTIONS = `You write replies for a payments support engineer to send to a merchant.
Use only the facts in the case note. Do not add numbers, times, causes or promises that are not in it.
Say what happened, who has to act, and what happens next. If the merchant must fix something, be polite and exact.
Plain words, short sentences, under 150 words. No subject line. Sign off as "Merchant Success team".`;

export const savedKey = () => localStorage.getItem(KEY_NAME) ?? "";
export const saveKey = (key: string) => localStorage.setItem(KEY_NAME, key.trim());

export async function draftReply(caseNote: string, key: string): Promise<string> {
  const response = await fetch(URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: MODEL,
      temperature: 0.2,
      messages: [
        { role: "system", content: INSTRUCTIONS },
        { role: "user", content: caseNote },
      ],
    }),
  });
  if (!response.ok) throw new Error(response.status === 401 ? "The AI key was not accepted." : `The AI service answered ${response.status}.`);
  const data = await response.json();
  return String(data.choices[0].message.content).trim();
}
