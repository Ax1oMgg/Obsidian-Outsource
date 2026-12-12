import { parsePatch } from "diff";

const issuePrefix = /^Замечание к (?:фрагменту|странице) /;

export function commentForPanel({ title, body = "", ...item }) {
  const file = title.replace(issuePrefix, "");
  const sections = new Map();
  const section = /^\*\*(Цитата|Соседний текст|Замечание)\*\*\n\n(~{3,})text\n([\s\S]*?)\n\2[ \t]*$/gm;
  const text = body.replace(/\r\n/g, "\n");
  for (const match of text.matchAll(section)) sections.set(match[1], match[3]);
  const header = text.split(/^\*\*(?:Цитата|Замечание)\*\*$/m, 1)[0];
  return {
    ...item, file, kind: "comment",
    text: sections.get("Замечание") ?? text.trim(),
    quote: sections.get("Цитата"),
    context: sections.get("Соседний текст"),
    author: /^Автор: (.+)$/m.exec(header)?.[1],
    page: /^Страница: (https?:\/\/\S+)$/m.exec(header)?.[1],
    version: /^Версия: `([a-f0-9]{64})`$/m.exec(header)?.[1],
    revision: /^\[Документ в этой версии\]\((https:\/\/\S+)\)$/m.exec(header)?.[1],
  };
}

export function proposalForPanel({ title, body = "", ...item }) {
  return {
    ...item, kind: "proposal",
    title: title.replace(/^Правка /, ""),
    file: /^Файл проекта: content\/([^\r\n]+)\r?$/m.exec(body)?.[1],
    author: /^Предложил\(а\) через закрытый сайт: ([^\r\n]+)\r?$/m.exec(body)?.[1],
    part: /^Фрагмент проекта: ([^\r\n]+)\r?$/m.exec(body)?.[1],
  };
}

export function comparisonForPanel(patch) {
  return parsePatch(patch).flatMap((file) => file.hunks.flatMap((hunk) => {
    const groups = [];
    let oldLine = hunk.oldStart;
    let newLine = hunk.newStart;
    for (const [index, line] of hunk.lines.entries()) {
      const sign = line[0];
      if (sign === "\\" && groups.at(-1)?.type === "change") {
        const previous = hunk.lines[index - 1]?.[0];
        if (previous === "-") groups.at(-1).beforeNoNewline = true;
        if (previous === "+") groups.at(-1).afterNoNewline = true;
      }
      if (sign !== " " && sign !== "-" && sign !== "+") continue;
      const type = sign === " " ? "context" : "change";
      if (groups.at(-1)?.type !== type) groups.push({ type, oldLine, newLine, before: [], after: [] });
      const group = groups.at(-1);
      if (sign !== "+") {
        group.before.push(line.slice(1));
        oldLine++;
      }
      if (sign !== "-") {
        if (type === "change") group.after.push(line.slice(1));
        newLine++;
      }
    }
    return groups;
  }));
}
