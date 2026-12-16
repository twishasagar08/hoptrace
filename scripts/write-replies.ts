// Writes the AI reply for every sample case into public/replies.json.
//
//   OPENAI_API_KEY=... npm run replies
//
// The key is read from the environment only. It is never written to any file.
// A reply is asked for again only when the model, the instructions or the case note changed,
// so running this twice costs nothing.
import fs from "node:fs";
import { askOpenAI } from "../src/ai.ts";
import type { SavedReply } from "../src/ai.ts";
import { fingerprint, sampleCaseNotes } from "./case-notes.ts";

const key = process.env.OPENAI_API_KEY;
if (!key) {
  console.error("Set OPENAI_API_KEY first.");
  process.exit(1);
}

const file = new URL("../public/replies.json", import.meta.url);
const saved: Record<string, SavedReply> = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
const replies: Record<string, SavedReply> = {};

for (const [rule, note] of Object.entries(await sampleCaseNotes())) {
  if (saved[rule]?.fingerprint === fingerprint(note)) {
    replies[rule] = saved[rule];
    console.log(`${rule}: unchanged, kept`);
  } else {
    replies[rule] = { note, fingerprint: fingerprint(note), reply: await askOpenAI(note, key) };
    console.log(`${rule}: written`);
  }
}
fs.writeFileSync(file, JSON.stringify(replies, null, 2) + "\n");
