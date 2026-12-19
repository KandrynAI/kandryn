/**
 * Reading a model's JSON reply. Pure.
 */

/** The strict reading every stack has always used: strip one fence, parse the rest. */
export function extractJson<T>(raw: string): T {
  const stripped = raw
    .replace(/^```(?:json)?\s*/m, "")
    .replace(/\s*```$/m, "")
    .trim();
  return JSON.parse(stripped) as T;
}

/**
 * M only (M-3c): the first JSON value in a reply that may carry prose or a
 * fence around it. Tries the strict reading first, so a clean reply is read
 * exactly as before; otherwise takes the first balanced `{...}` or `[...]`,
 * skipping brackets inside strings. Throws the strict reading's error when
 * nothing balanced is found. Never used for any other stack.
 */
export function extractJsonLenient(raw: string): unknown {
  try {
    return extractJson<unknown>(raw);
  } catch (strictErr) {
    const start = raw.search(/[[{]/);
    if (start === -1) throw strictErr;
    const stack: string[] = [];
    let inStr = false;
    for (let i = start; i < raw.length; i++) {
      const c = raw[i];
      if (inStr) {
        if (c === "\\") i++;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === "{" || c === "[") stack.push(c === "{" ? "}" : "]");
      else if (c === "}" || c === "]") {
        if (stack.pop() !== c) throw strictErr;
        if (stack.length === 0) return JSON.parse(raw.slice(start, i + 1));
      }
    }
    throw strictErr;
  }
}
