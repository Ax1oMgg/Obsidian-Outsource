function quoteRange(article, quote, context) {
  const nodes = [];
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
  let text = "";
  while (walker.nextNode()) {
    const node = walker.currentNode;
    // Use all text nodes here to match the context captured by Range.toString().
    nodes.push({ node, offset: text.length });
    text += node.data;
  }
  const matches = [];
  for (let start = text.indexOf(quote); start >= 0; start = text.indexOf(quote, start + 1)) matches.push(start);
  const [before, after] = context?.split(" […] ") ?? [];
  const candidates = matches.length <= 1 ? matches : matches.filter((start) =>
    Boolean(before || after) && (!before || text.slice(0, start).endsWith(before)) &&
    (!after || text.startsWith(after, start + quote.length)));
  if (candidates.length !== 1) return;
  const start = candidates[0], end = start + quote.length;
  const from = nodes.findLast(({ offset, node }) => offset <= start && start < offset + node.length);
  const to = nodes.find(({ offset, node }) => offset < end && end <= offset + node.length);
  if (!from || !to || from.node.parentElement.closest("[hidden]") || to.node.parentElement.closest("[hidden]")) return;
  const range = document.createRange();
  range.setStart(from.node, start - from.offset);
  range.setEnd(to.node, end - to.offset);
  return range;
}

function showPatch(output, patch, element) {
  const sections = [];
  let hunk, oldLine, newLine;
  for (const line of patch.replace(/\n$/, "").split("\n")) {
    const start = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (start) {
      oldLine = Number(start[1]);
      newLine = Number(start[2]);
      const section = element("section", "", { className: "vkr-patch-block" });
      const label = element("h3", "Изменение " + (sections.length + 1));
      const rows = element("div", "", { className: "vkr-patch-rows" });
      section.append(label, rows);
      sections.push(section);
      hunk = { rows, previous: null };
      continue;
    }
    if (!hunk) continue;
    const sign = line[0];
    if (sign === "\\" && hunk.previous) {
      hunk.previous.append(element("span", "Нет перевода строки в конце файла", { className: "vkr-patch-note" }));
      continue;
    }
    if (![" ", "+", "-"].includes(sign)) continue;
    const type = sign === "+" ? "added" : sign === "-" ? "removed" : "context";
    const row = element("div", "", { className: "vkr-patch-row vkr-diff-" + type });
    const before = element("span", sign === "+" ? "" : String(oldLine++), { className: "vkr-patch-number" });
    const after = element("span", sign === "-" ? "" : String(newLine++), { className: "vkr-patch-number" });
    const prefix = element("span", sign === "-" ? "−" : sign);
    if (sign !== " ") prefix.setAttribute("aria-label", sign === "+" ? "Добавлено" : "Удалено");
    row.append(before, after, prefix, element("code", line.slice(1)));
    hunk.rows.append(row);
    hunk.previous = row;
  }
  if (sections.length) output.replaceChildren(...sections);
  else output.textContent = "Текстовое сравнение недоступно.";
}

