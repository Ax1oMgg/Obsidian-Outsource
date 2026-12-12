import path from "node:path";
import { fileIcon, iconMarkup } from "../site/icons.js";
import { overviewPath } from "./site-files.mjs";

export const htmlText = (value) => value.replace(/[&<>"']/g, (character) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);

export function createExplorer(tree) {
  const children = new Map([["", []], ...tree.folders.map((folder) => [folder, []])]);
  const add = (item) => {
    const parent = path.posix.dirname(item.path);
    const siblings = children.get(parent === "." ? "" : parent);
    if (!siblings) throw new Error("Нет родительской папки в снимке проекта: " + item.path);
    siblings.push(item);
  };
  for (const folder of tree.folders) add({ path: folder, name: path.posix.basename(folder), type: "folder" });
  for (const file of tree.files) add(file);

  const order = new Intl.Collator("ru", { numeric: true, sensitivity: "base" });
  for (const siblings of children.values()) {
    const rank = (item) => item.path === overviewPath ? 0 : item.type === "folder" ? 1 : 2;
    siblings.sort((a, b) => rank(a) - rank(b) || order.compare(a.name, b.name));
  }

  function branch(parent, currentPath) {
    const rows = children.get(parent).map((item) => {
      const name = htmlText(item.name);
      const source = htmlText(item.path);
      if (item.type === "folder") {
        const open = !parent || currentPath?.startsWith(item.path + "/") ? " open" : "";
        return '<li><details data-path="' + source + '"' + open + '><summary class="vkr-tree-row" title="' + name + '">' +
          iconMarkup("caret", "vkr-tree-caret") + iconMarkup("folder") + '<span>' + name + '</span></summary>' +
          branch(item.path, currentPath) + '</details></li>';
      }
      const current = currentPath === item.path ? ' aria-current="page"' : "";
      return '<li><a class="vkr-tree-row vkr-tree-file" data-path="' + source + '" href="' + htmlText(item.href) +
        '" title="' + name + '"' + current + '>' + iconMarkup(fileIcon(item)) + '<span>' + name + '</span></a></li>';
    });
    return '<ul class="vkr-tree-list">' + rows.join("") + '</ul>';
  }

  return (currentPath) => '<div class="vkr-tree-header"><h2>Проводник</h2></div>' +
    '<nav class="vkr-explorer" aria-label="Файлы проекта"><p class="vkr-tree-root">' + htmlText(tree.name) + '</p>' +
    branch("", currentPath) + '</nav>';
}
