const { ItemView, Modal, Notice, Plugin, TFile, setIcon } = require("obsidian");
const { spawn } = require("node:child_process");
const { existsSync, readFileSync, realpathSync } = require("node:fs");
const path = require("node:path");

const viewType = "obsidian-outsource-author";

function execute(repo, executable, args, input, env, report) {
  return new Promise((resolve, reject) => {
    const process = spawn(executable, args, { cwd: repo, windowsHide: true, env });
    const output = [];
    const errors = [];
    let pending = "";
    const timeout = setTimeout(() => {
      process.kill();
      reject(new Error("Команда выполняется слишком долго. Обновите панель и проверьте состояние операции."));
    }, 240000);
    process.on("error", (error) => {
      clearTimeout(timeout);
      reject(new Error("Не удалось запустить " + executable + " (" + error.code + ")."));
    });
    process.stdin.on("error", () => {});
    process.stdin.end(input ? JSON.stringify(input) : "");
    process.stdout.on("data", (chunk) => output.push(chunk));
    process.stderr.setEncoding("utf8");
    process.stderr.on("data", (chunk) => {
      pending += chunk;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop();
      for (const line of lines) {
        try {
          const record = JSON.parse(line);
          if (record.progress) report?.(record.progress);
          else if (record.error) errors.push(record);
        } catch {
          if (line.trim()) errors.push({ error: line.trim() });
        }
      }
    });
    process.on("close", (code) => {
      clearTimeout(timeout);
      if (code !== 0) {
        const record = errors.at(-1);
        const message = record?.error || pending.trim() || "Команда завершилась с кодом " + code + ".";
        const error = new Error(message);
        error.details = record?.details ?? errors.slice(0, -1).map((item) => item.error).join("\n");
        reject(error);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(output).toString("utf8").trim()));
      } catch {
        reject(new Error("Команда вернула неожиданный ответ. Обновите панель и проверьте состояние."));
      }
    });
  });
}

function row(parent) { return parent.createDiv({ cls: "vkr-owner-row" }); }
function button(parent, text, action, primary = false, disabled = false) {
  const item = parent.createEl("button", { text, cls: primary ? "mod-cta" : "" });
  item.type = "button";
  item.disabled = disabled;
  item.addEventListener("click", action);
  return item;
}

function link(parent, text, url, config) {
  if (!url || !config) return;
  const { siteUrl: site, githubRepository } = config;
  if (!url.startsWith("https://github.com/" + githubRepository + "/") && !url.startsWith(site + "/") && url !== site) return;
  parent.createEl("a", { text, href: url, attr: { target: "_blank", rel: "noopener noreferrer" } });
}

function notice(parent, text, kind = "info") {
  return parent.createDiv({ cls: "vkr-owner-message is-" + kind, text, attr: { role: kind === "warning" ? "alert" : "status" } });
}

function problem(parent, error, label = "Операция не завершилась") {
  const technical = /^(?:gh:|GraphQL:|HTTP |fatal:|error:|unknown command)/i.test(error.message);
  let help = error.message;
  if (/would be overwritten/i.test(error.message)) {
    help = "Локальные изменения в кодовой папке мешают обновить ветку. Сохраните их отдельно и повторите операцию.";
  } else if (/not mergeable|merge conflict|cannot be cleanly created/i.test(error.message)) {
    help = "Эта правка конфликтует с текущей версией документа. Откройте заметку и сравните изменения перед повторной попыткой.";
  } else if (technical) {
    help = "Проверьте подключение и вход в GitHub. Затем обновите панель и повторите действие.";
  }
  const panel = notice(parent, label, "warning");
  panel.createEl("p", { text: help });
  const diagnostic = error.details || (help !== error.message ? error.message : "");
  if (diagnostic) {
    const details = panel.createEl("details");
    details.createEl("summary", { text: "Технические детали" });
    details.createEl("pre", { text: diagnostic });
  }
}

const reviewDate = new Intl.DateTimeFormat("ru", { day: "numeric", month: "short", year: "numeric" });
const sessionDate = new Intl.DateTimeFormat("ru", { dateStyle: "medium", timeStyle: "short" });
const reviewState = { OPEN: "Открыто", CLOSED: "Закрыто", MERGED: "Принято" };
function dateLabel(value) {
  const date = new Date(value ?? "");
  return Number.isNaN(date.getTime()) ? "" : reviewDate.format(date);
}

