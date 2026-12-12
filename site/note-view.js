import { iconMarkup } from "./icons.js";

export function addProperties(header, article, element) {
  const data = JSON.parse(document.querySelector('meta[name="vkr-properties"]')?.content ?? "{}");
  if (!Object.keys(data).length) return;
  const block = element("section", "", { className: "vkr-properties" });
  const fields = element("dl");
  const valueNode = ({ label, href }) => href ? element("a", label, { href }) : element("span", label);
  block.append(element("h2", "Свойства"), fields);
  for (const [key, values] of Object.entries(data)) {
    const term = element("dt");
    term.innerHTML = iconMarkup("list");
    term.append(document.createTextNode(key));
    const definition = element("dd");
    definition.append(...values.map(valueNode));
    fields.append(term, definition);
  }
  header.append(block);

  const navigation = element("nav", "", { className: "vkr-document-nav" });
  navigation.setAttribute("aria-label", "Переходы между документами");
  for (const [key, label] of [["incoming", "Входящие ссылки"], ["outgoing", "Исходящие ссылки"]]) {
    const links = (data[key] ?? []).filter(({ title }) => title);
    if (!links.length) continue;
    const group = element("div", "", { className: "vkr-document-" + key });
    group.setAttribute("aria-label", label);
    group.append(...links.map(({ title, href }) => valueNode({ label: title, href })));
    navigation.append(group);
  }
  if (navigation.childElementCount) article.after(navigation);
}

export function buildOutline(outline, article, heading, title, closeDrawer, element, signal) {
  const source = article?.querySelector("h1");
  const headings = Array.from(article?.querySelectorAll("h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]") ?? [])
    .filter((item) => !(source === item && document.querySelector('meta[name="vkr-heading"]')) &&
      !item.closest(".footnotes, [data-footnotes]") && item.id !== "footnote-label");
  const root = { title, item: heading, id: source?.id, level: 0, children: [] };
  const ancestors = [root];
  for (const item of headings) {
    const level = Number(item.tagName.slice(1));
    while (ancestors.at(-1).level >= level) ancestors.pop();
    const node = { title: item.dataset.heading || item.textContent.trim(), item, level, children: [] };
    ancestors.at(-1).children.push(node);
    ancestors.push(node);
  }

  const tree = element("nav", "", { className: "vkr-outline-tree" });
  tree.setAttribute("aria-label", "Оглавление");
  const rows = [];
  function render(node, depth) {
    const branch = element("li");
    const row = element("div", "", { className: "vkr-outline-row" });
    row.style.setProperty("--depth", depth);
    const id = node.id || node.item?.id;
    const href = id ? "#" + encodeURIComponent(id) : "#";
    const link = element("a", node.title, { href });
    link.addEventListener("click", () => closeDrawer("panel", false));
    const toggle = element("button", "", { className: "vkr-outline-toggle", type: "button" });
    toggle.innerHTML = iconMarkup("caret");
    toggle.setAttribute("aria-label", "Ветка «" + node.title + "»");
    toggle.hidden = !node.children.length;
    let next;
    if (node.children.length) {
      next = element("ul", "", { id: "vkr-outline-branch-" + rows.length });
      toggle.setAttribute("aria-controls", next.id);
      toggle.setAttribute("aria-expanded", "true");
      toggle.onclick = () => toggle.setAttribute("aria-expanded", String(!(next.hidden = !next.hidden)));
    }
    row.append(toggle, link);
    rows.push({ item: node.item, row, link });
    branch.append(row);
    if (next) {
      next.append(...node.children.map((child) => render(child, depth + 1)));
      branch.append(next);
    }
    return branch;
  }
  const list = element("ul");
  list.append(render(root, 0));
  tree.append(list);
  outline.append(tree);
  function sync() {
    let current = rows[0];
    for (const row of rows.slice(1)) {
      if (row.item.getBoundingClientRect().top <= 140) current = row;
    }
    for (const row of rows) {
      if (row === current) row.link.setAttribute("aria-current", "location");
      else row.link.removeAttribute("aria-current");
    }
  }
  window.addEventListener("scroll", sync, { passive: true, signal });
  sync();
}

export function buildOverview(header, article, element) {
  header.classList.add("vkr-overview-header");
  const overview = element("div", "", { className: "vkr-overview-grid" });
  const reviews = element("section", "", { className: "vkr-overview-reviews" });
  const content = article.querySelector(".markdown-preview-view") ?? article;
  let section;
  for (const block of Array.from(content.children)) {
    const heading = block.matches("h2") ? block : block.querySelector(":scope.el-h2 > h2");
    if (heading) {
      section = element("section", "", { className: "vkr-overview-section" });
      if (heading.id) section.setAttribute("aria-labelledby", heading.id);
      block.before(section);
    }
    section?.append(block);
  }
  article.before(overview);
  overview.append(article, reviews);
  return reviews;
}
