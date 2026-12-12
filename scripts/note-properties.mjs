import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseDocument } from "../quartz-site/node_modules/yaml/dist/index.js";
import { htmlText } from "./explorer.mjs";

const keys = ["links", "incoming", "outgoing", "tags"];
const normalize = (value) => value.normalize("NFC").replaceAll("\\", "/").replace(/^\//, "")
  .replace(/\.md$/i, "").toLocaleLowerCase("ru");

function resolveLink(items, source, input) {
  const wiki = /^\[\[([^\]]+)\]\]$/.exec(input);
  const markdown = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(input);
  const [target, alias] = wiki ? wiki[1].split("|") : markdown ? [markdown[2], markdown[1]] : [input];
  const [address, fragment] = target.trim().split(/#(.*)/s);
  let decoded = address;
  try { decoded = decodeURIComponent(address); } catch {}
  const relative = normalize(path.posix.join(path.posix.dirname(source.path), decoded));
  const absolute = normalize(decoded);
  const find = (key) => items.find(({ item }) => normalize(item.path) === key);
  const candidates = items.filter(({ item }) => normalize(item.name) === absolute);
  const match = !address && fragment ? { item: source } :
    find(relative) ?? find(absolute) ?? (candidates.length === 1 ? candidates[0] : undefined);
  if (match) return {
    label: alias?.trim() || match.item.title || match.item.name,
    title: match.item.title || match.item.name,
    href: match.item.href + (fragment ? "#" + encodeURIComponent(fragment.trim().toLowerCase().replace(/\s+/g, "-")) : ""),
  };
  if (/^https?:\/\//i.test(target)) return { label: alias?.trim() || target, href: target };
  return { label: alias?.trim() || (wiki ? target : input) };
}

export async function noteMetadata(entries, entry) {
  const text = await readFile(entry.source, "utf8");
  const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*$/m.exec(text);
  if (!header || header.index !== 0) return "";
  const yaml = parseDocument(header[1]);
  if (yaml.errors.length) return "";
  const properties = {};
  for (const key of keys) {
    const field = yaml.get(key);
    const raw = field?.toJSON?.() ?? field;
    const values = Array.isArray(raw) ? raw : [raw];
    const rows = values.flatMap((value) => {
      const input = (Array.isArray(value) && value.length === 1 && Array.isArray(value[0]) && value[0].length === 1 &&
        typeof value[0][0] === "string" ? "[[" + value[0][0] + "]]" : typeof value === "string" ? value : "").trim();
      if (!input) return [];
      if (key !== "tags") return [resolveLink(entries, entry.item, input)];
      const tag = input.replace(/^#/, "");
      return [{ label: "#" + tag, href: "/tags/" + tag.split("/").map((part) => encodeURIComponent(part)).join("/") }];
    });
    if (rows.length) properties[key] = rows;
  }
  return Object.keys(properties).length
    ? '<meta name="vkr-properties" content="' + htmlText(JSON.stringify(properties)) + '">'
    : "";
}
