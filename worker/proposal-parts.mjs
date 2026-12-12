import { diffLines } from "diff";

export function proposalParts(before, after) {
  const changes = diffLines(before, after, { maxEditLength: 800 });
  if (!changes) return null;

  const parts = [];
  let offset = 0;
  let line = 1;
  let part;
  for (const change of changes) {
    if (!change.added && !change.removed) {
      part = undefined;
      offset += change.value.length;
      line += change.count;
      continue;
    }
    if (!part) {
      part = { start: offset, end: offset, firstLine: line, removedLines: 0, replacement: "" };
      parts.push(part);
    }
    if (change.added) part.replacement += change.value;
    else {
      offset += change.value.length;
      line += change.count;
      part.end = offset;
      part.removedLines += change.count;
    }
  }
  return parts;
}

export function partText(original, part) {
  return original.slice(0, part.start) + part.replacement + original.slice(part.end);
}

export function partDescription(part, index, total) {
  const last = part.firstLine + part.removedLines - 1;
  const lines = part.removedLines > 1 ? `строки ${part.firstLine}–${last}` :
    part.removedLines === 1 ? `строка ${part.firstLine}` :
      part.firstLine === 1 ? "перед первой строкой" : `после строки ${part.firstLine - 1}`;
  return `Правка ${index + 1} из ${total}, ${lines}`;
}

export function hasMultiplePatchParts(patch) {
  let inHunk = false;
  let inChange = false;
  let count = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@ ")) {
      inHunk = true;
      inChange = false;
    } else if (inHunk && !line.startsWith("\\")) {
      const changed = line.startsWith("+") || line.startsWith("-");
      if (changed && !inChange && ++count === 2) return true;
      inChange = changed;
    }
  }
  return false;
}

export async function proposalKey(value) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function proposalBranch(seed, index) {
  const hex = (await proposalKey([seed, index])).slice(0, 32);
  return "review/" + hex.replace(/^(\w{8})(\w{4})(\w{4})(\w{4})(\w{12})$/, "$1-$2-$3-$4-$5");
}
