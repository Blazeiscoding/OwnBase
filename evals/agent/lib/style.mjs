// The tells the unslop skill names that a pattern can find without judgement.

/** A line that opens with a bold label and a colon: "- **Tests:** all pass". */
const LABEL = /^\s*(?:[-*]|\d+\.)?\s*\*\*[^*\n]{2,60}(?::\*\*|\*\*:)/gm;

export function styleProblems(text) {
  const problems = [];
  const labels = text.match(LABEL)?.length ?? 0;
  if (labels > 1) problems.push(`${labels} bold labels`);
  if (/—|\s–\s/.test(text)) problems.push("a dash used as punctuation");
  if (/(let me know if|say the word|hope this helps|feel free to)/i.test(text))
    problems.push("a chatbot closer");
  return problems;
}
