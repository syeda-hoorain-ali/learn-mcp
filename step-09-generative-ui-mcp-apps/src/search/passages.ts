// Splits a policy document into one passage per numbered rule, keeping each
// rule's line number, so an answer can cite exactly where it came from.

export interface Passage {
  line: number;
  content: string;
}

export const LIMITS = { text: 20_000, rules: 100, rule: 1_000 };

/** A problem with the document that the person can fix. */
export class DocumentError extends Error {}

export function splitRules(text: string): Passage[] {
  if (text.length > LIMITS.text) {
    throw new DocumentError(`The document is too large: ${text.length} characters, and the limit is ${LIMITS.text}. Split it into smaller documents.`);
  }
  const passages: Passage[] = [];
  let open = false;
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const rule = line.match(/^\s{0,3}\d+[.)]\s+(.*\S)/);
    if (rule) {
      passages.push({ line: index + 1, content: rule[1]! });
      open = true;
    } else if (open && /^\s{2,}\S/.test(line)) {
      // An indented line continues the rule above it.
      passages.at(-1)!.content += ` ${line.trim()}`;
    } else {
      open = false;
    }
  }
  if (!passages.length) {
    throw new DocumentError('The document has no numbered rules. Write each rule on its own line, like "1. Opened items cannot be returned."');
  }
  if (passages.length > LIMITS.rules) {
    throw new DocumentError(`The document has ${passages.length} rules, and the limit is ${LIMITS.rules}. Split it into smaller documents.`);
  }
  const long = passages.find((p) => p.content.length > LIMITS.rule);
  if (long) {
    throw new DocumentError(`The rule on line ${long.line} is longer than ${LIMITS.rule} characters. Split it into shorter rules.`);
  }
  return passages;
}
