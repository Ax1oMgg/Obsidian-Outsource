import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build as bundle } from "vite";
import { checkPublication, root } from "./content.mjs";
import { createExplorer, htmlText } from "./explorer.mjs";
import { noteMetadata } from "./note-properties.mjs";
import { projectIndex, stageProject, writeProjectIndex } from "./site-files.mjs";

await checkPublication();
const output = path.join(root, "public");
const generator = path.join(root, "quartz-site");
const staging = await mkdtemp(path.join(os.tmpdir(), "outsource-quartz-"));
let entries;
try {
  entries = await stageProject(staging);
  await rm(output, { recursive: true, force: true });
  const build = spawnSync(process.execPath, ["quartz/bootstrap-cli.mjs", "build", "-d", staging, "-o", output, "--concurrency", "2"], {
    cwd: generator,
    stdio: "inherit",
  });
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error("Quartz не собрал сайт.");
} finally {
  if (!path.basename(staging).startsWith("outsource-quartz-")) throw new Error("Неожиданная временная папка.");
  await rm(staging, { recursive: true, force: true });
}

const commit = process.env.GITHUB_SHA ?? spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).stdout?.trim();
const documents = Object.create(null);
const pages = new Map();
const explorerPaths = new Map();
const outputFiles = await readdir(output, { recursive: true, withFileTypes: true });
const htmlFiles = outputFiles.filter((file) => file.isFile() && file.name.endsWith(".html"))
  .map((file) => path.relative(output, path.join(file.parentPath, file.name)).split(path.sep).join("/"));
const baseDownloads = new Map();
const htmlPaths = new Set(htmlFiles);
for (const entry of entries) {
  const { item, slug, file, version } = entry;
  const htmlPath = slug + ".html";
  if (item.type === "base" && htmlPaths.has(htmlPath)) {
    item.href = entry.pageHref;
    baseDownloads.set(htmlPath, item.download);
  }
  if (item.type === "note" || ((item.type === "canvas" || item.type === "base") && !item.href.startsWith("/?"))) {
    explorerPaths.set(htmlPath, item.path);
  }
  if (item.type !== "note") continue;
  const { path: sourcePath, title, href } = item;
  const record = { version, file, path: sourcePath, title, href, commit: /^[a-f0-9]{40}$/.test(commit ?? "") ? commit : null };
  const routes = slug.endsWith("/index") ? [item.href, item.href + "/index"] : [item.href];
  for (const route of routes) {
    if (Object.hasOwn(documents, route)) throw new Error("Несколько документов по одному адресу: " + route);
    documents[route] = record;
  }
  pages.set(slug + ".html", { ...item, ...record, properties: await noteMetadata(entries, entry) });
}
const tree = projectIndex(entries);
const explorer = createExplorer(tree);
const tools = '<script src="/_review/appearance-init.js" data-persist></script><link rel="stylesheet" href="/_review/review.css" data-persist><script type="module" src="/_review/review.js" data-persist></script>';
for (const relative of htmlFiles) {
  const htmlPath = path.join(output, relative);
  const page = pages.get(relative);
  let html = await readFile(htmlPath, "utf8");
  html = html.replace(/<aside class="left sidebar"([^>]*)>/, (_, attributes) =>
    '<aside class="left sidebar vkr-explorer-sidebar"' + attributes + '>' + explorer(explorerPaths.get(relative)));
  const baseDownload = baseDownloads.get(relative);
  if (baseDownload) {
    html = html.replace("</main>", '<p><a download href="' + htmlText(baseDownload) + '">Скачать исходный файл .base</a></p></main>');
  }
  let metadata = "";
  if (page) {
    const title = htmlText(page.title);
    metadata = '<meta name="vkr-version" content="' + page.version + '"><meta name="vkr-title" content="' + title + '">';
    if (page.hasHeading) metadata += '<meta name="vkr-heading" content="first-h1">';
    metadata += page.properties;
    html = html.replace(/<title>[\s\S]*?<\/title>/, () => "<title>" + title + "</title>");
  }
  await writeFile(htmlPath, html.replace("</head>", metadata + tools + "</head>"));
}
await mkdir(path.join(output, "_review"), { recursive: true });
await cp(path.join(root, "site"), path.join(output, "_review"), { recursive: true });
await bundle({
  configFile: false,
  publicDir: false,
  build: {
    outDir: path.join(output, "_review"),
    emptyOutDir: false,
    lib: { entry: path.join(root, "site-editor", "markdown.js"), formats: ["es"], fileName: () => "markdown-editor.js" },
  },
});
await writeProjectIndex(output, entries, tree);
for (const [family, styles] of [["inter", ["index.css"]], ["literata", ["index.css", "wght-italic.css"]]]) {
  const source = path.join(root, "node_modules", "@fontsource-variable", family);
  const target = path.join(output, "_review", "fonts", family);
  await mkdir(path.join(target, "files"), { recursive: true });
  await cp(path.join(source, "LICENSE"), path.join(target, "LICENSE"));
  for (const style of styles) {
    const css = await readFile(path.join(source, style), "utf8");
    await writeFile(path.join(target, style), css);
    for (const [, file] of css.matchAll(/url\(\.\/(files\/[^)]+)\)/g)) {
      await cp(path.join(source, file), path.join(target, file));
    }
  }
}
await writeFile(path.join(output, "_review", "documents.json"), JSON.stringify(documents));
