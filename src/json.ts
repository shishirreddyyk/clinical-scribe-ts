/**
 * Pulling JSON back out of a model response.
 *
 * Models wrap JSON in prose and fences even when told not to, and a service
 * that treats that as a hard failure burns a retry on something recoverable.
 * This extracts the outermost balanced object rather than regex-matching
 * braces, so a string containing a `}` does not truncate the parse.
 */
export function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();

  const direct = tryParse(trimmed);
  if (direct.ok) return direct.value;

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced?.[1]) {
    const parsed = tryParse(fenced[1].trim());
    if (parsed.ok) return parsed.value;
  }

  const span = findBalancedObject(trimmed);
  if (span !== null) {
    const parsed = tryParse(span);
    if (parsed.ok) return parsed.value;
  }

  throw new SyntaxError('No JSON object found in model response');
}

function tryParse(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/** Scans for the first `{` and returns through its matching `}`, string-aware. */
function findBalancedObject(text: string): string | null {
  const start = text.indexOf('{');
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') depth += 1;
    if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}