export function reviewsList(container, { api, element, control, article, page, open, close, signal }) {
  const all = !page;
  const title = element("h2", "Открытые рецензии");
  const count = element("span", "", { className: "vkr-badge", hidden: true });
  const header = element("div", "", { className: "vkr-review-list-header" });
  const status = element("p", "", { className: "vkr-status" });
  status.setAttribute("role", "status");
  const retry = control("Повторить", undefined, "vkr-button");
  retry.hidden = true;
  const list = element("div", "", { className: "vkr-review-list" });
  header.append(title, count);
  container.append(header, status, retry, list);
  const query = new URLSearchParams(location.search);
  const selected = query.get("review");
  const action = query.get("action");
  let pendingLink = !all && selected;
  let items = [];
  let generation = 0;

  async function compare(item) {
    const dialog = element("dialog", "", { className: "vkr-diff vkr-proposal-dialog" });
    const heading = element("h2", "Предложение №" + item.number, { id: "vkr-proposal-title" });
    dialog.setAttribute("aria-labelledby", heading.id);
    const output = element("div", "Загружаю сравнение…", { className: "vkr-proposal-patch" });
    output.setAttribute("aria-live", "polite");
    const done = control("Закрыть");
    done.onclick = () => dialog.close();
    dialog.append(heading, output, done);
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
    try {
      const { patch } = await api("/api/reviews/compare?number=" + item.number);
      if (!patch) {
        output.textContent = "В GitHub нет текстового сравнения для этой правки.";
        return;
      }
      showPatch(output, patch, element);
    } catch (error) {
      output.textContent = error.message;
    }
  }

  function card(item) {
    const id = item.kind + "-" + item.number;
    const proposal = item.kind === "proposal";
    const label = proposal ? item.description ?? "Предложение правки" : "Замечание";
    const node = element("article", "", { className: "vkr-review-card", id: "review-" + id, tabIndex: -1 });
    const destination = item.href + "?review=" + id;
    node.append(all ? element("a", label, { href: destination }) : element("strong", label));
    const date = new Date(item.date);
    node.append(element("p", item.author + " • " + date.toLocaleDateString("ru-RU"), { className: "vkr-review-meta" }));
    if (item.text) node.append(element("p", item.text, { className: "vkr-review-text" }));
    if (item.quote) {
      node.append(element("blockquote", item.quote));
      if (all) node.append(element("a", "К месту в тексте", { href: destination + "&action=quote" }));
      else {
        const range = quoteRange(article, item.quote, item.context);
        if (!range) node.append(element("p", "Цитата больше не находится однозначно. Текст мог измениться.", { className: "vkr-review-meta" }));
        else {
          const jump = control("К месту в тексте", "link");
          jump.onclick = () => {
            close();
            if (CSS.highlights) CSS.highlights.set("vkr-quote", new Highlight(range));
            range.startContainer.parentElement.scrollIntoView({ block: "center" });
          };
          node.append(jump);
          if (pendingLink === id && action === "quote") node.dataset.openAction = "true";
        }
      }
    }
    if (proposal) {
      const button = all ? element("a", "Сравнить версии", { href: destination + "&action=compare" }) : control("Сравнить версии");
      if (!all) {
        button.onclick = () => void compare(item);
        if (pendingLink === id && action === "compare") node.dataset.openAction = "true";
      }
      node.append(button);
    }
    return node;
  }

  function render() {
    count.hidden = false;
    count.textContent = String(items.length);
    list.replaceChildren();
    if (all) {
      const groups = new Map();
      for (const item of items) {
        if (!groups.has(item.href)) {
          const section = element("section", "", { className: "vkr-review-group" });
          const label = element("h3");
          label.append(element("a", item.title, { href: item.href }));
          section.append(label);
          groups.set(item.href, section);
          list.append(section);
        }
        groups.get(item.href).append(card(item));
      }
    } else list.append(...items.map(card));
    if (pendingLink) {
      const target = Array.from(list.children).find((item) => item.id === "review-" + pendingLink);
      pendingLink = false;
      open();
      if (target) {
        target.focus();
        if (target.dataset.openAction) target.querySelector("button")?.click();
      }
    }
  }

  async function refresh() {
    const request = ++generation;
    status.textContent = items.length ? "" : "Загружаю рецензии…";
    retry.hidden = true;
    try {
      const incoming = await api("/api/reviews" + (all ? "" : "?page=" + encodeURIComponent(page)));
      if (signal.aborted || request !== generation) return;
      items = incoming;
      status.textContent = items.length ? "" : "Открытых рецензий пока нет.";
      render();
    } catch (error) {
      if (signal.aborted || request !== generation) return;
      status.textContent = error.message;
      retry.hidden = false;
    }
  }
  retry.onclick = () => void refresh();
  void refresh();
  return {
    refresh,
    add(value) {
      const incoming = Array.isArray(value) ? value : [value];
      if (!incoming.length) return;
      generation++;
      const keys = new Set(incoming.map((item) => item.kind + "-" + item.number));
      items = [...incoming, ...items.filter((previous) => !keys.has(previous.kind + "-" + previous.number))]
        .sort((a, b) => b.date.localeCompare(a.date) || b.number - a.number);
      retry.hidden = true;
      status.textContent = incoming[0].kind === "comment" ? "Замечание отправлено." : "Правки отправлены.";
      render();
    },
  };
}
