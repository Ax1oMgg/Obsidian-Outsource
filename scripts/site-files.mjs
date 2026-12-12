import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { toString } from "../quartz-site/node_modules/mdast-util-to-string/index.js";
import remarkFrontmatter from "../quartz-site/node_modules/remark-frontmatter/index.js";
import remarkParse from "../quartz-site/node_modules/remark-parse/index.js";
import { unified } from "../quartz-site/node_modules/unified/index.js";
import { visit as visitMarkdown } from "../quartz-site/node_modules/unist-util-visit/index.js";
import { slugifyFilePath } from "../quartz-site/node_modules/@quartz-community/utils/dist/path.js";
import { parseDocument, visit } from "../quartz-site/node_modules/yaml/dist/index.js";
import { contentRoot, hash, inside, manifest, maxAssetBytes } from "./content.mjs";

const markdown = unified().use(remarkParse).use(remarkFrontmatter);
const image = new Set([".avif", ".gif", ".jpg", ".jpeg", ".png", ".svg", ".webp"]);
const audio = new Set([".flac", ".m4a", ".mp3", ".ogg", ".wav"]);
const video = new Set([".mp4", ".webm"]);
const href = (relative) => "/" + relative.split("/").map(encodeURIComponent).join("/");
const noteRoute = (slug) => slug === "index" ? "" : slug.replace(/\/index$/, "");
export const overviewPath = manifest.home;

