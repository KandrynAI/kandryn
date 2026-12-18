/**
 * Captured once, on the code before the M repair variant was added to
 * `buildRepairInstruction` and `buildPathRepairInstruction`. Kept only to show
 * how the fixture was made: running it again on later code would overwrite
 * the evidence the test exists to check against.
 */
import { writeFileSync } from "node:fs";
import { fingerprint, repairPrompts } from "../otherStackPrompts.build.test.js";

const all = repairPrompts();
const out = Object.fromEntries(Object.keys(all).sort().map((k) => [k, fingerprint(all[k])]));
writeFileSync(new URL("./repairPrompts.json", import.meta.url), JSON.stringify(out, null, 1) + "\n");