function sessionClient(agent) {
  const browser = Object.entries({ "Edg(?:A|iOS)?": "Edge", "OPR": "Opera", "YaBrowser": "Яндекс Браузер",
    "Firefox|FxiOS": "Firefox", "Chrome|CriOS": "Chrome", "Safari": "Safari" })
    .find(([pattern]) => new RegExp("(?:" + pattern + ")/").test(agent))?.[1] ?? "Неизвестный браузер";
  const system = Object.entries({ "Windows": "Windows", "Android": "Android", "iPhone|iPad": "iOS",
    "Macintosh": "macOS", "Linux": "Linux" }).find(([pattern]) => new RegExp(pattern).test(agent))?.[1];
  return [browser, system].filter(Boolean).join(" / ");
}

class ActionModal extends Modal {
  constructor(app, title, render) {
    super(app);
    this.title = title;
    this.render = render;
  }
  onOpen() {
    this.modalEl.addClass("vkr-owner-modal");
    this.setTitle(this.title);
    this.active = true;
    this.paint();
  }
  paint() {
    if (!this.active) return;
    this.contentEl.empty();
    this.contentEl.classList.add("vkr-owner-dialog");
    this.render(this.contentEl, () => this.close());
  }
  onClose() {
    this.active = false;
    this.contentEl.empty();
  }
}

