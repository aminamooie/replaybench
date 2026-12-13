import { readFileSync, writeFileSync } from "node:fs";
import { questionStudy, describeQuestions, questionPage } from "./questions.js";
const fixture = new URL("../../results/smoke-claude-opus-5-5-medium-2026-12-10.jsonl", import.meta.url);
const template = new URL("./questions.template", import.meta.url);
const file = new URL("../../results/questions.html", import.meta.url);
const args = process.argv.slice(2);
try {
  if (args.length > 1 || (args.length === 1 && !["--check", "--write", "--json"].includes(args[0])))
    throw new Error("Use npm run questions -- [--check|--write|--json]");
  const study = await questionStudy(readFileSync(fixture, "utf8"));
  if (!args.length) console.log(describeQuestions(study));
  else if (args[0] === "--json") console.log(JSON.stringify(study, null, 2));
  else {
    const html = questionPage(study, readFileSync(template, "utf8"));
    if (args[0] === "--write") writeFileSync(file, html);
    if (readFileSync(file, "utf8") !== html) throw new Error("Question explorer differs from local replay");
    console.log("Verified the published journal, all question counts, four scenarios and offline explorer.");
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 2;
}
