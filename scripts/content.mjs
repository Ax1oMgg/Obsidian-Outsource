import { createHash } from "node:crypto";
import { readFile, realpath, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../", import.meta.url));
export const contentRoot = path.join(root, "content");
export const manifest = JSON.parse(await readFile(path.join(root, "publication.json"), "utf8"));
export const hash = (value) => createHash("sha256").update(value).digest("hex");
export const maxAssetBytes = 25 * 1024 * 1024;

export function isInside(directory, candidate) {
  const relative = path.relative(directory, candidate);
  return Boolean(relative && !relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative));
}

export function inside(directory, relative) {
  const candidate = path.resolve(directory, relative);
  if (!isInside(directory, candidate)) throw new Error("Путь выходит за пределы папки: " + relative);
  return candidate;
}

export async function readInside(directory, relative, missing = false) {
  try {
    const resolved = await realpath(inside(directory, relative));
    if (!isInside(directory, resolved)) throw new Error("Ссылка выходит за пределы папки: " + relative);
    return await readFile(resolved);
  } catch (error) {
    if (missing && error.code === "ENOENT") return undefined;
    throw error;
  }
}

export async function scanProject(directory) {
  const folders = [], files = [];
  async function walk(prefix = "") {
    const entries = await readdir(prefix ? inside(directory, prefix) : directory, { withFileTypes: true });
    for (const entry of entries.sort((first, second) => first.name.localeCompare(second.name, "ru", { numeric: true }))) {
      if (entry.name.startsWith(".")) continue;
      const relative = prefix + entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        folders.push(relative);
        await walk(relative + "/");
      } else if (entry.isFile()) files.push(relative);
    }
  }
  await walk();
  return { folders, files };
}

export async function checkPublication() {
  if (typeof manifest.home !== "string" || !manifest.home.endsWith(".md") || !Object.hasOwn(manifest.files, manifest.home)) {
    throw new Error("Главная заметка из поля home должна присутствовать в снимке публикации.");
  }
  const expected = new Set(Object.values(manifest.files));
  const entries = await readdir(contentRoot, { recursive: true, withFileTypes: true });
  if (entries.some((entry) => !entry.isFile() && !entry.isDirectory())) throw new Error("Снимок проекта содержит ссылку или специальный файл");
  const actual = entries.filter((entry) => !entry.isDirectory()).map((entry) =>
    path.relative(contentRoot, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"));
  if (actual.length !== expected.size || actual.some((name) => !expected.has(name))) {
    throw new Error("Содержимое content/ должно совпадать со списком в publication.json");
  }
  await Promise.all(actual.map((name) => readInside(contentRoot, name)));
}