async function write(directory, relative, content) {
  const target = inside(directory, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
}

function stageBase(bytes) {
  const yaml = parseDocument(bytes.toString("utf8"));
  if (yaml.errors.length) return bytes;
  let changed = false;
  visit(yaml, {
    Scalar(key, scalar) {
      if (key === "key" || typeof scalar.value !== "string") return;
      const updated = scalar.value.replace(/(\bfile\.inFolder\(\s*)(["'])(.*?)\2/g, (expression, call, quote, folder) => {
        const source = folder.replace(/^\/+|\/+$/g, "");
        const project = manifest.vaultFolder;
        if (source !== project && !source.startsWith(project + "/")) return expression;
        return call + quote + "vault" + source.slice(project.length) + quote;
      });
      if (updated === scalar.value) return;
      scalar.value = updated;
      changed = true;
    },
  });
  return changed ? String(yaml) : bytes;
}

const wikiKey = (name) => name.normalize("NFC").replace(/\.md$/i, "").toLowerCase();

function stageWikiLinks(text, parsed, relative, targets) {
  const literal = [];
  visitMarkdown(parsed, ["code", "inlineCode", "yaml"], ({ position }) => {
    literal.push([position.start.offset, position.end.offset]);
  });
  const projectPrefix = wikiKey(manifest.vaultFolder) + "/";
  const sourceFolder = path.posix.dirname(relative);
  return text.replace(/(?<!\\)(!?)\[\[([^\[\]#|\\\r\n]+)(#[^\[\]|\\\r\n]*)?(\\?\|[^\[\]\r\n]*)?\]\]/g,
    (link, embed, target, fragment = "", alias, offset) => {
      if (literal.some(([start, end]) => offset >= start && offset < end)) return link;
      const name = target.trim();
      const key = wikiKey(name.replace(/^\//, ""));
      const local = targets.get(wikiKey(path.posix.join(sourceFolder, name)));
      let match;
      if (key.startsWith(projectPrefix)) match = targets.get(key.slice(projectPrefix.length));
      else if (name.startsWith("/")) match = targets.get(key);
      else if (name.startsWith("./") || name.startsWith("../")) match = local;
      else {
        match = local ?? targets.get(key);
        if (!match) {
          const candidates = [...targets].filter(([file]) => file.endsWith("/" + key));
          if (candidates.length === 1) match = candidates[0][1];
        }
      }
      if (!match || (match.item.path !== overviewPath && match.item.type !== "base")) return link;
      const label = alias ?? (embed ? "" : "\\|" + name + (fragment ? " > " + fragment.slice(1) : ""));
      return embed + "[[/" + match.staged + fragment + label + "]]";
    });
}

export async function stageProject(directory) {
  const entries = [], reserved = new Set(), notes = [];
  for (const [relative, file] of Object.entries(manifest.files)) {
    const source = inside(contentRoot, file);
    const bytes = await readFile(source);
    if (bytes.length > maxAssetBytes) throw new Error("Файл больше лимита 25 МиБ: " + relative);
    const name = path.posix.basename(relative);
    const extension = path.extname(name).toLowerCase();
    const type = extension === ".md" ? "note" : extension === ".canvas" ? "canvas" :
      extension === ".base" ? "base" :
      image.has(extension) ? "image" : audio.has(extension) ? "audio" : video.has(extension) ? "video" :
        extension === ".pdf" ? "pdf" : "file";
    const id = hash(relative);
    const download = "/_vault/" + id + ".bin?name=" + encodeURIComponent(name);
    const item = { path: relative, name, type, download };
    let staged = relative === overviewPath ? "index.md" : file;
    let slug = slugifyFilePath(staged);
    if (type !== "file") {
      if (path.extname(file) !== extension) staged = file.slice(0, -extension.length) + extension;
      slug = slugifyFilePath(staged);
      const route = type === "note" ? noteRoute(slug) : slug;
      if (reserved.has(route) || staged.startsWith("vkr-files/") || staged.split("/").some((part) => part.startsWith("."))) {
        staged = "vkr-files/" + id + extension;
        slug = slugifyFilePath(staged);
      }
      reserved.add(type === "note" ? noteRoute(slug) : slug);
    }
    const entry = { item, source, file, staged, slug, version: hash(bytes) };
    entries.push(entry);
    if (type === "note") {
      const text = bytes.toString("utf8");
      const parsed = markdown.parse(text);
      const heading = parsed.children.find((node) => node.type === "heading" && node.depth === 1);
      item.name = name.slice(0, -extension.length);
      item.title = (heading && toString(heading).trim()) || item.name;
      item.hasHeading = Boolean(heading);
      notes.push({ entry, text, parsed });
      item.href = href(noteRoute(slug));
    } else if (type === "canvas") {
      try {
        const canvas = JSON.parse(bytes);
        if (Array.isArray(canvas?.nodes) && Array.isArray(canvas?.edges)) {
          await write(directory, staged, bytes);
          item.href = href(slug);
        }
      } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    } else if (type === "base") {
      await write(directory, staged, stageBase(bytes));
      entry.pageHref = href(slug);
    } else if (type !== "file") {
      await write(directory, staged, bytes);
      item.preview = href(slug);
    }
    item.href ??= "/?file=" + encodeURIComponent(relative);
  }
  const targets = new Map(entries.map((entry) => [wikiKey(entry.item.path), entry]));
  for (const { entry, text, parsed } of notes) {
    let stagedText = stageWikiLinks(text, parsed, entry.item.path, targets);
    // The site uses the file path for the address, even when old properties are present.
    const properties = parsed.children.find((node) => node.type === "yaml");
    if (properties) {
      const { start, end } = properties.position;
      const yaml = parseDocument(properties.value);
      const changed = yaml.errors.length === 0 && yaml.delete("permalink");
      if (changed) stagedText = stagedText.slice(0, start.offset) + "---\n" + String(yaml) + "---" + stagedText.slice(end.offset);
    }
    stagedText = stagedText.replaceAll("[[" + manifest.vaultFolder + "/", "[[vault/");
    await write(directory, entry.staged, stagedText);
  }
  if (!entries.some((entry) => entry.staged === "index.md")) await write(directory, "index.md", "# Проект\n");
  return entries;
}

export function projectIndex(entries) {
  return {
    name: manifest.vaultFolder.split("/").at(-1),
    folders: manifest.folders ?? [],
    files: entries.map(({ item }) => item),
  };
}

export async function writeProjectIndex(output, entries, tree) {
  const directory = path.join(output, "_vault");
  await mkdir(directory, { recursive: true });
  for (const { item, source } of entries) {
    const name = new URL(item.download, "https://example.invalid").pathname.split("/").at(-1);
    await cp(source, inside(directory, name));
  }
  await write(output, "_review/tree.json", JSON.stringify(tree));
}