class OwnerView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.tab = "reviews";
    this.filter = "open";
    this.cache = new Map();
    this.errors = new Map();
    this.loading = new Set();
    this.reviewVersion = 0;
    this.search = "";
  }
  link(parent, text, url) { link(parent, text, url, this.plugin.config); }
  getViewType() { return viewType; }
  getDisplayText() { return "Obsidian-Outsource"; }
  getIcon() { return "leaf"; }
  async onOpen() { await this.refresh(); }
  get key() { return this.tab === "reviews" ? this.filter : this.tab; }
  async refresh(quiet = false, key = this.key) {
    if (this.loading.has(key) || this.working) return;
    this.loading.add(key);
    const version = this.reviewVersion;
    const reviews = key === "open" || key === "archive";
    if (!quiet && this.key === key) this.draw();
    let changed = false;
    try {
      const data = key === "accounts" ? await this.plugin.account("list")
        : key === "sessions" ? await this.plugin.account("sessions")
        : reviews ? await this.plugin.run("inbox", key) : await this.plugin.run("publication");
      if (reviews && version !== this.reviewVersion) return;
      changed = this.errors.delete(key) || JSON.stringify(data) !== JSON.stringify(this.cache.get(key));
      this.cache.set(key, data);
      if (data.publication) this.publication = data.publication;
    } catch (error) {
      if (reviews && version !== this.reviewVersion) return;
      this.errors.set(key, error);
      changed = true;
    } finally {
      this.loading.delete(key);
      if (this.key === key && (!quiet || changed)) this.draw();
    }
  }
  showTab(tab, filter = this.filter) {
    this.tab = tab;
    this.filter = filter;
    this.draw();
    if (tab === "sessions" || !this.cache.has(this.key)) void this.refresh();
  }
  async work(action, format, { label = "Выполняем операцию…", update, reload } = {}) {
    if (this.working) return { error: new Error("Дождитесь завершения текущей операции.") };
    this.working = label;
    this.feedback = undefined;
    this.draw();
    try {
      const value = await action();
      update?.(value);
      const message = format?.(value);
      if (message) this.feedback = { message, warning: value?.warning };
      return { value };
    } catch (error) {
      this.feedback = { error };
      return { error };
    } finally {
      this.working = "";
      this.draw();
      if (reload) void this.refresh(true, reload);
      if (!this.cache.has(this.key)) void this.refresh(true);
    }
  }
  ask(title, description, label, action) {
    new ActionModal(this.app, title, (body, close) => {
      body.createEl("p", { text: description });
      const actions = row(body);
      button(actions, "Отмена", close);
      button(actions, label, () => { close(); void action(); }, true);
    }).open();
  }
  draw() {
    const host = this.contentEl;
    const scroll = host.scrollTop;
    host.empty();
    host.addClass("vkr-owner");
    const header = host.createDiv({ cls: "vkr-owner-header" });
    const identity = header.createDiv({ cls: "vkr-owner-identity" });
    setIcon(identity.createSpan({ cls: "vkr-owner-icon" }), "leaf");
    identity.createEl("h2", { text: "Obsidian-Outsource" });
    const shortcuts = row(header);
    this.link(shortcuts, "Сайт ↗", this.plugin.config?.siteUrl);
    const refresh = button(shortcuts, "", () => void this.refresh(), false, Boolean(this.working || this.loading.has(this.key)));
    refresh.classList.add("vkr-owner-icon-button");
    refresh.setAttribute("aria-label", "Обновить");
    refresh.title = "Обновить";
    setIcon(refresh, "refresh-cw");
    const tabs = host.createEl("nav", { cls: "vkr-owner-tabs", attr: { "aria-label": "Разделы панели автора" } });
    for (const [id, label] of [["reviews", "Рецензии"], ["publish", "Публикация"], ["accounts", "Учётные записи"], ["sessions", "Сессии"]]) {
      const control = button(tabs, label, () => this.showTab(id));
      control.setAttribute("aria-pressed", String(this.tab === id));
    }

    const body = host.createDiv({ cls: "vkr-owner-body" });
    if (this.working) notice(body, this.working);
    else if (this.feedback?.error) problem(body, this.feedback.error);
    else if (this.feedback?.message) notice(body, this.feedback.message, this.feedback.warning ? "warning" : "success");
    const error = this.errors.get(this.key);
    if (error) {
      problem(body, error, "Не удалось обновить данные");
      button(row(body), "Повторить", () => void this.refresh(), false, Boolean(this.working || this.loading.has(this.key)));
    }
    const data = this.cache.get(this.key);
    if (!data && !error) notice(body, "Загружаем данные…");
    if (this.tab === "accounts" && data) this.drawAccounts(body, data);
    if (this.tab === "sessions" && data) this.drawSessions(body, data);
    if (this.tab === "reviews") this.drawReviews(body, data);
    if (this.tab === "publish") this.drawPublish(body, data);
    host.scrollTop = scroll;
  }
  getNote(sitePath) {
    const config = this.publication;
    if (!sitePath || !config) return;
    const local = Object.keys(config.files).find((key) => config.files[key] === sitePath);
    const file = local && this.app.vault.getAbstractFileByPath(config.vaultFolder + "/" + local);
    if (file instanceof TFile) return file;
  }
  drawReviews(host, data) {
    const tools = host.createDiv({ cls: "vkr-owner-list-tools" });
    const filters = tools.createDiv({ cls: "vkr-owner-segments" });
    for (const [id, label] of [["open", "Открытые"], ["archive", "Архив"]]) {
      const count = this.cache.get(id)?.items.length;
      const control = button(filters, count === undefined ? label : label + " " + count, () => this.showTab("reviews", id));
      control.setAttribute("aria-pressed", String(this.filter === id));
    }
    if (!data) return;
    const search = tools.createEl("input", { type: "search", value: this.search,
      attr: { placeholder: "Поиск по рецензиям", "aria-label": "Поиск по рецензиям" } });
    const list = host.createDiv({ cls: "vkr-owner-list" });
    const render = () => {
      list.empty();
      const query = this.search.trim().toLocaleLowerCase("ru");
      const items = query ? data.items.filter((item) => [item.file, item.author, item.text, item.quote, item.title, "#" + item.number]
        .some((value) => value?.toLocaleLowerCase("ru").includes(query))) : data.items;
      if (!items.length) {
        list.createEl("p", { cls: "vkr-owner-empty", text: query ? "По запросу ничего не найдено."
          : this.filter === "open" ? "Открытых рецензий пока нет." : "Архив пока пуст." });
      }
      for (const item of items) this.drawReviewCard(list, item);
    };
    search.addEventListener("input", () => {
      this.search = search.value;
      render();
    });
    render();
  }
  noteTitle(item) {
    return this.getNote(item.file)?.basename ?? item.file?.split("/").at(-1)?.replace(/\.md$/i, "") ?? item.title;
  }
  drawReviewCard(host, item) {
    const comment = item.kind === "comment";
    const card = host.createEl("article", { cls: "vkr-owner-card vkr-owner-review" });
    const meta = card.createDiv({ cls: "vkr-owner-review-meta" });
    meta.createSpan({ cls: "vkr-owner-kind", text: comment ? "Замечание" : "Предложение правки" });
    if (item.state !== "OPEN") meta.createSpan({ text: reviewState[item.state] });
    const date = dateLabel(item.createdAt);
    if (date) meta.createEl("time", { text: date, attr: { datetime: item.createdAt } });
    card.createEl("h3", { text: this.noteTitle(item) });
    if (comment) {
      card.createEl("p", { cls: "vkr-owner-comment-preview", text: item.text || "Текст замечания отсутствует." });
      if (item.quote) card.createEl("blockquote", { cls: "vkr-owner-quote vkr-owner-quote-preview", text: item.quote });
    } else if (item.part) card.createEl("p", { text: item.part });
    const actions = row(card);
    button(actions, comment ? "Открыть замечание" : "Сравнить правку", () => this.openReview(item));
    if (item.author) actions.createSpan({ cls: "vkr-owner-author", text: item.author });
  }
  updateReview(item, state) {
    this.reviewVersion++;
    const updated = { ...item, state, updatedAt: new Date().toISOString() };
    for (const [key, target] of [["open", state === "OPEN"], ["archive", state !== "OPEN"]]) {
      const data = this.cache.get(key);
      if (!data) continue;
      const items = data.items.filter((entry) => entry.kind !== item.kind || entry.number !== item.number);
      if (target) items.unshift(updated);
      this.cache.set(key, { ...data, items });
    }
  }
  noteButton(parent, item, close) {
    const file = this.getNote(item.file);
    if (!file) return;
    button(parent, "Открыть заметку", () => {
      close();
      void this.app.workspace.getLeaf("tab").openFile(file).catch(() => new Notice("Не удалось открыть заметку."));
    });
  }
  reviewDetails(parent, item) {
    const details = parent.createEl("details", { cls: "vkr-owner-details" });
    details.createEl("summary", { text: "Сведения о рецензии" });
    const pairs = [["Запись", "#" + item.number], ["Состояние", reviewState[item.state]], ["Автор", item.author],
      ["Создано", dateLabel(item.createdAt)], ["Обновлено", dateLabel(item.updatedAt)], ["Файл", item.file], ["Версия", item.version]];
    const data = details.createEl("dl");
    for (const [name, value] of pairs) {
      if (!value) continue;
      data.createEl("dt", { text: name });
      data.createEl("dd", { text: value });
    }
    if (item.context) {
      details.createEl("h4", { text: "Окружающий текст" });
      details.createEl("p", { cls: "vkr-owner-multiline", text: item.context });
    }
    const links = row(details);
    this.link(links, "GitHub ↗", item.url);
    this.link(links, "Сайт ↗", item.page);
    this.link(links, "Версия документа ↗", item.revision);
    return details;
  }
  drawComparison(host, groups) {
    if (!groups.length) {
      notice(host, "GitHub не вернул текстовое сравнение. Откройте правку в GitHub через сведения о рецензии.", "warning");
      return;
    }
    const diff = host.createEl("section", { cls: "vkr-owner-comparison", attr: { "aria-label": "Сравнение версий" } });
    for (const group of groups) {
      if (group.type === "context") {
        diff.createEl("pre", { cls: "vkr-owner-context", text: group.before.join("\n") || "\u00a0" });
        continue;
      }
      const section = diff.createDiv({ cls: "vkr-owner-change" });
      for (const [key, label, line, noNewline] of [
        ["before", "Было", group.oldLine, group.beforeNoNewline],
        ["after", "Стало", group.newLine, group.afterNoNewline],
      ]) {
        const lines = group[key];
        const panel = section.createDiv({ cls: "vkr-owner-version is-" + key });
        const heading = panel.createDiv({ cls: "vkr-owner-version-title" });
        heading.createEl("strong", { text: label });
        if (lines.length) heading.createSpan({ text: "Строка " + line });
        if (lines.length) panel.createEl("pre", { text: lines.map((text) => text || "\u00a0").join("\n") });
        else panel.createEl("p", { text: key === "before" ? "Новый текст" : "Текст удалён" });
        if (noNewline && group.beforeNoNewline !== group.afterNoNewline) {
          panel.createEl("small", { text: "Без переноса в конце файла" });
        }
      }
    }
  }
  openReview(initial) {
    const comment = initial.kind === "comment";
    let item = initial;
    let comparison;
    let loading = !comment;
    let loadError;
    let operation;
    let failure;
    let result;
    let confirm;
    const load = async () => {
      loading = true;
      loadError = undefined;
      modal.paint();
      try {
        comparison = await this.plugin.run("diff", item.number);
        item = { ...item, ...comparison.item };
      } catch (error) {
        loadError = error;
      } finally {
        loading = false;
        modal.paint();
      }
    };
    const act = async (action, label, state, message) => {
      if (operation || this.working) return;
      confirm = failure = undefined;
      operation = label;
      const report = (stage) => { operation = stage; if (progressText) progressText.textContent = stage; };
      modal.paint();
      const args = [item.number, ...(action === "accept" || action === "split" ? [item.headRefOid] : [])];
      const response = await this.work(() => this.plugin.runProgress(action, args, report), message, {
        label, update: (value) => {
          if (action !== "accept" || value.merged) {
            item = { ...item, state };
            this.updateReview(item, state);
          }
        }, reload: action === "split" ? "open" : undefined,
      });
      operation = "";
      if (response.error) failure = response.error;
      else result = response.value;
      modal.paint();
    };
    let progressText;
    const modal = new ActionModal(this.app, this.noteTitle(initial), (body, close) => {
      progressText = undefined;
      body.classList.add("vkr-owner-review-dialog");
      modal.setTitle(this.noteTitle(item));
      const meta = body.createDiv({ cls: "vkr-owner-review-meta" });
      meta.createSpan({ cls: "vkr-owner-kind", text: comment ? "Замечание" : item.part || "Предложение правки" });
      if (item.state !== "OPEN") meta.createSpan({ text: reviewState[item.state] });
      if (comment) {
        body.createEl("p", { cls: "vkr-owner-multiline vkr-owner-review-text", text: item.text || "Текст замечания отсутствует." });
        if (item.quote) {
          const quote = body.createEl("section", { cls: "vkr-owner-citation" });
          quote.createEl("h4", { text: "К какому фрагменту" });
          quote.createEl("blockquote", { cls: "vkr-owner-quote vkr-owner-multiline", text: item.quote });
        }
      } else if (comparison) this.drawComparison(body, comparison.groups);
      else if (loading) notice(body, "Загружаем сравнение…");
      else if (loadError) {
        problem(body, loadError, "Не удалось загрузить сравнение");
        button(row(body), "Повторить", () => void load());
      }
      const details = this.reviewDetails(body, item);
      if (comparison?.canSplit && item.state === "OPEN" && !operation) {
        button(row(details), "Разбить на отдельные правки", () => {
          confirm = "split";
          modal.paint();
        }, false, Boolean(this.working));
      }
      const footer = body.createDiv({ cls: "vkr-owner-dialog-footer" });
      if (operation) progressText = notice(footer, operation);
      if (failure) problem(footer, failure);
      if (result?.warning) {
        problem(footer, { message: result.warning, details: result.details }, "Правка принята в GitHub. Импорт не завершился");
        const controls = row(footer);
        button(controls, "Открыть публикацию", () => { close(); this.showTab("publish"); }, true);
      } else if (result) notice(footer, comment ? (item.state === "OPEN" ? "Замечание снова открыто." : "Замечание закрыто.")
        : item.state === "MERGED" ? "Правка принята и синхронизирована." : result.created ? "Отдельные правки созданы." : "Правка отклонена.", "success");
      const actions = row(footer);
      if (!operation) this.noteButton(actions, item, close);
      const busy = Boolean(operation || this.working);
      if (confirm === "split") {
        notice(footer, "Каждый изменённый участок станет отдельной правкой. Исходное предложение уйдёт в архив.");
        const confirmation = row(footer);
        button(confirmation, "Отмена", () => { confirm = ""; modal.paint(); });
        button(confirmation, "Разбить", () => void act("split", "Разбиваем предложение…", "CLOSED",
          (value) => "Создано отдельных правок: " + value.created.length + "."), true, busy);
      } else if (comment && !result) {
        const open = item.state === "OPEN";
        button(actions, open ? "Закрыть замечание" : "Открыть снова", () => void act(
          open ? "close-issue" : "reopen-issue", open ? "Закрываем замечание…" : "Открываем замечание…",
          open ? "CLOSED" : "OPEN", () => open ? "Замечание закрыто." : "Замечание снова открыто."), true, busy);
      } else if (item.state === "OPEN" && comparison) {
        button(actions, "Отклонить", () => void act("reject", "Отклоняем правку…", "CLOSED", () => "Правка отклонена."), false, busy);
        button(actions, "Принять и импортировать", () => void act("accept", "Готовимся принять правку…", "MERGED",
          (value) => value.warning ? "Правка принята в GitHub. Импорт можно повторить в разделе «Публикация»." : "Правка принята и синхронизирована."),
          true, busy || !comparison.groups.length);
      }
      if (result && !result.warning) button(actions, "Готово", close, true);
    });
    modal.open();
    if (!comment) void load();
  }
  drawPublish(host, data) {
    const tasks = host.createEl("section", { cls: "vkr-owner-card vkr-owner-section" });
    tasks.createEl("h3", { text: "Синхронизация" });
    const controls = row(tasks);
    button(controls, "Проверить перед публикацией", () => void this.preview(), true, this.working);
    button(controls, "Импортировать принятые правки", () => this.ask("Импорт из GitHub",
      "Панель перенесёт принятые изменения в опубликованные заметки. При конфликте покажет имена файлов.", "Импортировать",
      () => this.work(() => this.plugin.run("import"), (result) => result.files.length
        ? "Импортировано заметок: " + result.files.length + "." : "Все принятые правки уже в Obsidian.",
      { label: "Импортируем принятые правки…", reload: "publication" })), false, this.working);
    if (!data) return;
    const deployment = data.deployment;
    const statusCard = host.createEl("section", { cls: "vkr-owner-card vkr-owner-section" });
    statusCard.createEl("h3", { text: "Развёртывание" });
    if (deployment) {
      let status = "Выпуск завершился с ошибкой";
      if (deployment.status !== "completed") status = "Выпуск выполняется";
      else if (deployment.deploy === "success") status = "Сайт обновлён";
      else if (deployment.conclusion === "cancelled") status = "Выпуск отменён";
      else if (deployment.conclusion === "success" && (!deployment.deploy || deployment.deploy === "skipped")) {
        status = "Сборка готова. Развёртывание пропущено.";
      }
      statusCard.createEl("p", { text: status });
      this.link(statusCard, "Журнал сборки ↗", deployment.url);
    } else statusCard.createEl("p", { text: "Для текущей версии сборка пока не найдена." });
    const files = Object.keys(data.publication.files);
    const tree = statusCard.createEl("details", { cls: "vkr-owner-details" });
    tree.createEl("summary", { text: "Опубликованные файлы (" + files.length + ")" });
    const list = tree.createEl("ul");
    for (const file of files) list.createEl("li", { text: file });
  }
  async preview() {
    await this.work(async () => {
      const plan = await this.plugin.run("preview");
      if (!plan.files.length && !plan.pending && !plan.stateChanged && !plan.publicationChanged) return "Изменений для публикации нет.";
      new ActionModal(this.app, "Предпросмотр публикации", (body, close) => {
        if (plan.pending) body.createEl("p", { text: "Локальный коммит готов. Можно повторить его отправку." });
        else {
          body.createEl("p", { text: "Читатели с доступом к порталу смогут скачать опубликованные исходники. Проверьте список файлов." });
          const files = body.createEl("ul");
          const changes = plan.changes ?? plan.files.map((path) => ({ path, removed: false }));
          changes.forEach(({ path, removed }) => files.createEl("li", { text: removed ? "Удаление — " + path : path }));
          if (!changes.length) body.createEl("p", { text: "Будут обновлены сведения о синхронизации." });
        }
        const controls = row(body);
        button(controls, "Отмена", close);
        button(controls, plan.pending ? "Повторить отправку" : "Опубликовать", () => {
          close();
          void this.work(() => this.plugin.run(plan.pending ? "retry-push" : "publish", plan.head, ...(plan.pending ? [] : [plan.plan])),
            () => "Отправлено в GitHub. Сайт обновится после сборки.",
            { label: "Отправляем файлы…", reload: "publication" });
        }, true);
      }).open();
      return "";
    }, (value) => value, { label: "Проверяем файлы публикации…" });
  }
  drawAccounts(host, accounts) {
    const actions = row(host);
    button(actions, "Добавить учётную запись", () => this.editAccount(), true, this.working || accounts.pending);
    if (accounts.pending) {
      notice(host, "Есть изменения доступа, которые ещё нужно применить на сайте.", "warning");
      button(actions, "Повторить применение", () => void this.work(() => this.plugin.account("retry"), () => "Доступ обновлён.",
        { reload: "accounts" }), true, this.working);
    }
    for (const item of accounts.accounts) {
      const card = host.createDiv({ cls: "vkr-owner-card" });
      card.createEl("strong", { text: item.name });
      card.createEl("p", { text: item.editor ? "Чтение, замечания и предложения правок" : "Чтение и замечания" });
      const controls = row(card);
      button(controls, "Скопировать пароль", async () => {
        try {
          const value = await this.plugin.account("password", { name: item.name });
          await navigator.clipboard.writeText(value.password);
          new Notice("Пароль скопирован.");
        } catch (error) { new Notice(error.message, 8000); }
      }, false, this.working || accounts.pending);
      button(controls, "Ссылка для входа", () => this.loginLink(item), false, this.working || accounts.pending);
      button(controls, "Изменить", () => this.editAccount(item), false, this.working || accounts.pending);
      button(controls, "Отключить вход", () => this.ask("Отключить вход",
        `После отключения логина ${item.name} открытые сеансы можно завершить на вкладке «Сессии».`,
        "Отключить вход", () => this.work(() => this.plugin.account("remove", { current: item.name }), () => "Вход отключён.",
          { reload: "accounts" })), false, this.working || accounts.pending || accounts.accounts.length === 1);
    }
  }
  loginLink(item) {
    const payload = { name: item.name };
    let pending = false;
    let result;
    let error;
    let message;
    const request = async (action) => {
      pending = true;
      error = undefined;
      message = undefined;
      modal.paint();
      try {
        const reply = await this.plugin.account(action, payload);
        result = action === "login-link" ? reply.link : action === "revoke-login-link" ? null : reply;
        if (action === "revoke-login-link") message = "Ссылка отозвана.";
        if (result?.url && modal.active) {
          try {
            await navigator.clipboard.writeText(result.url);
            message = "Ссылка скопирована.";
          } catch { message = "Выделите и скопируйте ссылку из поля."; }
        }
      } catch (failure) { error = failure; }
      finally {
        pending = false;
        modal.paint();
      }
    };
    const modal = new ActionModal(this.app, "Ссылка для входа", (body, close) => {
      body.createEl("p", { text: item.name });
      if (pending) notice(body, "Связываемся с порталом…");
      if (error) problem(body, error);
      if (message) notice(body, message, "success");
      if (result) {
        body.createEl("p", { text: "Действует до " + sessionDate.format(result.expires * 1000) });
        if (result.url) {
          const form = body.createDiv({ cls: "vkr-owner-form" });
          const label = form.createEl("label", { text: "Одноразовая ссылка" });
          const input = label.createEl("input", { type: "url", value: result.url, attr: { readonly: "" } });
          input.addEventListener("focus", () => input.select());
        } else {
          body.createEl("p", { text: "Есть активная ссылка. Создание новой отзовёт предыдущую." });
        }
      }
      const controls = row(body);
      button(controls, "Закрыть", close);
      if (result) button(controls, "Отозвать ссылку", () => void request("revoke-login-link"), false, pending);
      button(controls, result ? "Создать и скопировать новую" : "Создать и скопировать", () => void request("create-login-link"), true, pending);
    });
    modal.open();
    void request("login-link");
  }
  drawSessions(host, data) {
    if (!data.sessions.length) {
      host.createDiv({ cls: "vkr-owner-empty", text: "Активных сессий нет." });
      return;
    }
    const list = host.createDiv({ cls: "vkr-owner-list" });
    for (const item of data.sessions) {
      const card = list.createDiv({ cls: "vkr-owner-card" });
      const client = sessionClient(item.agent);
      card.createEl("strong", { text: item.name });
      card.createEl("p", { text: item.retired ? `${client} (вход отключён)` : client });
      for (const [label, value] of [["Вход", item.created], ["Последняя активность", item.lastSeen], ["Истекает", item.expires]]) {
        const date = new Date(value * 1000);
        const line = card.createEl("p", { text: label + " — " });
        line.createEl("time", { text: sessionDate.format(date), attr: { datetime: date.toISOString() } });
      }
      button(row(card), "Завершить сессию", () => this.ask("Завершить сессию",
        `Для продолжения в этом браузере (${item.name}, ${client}) потребуется снова войти на портал.`,
        "Завершить сессию", () => this.work(() => this.plugin.account("revoke-session", { id: item.id }),
          () => "Сессия завершена.", {
            update: () => this.cache.set("sessions", { sessions: data.sessions.filter(session => session.id !== item.id) }),
            reload: "sessions",
          })), false, this.working);
    }
  }
  editAccount(item) {
    new ActionModal(this.app, item ? "Изменить учётную запись" : "Новая учётная запись", (body, close) => {
      const form = body.createEl("form", { cls: "vkr-owner-form" });
      const loginLabel = form.createEl("label", { text: "Логин" });
      const login = loginLabel.createEl("input", { type: "text", value: item?.name ?? "", attr: { required: "", pattern: "[a-zA-Z][a-zA-Z0-9_\\-]{2,31}", maxlength: "32", autocomplete: "off" } });
      const passwordLabel = form.createEl("label", { text: "Новый пароль" });
      const password = passwordLabel.createEl("input", { type: "password", attr: { minlength: "12", maxlength: "128", autocomplete: "new-password" } });
      form.createEl("p", { text: item ? "Оставьте поле пустым, чтобы сохранить текущий пароль." : "Если поле пустое, панель создаст пароль. Его можно скопировать после сохранения." });
      const permission = form.createEl("label", { cls: "vkr-owner-permission" });
      const editor = permission.createEl("input", { type: "checkbox" });
      editor.checked = item?.editor ?? false;
      permission.createSpan({ text: "Разрешить предлагать правки" });
      const controls = row(form);
      button(controls, "Отмена", close);
      controls.createEl("button", { cls: "mod-cta", text: "Сохранить", attr: { type: "submit" } });
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const input = { current: item?.name, name: login.value, password: password.value, editor: editor.checked };
        password.value = "";
        close();
        void this.work(() => this.plugin.account("save", input), () => "Доступ обновлён на сайте.",
          { reload: "accounts" });
      });
      login.focus();
    }).open();
  }
}

