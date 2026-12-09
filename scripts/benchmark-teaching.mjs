// Standalone teaching benchmark: four cores review the two-million-operation
// trail, then the whole 600-clip album is paged through. Median of five rounds
// must be under 1.5 s.
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { SESSIONS } from "../src/lib/constants.mjs";
import { decodeInputs } from "../src/lib/format.mjs";
import { benchmarkReview } from "../src/lib/teaching/pool.mjs";
import { TOTAL_OPERATIONS, REVIEW_CANDIDATES, ALBUM_PAGE_SIZE } from "../src/lib/teaching/constants.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "..", "data");

const inputBytes = await readFile(join(dataDir, "inputs.bin"));
const inputs = decodeInputs(inputBytes, SESSIONS);
const report = await benchmarkReview(inputs);

console.log(`operations reviewed: ${report.reviewedOps.toLocaleString("en-US")} (of ${TOTAL_OPERATIONS.toLocaleString("en-US")})`);
console.log(`candidates shortlisted: ${report.candidates} (target ${REVIEW_CANDIDATES})`);
console.log(`album pages: ${report.pages} at ${ALBUM_PAGE_SIZE} clips/page`);
for (let i = 0; i < report.timings.length; i += 1) {
  console.log(`  round ${i + 1}: ${report.timings[i].toFixed(0).padStart(5)} ms`);
}
console.log(`best ${report.best.toFixed(0)} ms · median ${report.median.toFixed(0)} ms · target ${report.targetMs} ms`);
console.log(`verdict: ${report.ok ? "OK" : "MISMATCH"} · ${report.median < report.targetMs ? "median UNDER 1.5s" : "median OVER 1.5s"}`);
if (!report.ok || report.median >= report.targetMs) process.exitCode = 1;
