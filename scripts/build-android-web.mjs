import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const source = await readFile("public/index.html", "utf8");
const original = 'async function get(path){const r=await fetch(path,{cache:"no-store"});';
const replacement = 'const API_BASE="https://my-first-app.oluwaloyesamuel52.workers.dev";\nasync function get(path){const target=/^https?:\\/\\//i.test(path)?path:API_BASE+path;const r=await fetch(target,{cache:"no-store"});';
if (!source.includes(original)) {
  throw new Error("Could not find the dashboard API helper; refusing to create an APK with broken API routing.");
}
const androidHtml = source.replace(original, replacement);
await mkdir("www", { recursive: true });
await writeFile(join("www", "index.html"), androidHtml, "utf8");
console.log("Prepared Android web assets with API requests routed to the Dominion Grok Worker.");