module.exports = class OutsourcePlugin extends Plugin {
  async onload() {
    this.repo = (await this.loadData())?.repo;
    try {
      this.config = this.readConfig();
    } catch (error) {
      this.configError = error;
    }
    this.registerView(viewType, (leaf) => new OwnerView(leaf, this));
    this.addRibbonIcon("leaf", "Obsidian-Outsource", () => void this.openPanel());
    this.addCommand({ id: "open-author-panel", name: "Открыть панель автора", callback: () => void this.openPanel() });
    this.registerInterval(window.setInterval(() => {
      for (const { view } of this.app.workspace.getLeavesOfType(viewType)) {
        const doc = view.contentEl.ownerDocument;
        if (view.key !== "accounts" && !doc.hidden && view.contentEl.isShown() &&
          !view.contentEl.contains(doc.activeElement)) void view.refresh(true);
      }
    }, 180000));
  }
  async openPanel() {
    const leaf = this.app.workspace.getLeavesOfType(viewType)[0] ?? this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: viewType, active: true });
    await this.app.workspace.revealLeaf(leaf);
  }
  readConfig() {
    if (!this.repo || !path.isAbsolute(this.repo)) throw new Error("Установите плагин командой scripts/install-obsidian.ps1 из локального клона.");
    const read = (name) => JSON.parse(readFileSync(path.join(this.repo, name), "utf8").replace(/^\uFEFF/, ""));
    const config = read("portal.json");
    if (!/^[\w.-]+\/[\w.-]+$/.test(config.githubRepository)) throw new Error("Укажите githubRepository в portal.json.");
    let url;
    try { url = new URL(config.siteUrl); } catch { throw new Error("Укажите HTTPS-адрес портала в portal.json."); }
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("siteUrl должен быть HTTPS-адресом портала без пути.");
    }
    return { ...config, siteUrl: url.origin, vaultFolder: read("publication.json").vaultFolder };
  }
  projectPath() {
    if (!this.config) throw this.configError;
    const base = realpathSync(this.app.vault.adapter.getBasePath());
    const folder = this.config.vaultFolder;
    if (typeof folder !== "string" || path.isAbsolute(folder)) throw new Error("vaultFolder должен быть путём внутри хранилища.");
    const project = realpathSync(path.resolve(base, folder));
    const relative = path.relative(base, project);
    if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
      throw new Error("Выберите отдельную папку проекта внутри хранилища.");
    }
    return project;
  }
  run(action, ...args) {
    return this.runProgress(action, args);
  }
  runProgress(action, args, report) {
    const project = this.projectPath();
    const binary = path.join(process.env.ProgramFiles ?? "C:/Program Files", "nodejs/node.exe");
    return execute(this.repo, existsSync(binary) ? binary : "node", [path.join(this.repo, "scripts/owner.mjs"), action, ...args.map(String)],
      undefined, { ...process.env, VKR_OBSIDIAN_DIR: project, VKR_OWNER_PROGRESS: report ? "1" : "" }, report);
  }
  account(action, data) {
    if (!this.config) throw this.configError;
    const env = { ...process.env };
    const pathKey = Object.keys(env).find((name) => name.toLowerCase() === "path") ?? "Path";
    env[pathKey] = [env.APPDATA && path.join(env.APPDATA, "npm"), env.ProgramFiles && path.join(env.ProgramFiles, "nodejs"), env[pathKey]].filter(Boolean).join(path.delimiter);
    const binary = path.join(env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
    return execute(this.repo, binary, ["-NoLogo", "-NoProfile", "-NonInteractive", "-File",
      path.join(this.repo, "scripts/manage-accounts.ps1"), action], data, env);
  }
};
