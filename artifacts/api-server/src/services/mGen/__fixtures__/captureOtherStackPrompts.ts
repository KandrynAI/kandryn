/**
 * Captured once, on the code before M-3a changed any prompt builder. Kept only
 * to show how the fixture was made: running it again on later code would
 * overwrite the evidence the test exists to check against.
 */
import { writeFileSync } from "node:fs";
import { otherStackPrompts } from "../otherStackPrompts.js";

writeFileSync(new URL("./otherStackPrompts.json", import.meta.url), JSON.stringify(otherStackPrompts(), null, 1) + "\n");
