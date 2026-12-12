export function documentEditor(ui, { article, api, page, element, control, signal }) {
  let active;
  let saving = false;
  const editLabel = ui.edit.querySelector("span");
  const originalLabel = editLabel.textContent;
  const reading = [ui.main.querySelector(".page-header"), article, ui.main.querySelector(".vkr-document-nav")].filter(Boolean);
  const notice = element("p", "", { className: "vkr-editor-notice", hidden: true });
  notice.setAttribute("role", "status");
  reading[0].before(notice);
  ui.edit.hidden = false;

  const section = element("section", "", { className: "vkr-document-editor", hidden: true });
  section.setAttribute("aria-label", "Предложение правки");
  const bar = element("div", "", { className: "vkr-editor-bar" });
  const actions = element("div", "", { className: "vkr-editor-controls" });
  const source = control("Markdown", undefined, "vkr-button");
  const cancel = control("Отмена");
  const finish = control("К чтению", undefined, "vkr-button vkr-primary vkr-editor-finish");
  const status = element("p", "", { className: "vkr-status" });
  status.setAttribute("role", "status");
  const mount = element("div", "", { className: "vkr-editor-content" });
  actions.append(source, cancel, finish);
  bar.append(element("strong", "Правка документа"), actions, status);
  section.append(bar, mount);
  notice.after(section);
  const help = element("p", "При возврате к чтению каждый изменённый участок появится здесь отдельной правкой.", { className: "vkr-edit-info", hidden: true });
  ui.review.append(help);

  function busy(waiting) {
    saving = waiting;
    ui.edit.disabled = source.disabled = cancel.disabled = finish.disabled = waiting;
    mount.inert = waiting;
  }

  function message(node, text, error = false) {
    node.textContent = text;
    node.classList.toggle("vkr-error", error);
    node.hidden = !text;
  }

  function toggleMode(sourceMode) {
    source.setAttribute("aria-pressed", String(sourceMode));
    source.querySelector("span").textContent = sourceMode ? "С форматированием" : "Markdown";
    active.editor.mode(sourceMode);
    active.editor.focus();
  }

  function reset() {
    const { editor, hidden, scroll } = active;
    editor.destroy();
    active = undefined;
    delete ui.main.dataset.editing;
    delete ui.review.dataset.editing;
    section.hidden = help.hidden = true;
    reading.forEach((node, index) => { node.hidden = hidden[index]; });
    ui.outlineTab.inert = ui.comment.inert = false;
    editLabel.textContent = originalLabel;
    (ui.edit.getClientRects().length ? ui.edit : ui.panelToggle).focus({ preventScroll: true });
    window.scrollTo(0, scroll);
  }

  finish.onclick = async () => {
    if (!active || saving) return;
    if (!active.editor.changed()) {
      reset();
      return;
    }
    const text = active.pending?.text ?? active.editor.text();
    const payload = active.pending ?? { page, base: active.base, text, submission: crypto.randomUUID(), cursor: 0 };
    const size = new TextEncoder().encode(JSON.stringify({ ...payload, cursor: Number.MAX_SAFE_INTEGER })).length;
    if (!text.trim() || text.length > 125000 || size > 256000) {
      message(status, "Документ пуст или превышает допустимый размер.", true);
      return;
    }
    active.pending = payload;
    active.editor.readOnly(true);
    busy(true);
    message(status, "Отправляю правки…");
    try {
      let total;
      do {
        const result = await api("/api/edit", payload);
        total = result.submitted;
        ui.reviews.add(result.proposals);
        payload.cursor = result.next;
        if (result.next !== null) message(status, `Отправлено правок: ${result.next} из ${total}.`);
      } while (payload.cursor !== null);
      busy(false);
      reset();
      message(notice, `Отправлено правок: ${total}.`);
      ui.selectPanel("review", ui.panelToggle);
    } catch (error) {
      if (!payload.cursor && [409, 422].includes(error.status)) {
        delete active.pending;
        active.editor.readOnly(false);
      }
      message(status, active.pending ? error.message + " Нажмите «К чтению», чтобы продолжить отправку." : error.message, true);
      busy(false);
      (finish.getClientRects().length ? finish : ui.edit).focus({ preventScroll: true });
    }
  };

  source.onclick = () => toggleMode(source.getAttribute("aria-pressed") !== "true");
  cancel.onclick = () => {
    const question = active.pending ? "Выйти? Уже отправленные правки останутся в рецензиях." : "Отменить все изменения в этом черновике?";
    if (!active.editor.changed() || window.confirm(question)) reset();
  };
  window.addEventListener("beforeunload", (event) => {
    if (saving || active?.editor.changed()) {
      event.preventDefault();
      event.returnValue = true;
    }
  }, { signal });
  document.addEventListener("beforenav", (event) => {
    if (!active) return;
    const question = active.pending ? "Перейти к другому документу? Уже отправленные правки останутся в рецензиях." :
      "Перейти к другому документу и выйти из черновика без сохранения?";
    if (saving || (active.editor.changed() && !window.confirm(question))) event.preventDefault();
  }, { signal });
  signal.addEventListener("abort", () => active?.editor.destroy(), { once: true });

  return async (selection) => {
    if (saving) return;
    if (active) {
      await finish.onclick();
      return;
    }
    busy(true);
    editLabel.textContent = "Загружаю…";
    message(notice, "Загружаю документ…");
    try {
      const [{ text, base }, { mountMarkdown }] = await Promise.all([
        api("/api/edit?page=" + encodeURIComponent(page)), import("./markdown-editor.js"),
      ]);
      if (signal.aborted) return;
      const quote = selection?.quote;
      const candidate = quote ? text.indexOf(quote) : -1;
      const start = candidate >= 0 && text.indexOf(quote, candidate + 1) < 0 ? candidate : undefined;
      ui.closeDrawer("panel", false);
      const hidden = reading.map((node) => node.hidden);
      const scroll = window.scrollY;
      section.hidden = false;
      active = { base, hidden, scroll, editor: mountMarkdown(mount, text, start, () => message(status, "")) };
      reading.forEach((node) => { node.hidden = true; });
      ui.main.dataset.editing = ui.review.dataset.editing = "true";
      ui.outlineTab.inert = ui.comment.inert = true;
      help.hidden = false;
      ui.selectPanel("review", undefined, false);
      editLabel.textContent = "К чтению";
      message(notice, "");
      message(status, "");
      busy(false);
      toggleMode(false);
      if (start === undefined) section.scrollIntoView({ block: "start" });
    } catch (error) {
      if (signal.aborted) return;
      if (active) reset();
      else section.hidden = true;
      editLabel.textContent = originalLabel;
      ui.closeDrawer("panel", false);
      message(notice, error.message, true);
      notice.scrollIntoView({ block: "nearest" });
    } finally {
      busy(false);
    }
  };
}
