import { lstat, mkdir, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { contentRoot, hash, inside, isInside, manifest, maxAssetBytes, readInside, root, scanProject } from "./content.mjs";

const [, , direction, ...flags] = process.argv;
const apply = flags.includes("--apply");
const json = flags.includes("--json");
const targets = flags.filter((flag) => flag.startsWith("--file="));
const onlyFile = targets[0]?.slice("--file=".length);
if (!["publish", "import"].includes(direction) || targets.length > 1 ||
  flags.some((flag) => !["--apply", "--json", ...targets].includes(flag)) ||
  (targets.length && (!onlyFile || (direction === "publish" && apply)))) {
  throw new Error("node scripts/sync.mjs publish|import [--apply] [--json] [--file=…]");
}

const projectPath = process.env.VKR_OBSIDIAN_DIR;
if (!projectPath || !path.isAbsolute(projectPath)) throw new Error("Укажите абсолютный путь к папке проекта в VKR_OBSIDIAN_DIR или используйте плагин.");
const obsidian = await realpath(projectPath);
const expectedSource = manifest.sourceFolder === "." ? obsidian : inside(obsidian, manifest.sourceFolder);
const source = await realpath(expectedSource);
if (source !== expectedSource) throw new Error("Папка проекта является ссылкой");
const checkout = await realpath(root);
if (path.relative(checkout, source) === "" || isInside(checkout, source) || isInside(source, checkout)) {
  throw new Error("Выберите папку проекта и клон Git, которые находятся отдельно друг от друга.");
}
let checkedContent;
try {
  checkedContent = await realpath(contentRoot);
} catch (error) {
  if (error.code !== "ENOENT") throw error;
  checkedContent = contentRoot;
}
if (checkedContent !== contentRoot) throw new Error("Папка content является ссылкой");

const statePath = path.join(root, "publication-state.json");
const state = await readFile(statePath, "utf8").then(JSON.parse).catch((error) => {
  if (error.code !== "ENOENT") throw error;
  return {};
});
const oldState = JSON.stringify(state);
const publicationPath = path.join(root, "publication.json");
let publication = manifest;
if (!onlyFile && direction === "publish" && manifest.sourceFolder === ".") {
  const { folders, files } = await scanProject(source);
  if (!files.includes(manifest.home)) throw new Error("Главная заметка из поля home не найдена в папке проекта.");
  publication = { ...manifest, folders, files: Object.fromEntries(files.map((name) => [name, Object.hasOwn(manifest.files, name) ? manifest.files[name] : "vault/" + name])) };
}
const publicationChanged = JSON.stringify(publication) !== JSON.stringify(manifest);
const previousFolders = new Set(manifest.folders ?? []);
const publishedFolders = new Set(publication.folders ?? []);
const folderChanges = [
  ...Array.from(publishedFolders).filter((folder) => !previousFolders.has(folder)).map((path) => ({ path, removed: false })),
  ...Array.from(previousFolders).filter((folder) => !publishedFolders.has(folder)).map((path) => ({ path, removed: true })),
];

function publicationCopy(name, bytes) {
  const extension = path.extname(name).toLowerCase();
  if (extension === ".md") return Buffer.from(bytes.toString("utf8").replace(/\r\n/g, "\n"));
  if (extension !== ".canvas") return bytes;
  let canvas;
  try { canvas = JSON.parse(bytes); } catch { return bytes; }
  if (!Array.isArray(canvas?.nodes)) return bytes;
  for (const node of canvas.nodes) {
    if (node.type !== "file" || typeof node.file !== "string") continue;
    const prefix = publication.vaultFolder + "/";
    const localName = node.file.startsWith(prefix) ? node.file.slice(prefix.length) : node.file;
    if (Object.hasOwn(publication.files, localName)) node.file = publication.files[localName];
    else if (Object.hasOwn(publication.files, path.posix.join(path.posix.dirname(name), localName))) {
      node.file = publication.files[path.posix.join(path.posix.dirname(name), localName)];
    }
  }
  return Buffer.from(JSON.stringify(canvas, null, 2) + "\n");
}

const writes = [];
const conflicts = [];
const selected = Object.entries(publication.files).filter(([, remoteName]) => !onlyFile || remoteName === onlyFile);
if (onlyFile && (selected.length !== 1 || path.extname(selected[0][0]).toLowerCase() !== ".md")) {
  throw new Error("Заметка отсутствует в списке публикации: " + onlyFile);
}
for (const [localName, remoteName] of selected) {
  if (direction === "import" && path.extname(localName).toLowerCase() !== ".md") continue;
  const local = await readInside(source, localName, direction === "import" || Boolean(onlyFile));
  if (!local && direction === "publish") throw new Error("В Obsidian отсутствует заметка: " + localName);
  if (direction === "publish" && local.length > maxAssetBytes) throw new Error("Файл больше лимита 25 МиБ: " + localName);
  const remote = await readInside(contentRoot, remoteName, direction === "publish");
  const published = local && publicationCopy(localName, local);
  const localHash = published && hash(published);
  const remoteHash = remote && hash(remote);
  if (localHash === remoteHash) {
    state[remoteName] = remoteHash;
    continue;
  }
  if (direction === "import" && state[remoteName] === remoteHash) continue;
  const current = direction === "publish" ? remoteHash : localHash;
  if (current && state[remoteName] !== current) {
    conflicts.push(remoteName);
    continue;
  }
  const directory = direction === "publish" ? contentRoot : source;
  const target = inside(directory, direction === "publish" ? remoteName : localName);
  const bytes = direction === "publish" ? published : remote;
  writes.push({ target, directory, bytes, original: direction === "publish" ? remote : local, localName });
  state[remoteName] = hash(bytes);
}
if (direction === "publish") for (const [localName, remoteName] of Object.entries(manifest.files)) {
  if (Object.hasOwn(publication.files, localName)) continue;
  const original = await readInside(contentRoot, remoteName, true);
  if (original && state[remoteName] !== hash(original)) {
    conflicts.push(remoteName);
    continue;
  }
  if (original) writes.push({ target: inside(contentRoot, remoteName), directory: contentRoot, original, localName });
  delete state[remoteName];
}
if (conflicts.length) throw new Error("Есть несогласованные правки. Сравните обе версии: " + conflicts.join(", "));
const files = writes.map(({ target, directory }) => path.relative(directory, target));
const plan = hash(JSON.stringify({
  state,
  publication,
  files: writes.map(({ target, bytes, original }) => [target, bytes && hash(bytes), original && hash(original)]),
}));
if (apply && process.env.VKR_SYNC_EXPECTED_PLAN && process.env.VKR_SYNC_EXPECTED_PLAN !== plan) {
  throw new Error("После предпросмотра файлы изменились. Откройте предпросмотр заново.");
}
if (apply) {
  for (const { target, directory, original } of writes) {
    const parent = path.dirname(target);
    await mkdir(parent, { recursive: true });
    if (path.relative(directory, parent) !== path.relative(directory, await realpath(parent))) {
      throw new Error("Папка назначения является ссылкой: " + parent);
    }
    const status = await lstat(target).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (status && !status.isFile()) throw new Error("Назначение не является обычным файлом: " + target);
    const current = status && await readFile(target);
    if (Boolean(current) !== Boolean(original) || (current && !current.equals(original))) {
      throw new Error("Файл изменился во время синхронизации: " + path.relative(directory, target));
    }
  }
  for (const { target, bytes } of writes) {
    if (bytes) await writeFile(target, bytes);
    else await unlink(target);
  }
  if (publicationChanged) await writeFile(publicationPath, JSON.stringify(publication, null, 2) + "\n");
  if (JSON.stringify(state) !== oldState) await writeFile(statePath, JSON.stringify(state, null, 2) + "\n");
}
if (json) {
  console.log(JSON.stringify({
    files, plan, publicationChanged, stateChanged: JSON.stringify(state) !== oldState,
    changes: [...writes.map(({ localName, bytes }) => ({ path: localName, removed: !bytes })),
      ...folderChanges.map(({ path, removed }) => ({ path: path + "/", removed }))],
  }));
} else {
  for (const { target } of writes) console.log(path.relative(root, target));
  console.log(writes.length || publicationChanged ? (apply ? "Изменения применены." : "Предпросмотр. Для записи добавьте --apply.") : "Изменений нет.");
}
