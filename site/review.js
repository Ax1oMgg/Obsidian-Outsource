import { appearanceDialog } from "./appearance.js";
import { documentEditor } from "./document-editor.js";
import { addProperties, buildOutline, buildOverview } from "./note-view.js";
import { reviewsList } from "./reviews.js";
import { fileIcon, iconMarkup } from "./icons.js";

const graphUrl = "/?view=graph";

function element(tag, text, properties = {}) {
  const node = Object.assign(document.createElement(tag), properties);
  if (text) node.textContent = text;
  return node;
}

function icon(name) {
  const template = document.createElement("template");
  template.innerHTML = iconMarkup(name);
  return template.content.firstElementChild;
}

function control(label, glyph, className = "vkr-button", href) {
  const node = href ? element("a", "", { href, className }) : element("button", "", { type: "button", className });
  if (glyph) node.append(icon(glyph));
  node.append(element("span", label));
  return node;
}

async function api(url, data) {
  const response = await fetch(url, data ? {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  } : undefined);
  const reply = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(reply.error || "Запрос не выполнен. Проверьте подключение и обновите страницу.");
    error.status = response.status;
    throw error;
  }
  return reply;
}

let indexRequest;
function getIndex() {
  indexRequest ??= fetch("/static/contentIndex.json")
    .then((response) => {
      if (!response.ok) throw new Error();
      return response.json();
    })
    .catch((error) => {
      indexRequest = undefined;
      throw error;
    });
  return indexRequest;
}

let treeRequest;
function getTree() {
  treeRequest ??= api("/_review/tree.json").catch((error) => {
    treeRequest = undefined;
    throw error;
  });
  return treeRequest;
}

function documentUrl(slug) {
  const relative = slug === "index" ? "" : slug.replace(/\/index$/, "");
  return "/" + relative.split("/").map(encodeURIComponent).join("/");
}

function bindExplorer(nav, { attachmentPath, graphView, signal }) {
  const branches = nav.querySelectorAll("details[data-path]");
  const attachmentHref = "/?file=" + encodeURIComponent(attachmentPath);
  const selected = attachmentPath === null ? null :
    Array.from(nav.querySelectorAll("a[data-path]")).find((link) => link.getAttribute("href") === attachmentHref);
  if (graphView || attachmentPath !== null) {
    nav.querySelector('[aria-current="page"]')?.removeAttribute("aria-current");
    selected?.setAttribute("aria-current", "page");
  }

  const key = "vkr-project-folders";
  let saved = {};
  try { saved = JSON.parse(sessionStorage.getItem(key)) || {}; } catch {}
  const currentPath = nav.querySelector('[aria-current="page"]')?.dataset.path;
  for (const folder of branches) {
    const path = folder.dataset.path;
    folder.open = Boolean(currentPath?.startsWith(path + "/")) ||
      (Object.hasOwn(saved, path) ? Boolean(saved[path]) : folder.open);
    let open = folder.open;
    folder.addEventListener("toggle", () => {
      if (open === folder.open) return;
      open = folder.open;
      saved = { ...saved, [path]: open };
      try { sessionStorage.setItem(key, JSON.stringify(saved)); } catch {}
    }, { signal });
  }
}

function showAttachment(main, file, heading, breadcrumb) {
  const title = file?.name ?? "Файл не найден";
  const section = element("section", "", { className: "vkr-attachment" });
  heading.textContent = breadcrumb.textContent = document.title = title;
  if (file) {
    const download = control("Скачать файл", "download", "vkr-button vkr-primary", file.download);
    download.download = "";
    section.append(download);
    if (file.preview && file.type === "image") section.append(element("img", "", { src: file.preview, alt: file.name }));
    if (file.preview && ["video", "audio"].includes(file.type)) {
      section.append(element(file.type, "", { src: file.preview, controls: true, preload: "metadata" }));
    }
    if (file.preview && file.type === "pdf") section.append(element("iframe", "", { src: file.preview, title: file.name }));
  }
  main.append(section);
}


function searchDialog() {
  const dialog = element("dialog", "", { className: "vkr-search-dialog" });
  const title = element("h2", "Поиск по проекта", { id: "vkr-search-title" });
  dialog.setAttribute("aria-labelledby", title.id);
  const close = control("Закрыть поиск", "close", "vkr-button vkr-icon");
  close.onclick = () => dialog.close();
  const input = element("input", "", { type: "search", placeholder: "Название файла или тег", autofocus: true });
  input.setAttribute("aria-label", "Поиск по названиям и тегам");
  const results = element("div", "", { className: "vkr-search-results" });
  const status = element("p", "");
  status.setAttribute("role", "status");
  const header = element("div", "", { className: "vkr-row" });
  header.append(title, close);
  dialog.append(header, input, results, status);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      results.querySelector("a")?.focus();
    }
  });
  let request = 0;
  async function render() {
    const id = ++request;
    try {
      const [tree, index] = await Promise.all([getTree(), getIndex().catch(() => ({}))]);
      if (request !== id) return;
      const words = input.value.toLocaleLowerCase().trim().split(/\s+/);
      const tags = new Map(Object.values(index).map((item) => [documentUrl(item.slug), item.tags]));
      const matches = tree.files.filter((item) => {
        const haystack = [item.name, item.title, ...(tags.get(item.href) ?? [])].join(" ").toLocaleLowerCase();
        return words.every((word) => haystack.includes(word.replace(/^#/, "")));
      });
      results.replaceChildren(...matches.slice(0, 12).map((item) => control(item.title || item.name, fileIcon(item), "vkr-card", item.href)));
      status.textContent = matches.length ? "" : "Ничего не найдено.";
    } catch {
      if (request === id) status.textContent = "Не удалось загрузить поиск. Попробуйте ещё раз.";
    }
  }
  input.addEventListener("input", render);
  document.body.append(dialog);
  return () => {
    if (dialog.open) return;
    dialog.showModal();
    void render();
  };
}

function selectionAnchor(article) {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !article?.contains(selection.anchorNode) || !article.contains(selection.focusNode)) return;
  const range = selection.getRangeAt(0);
  const quote = range.toString().trim();
  if (!quote) return;
  const before = document.createRange();
  before.selectNodeContents(article);
  before.setEnd(range.startContainer, range.startOffset);
  const after = document.createRange();
  after.selectNodeContents(article);
  after.setStart(range.endContainer, range.endOffset);
  return {
    quote,
    context: before.toString().slice(-400) + " […] " + after.toString().slice(0, 400),
    range: range.cloneRange(),
    rect: range.getBoundingClientRect(),
  };
}

function layout(view) {
  const { page, attachmentPath, version, article, graphView, signal } = view;
  const pageTitle = document.querySelector('meta[name="vkr-title"]')?.content;
  const canvasPage = article?.classList.contains("canvas-page");
  const shell = document.querySelector("#quartz-body");
  const left = shell?.querySelector("aside.left");
  const right = shell?.querySelector("aside.right");
  const main = shell?.querySelector("main.center");
  const nav = left?.querySelector(".vkr-explorer");
  const treeHeader = left?.querySelector(".vkr-tree-header");
  if (!nav || !treeHeader || !right || !main) return;

  const heading = main.querySelector(".article-title") ?? article?.querySelector("h1");
  const pageHeader = main.querySelector(".page-header");
  const overview = page === "/" && !graphView && attachmentPath === null && article && pageHeader?.contains(heading);
  const title = graphView ? "Граф связей" : attachmentPath !== null ? attachmentPath.split("/").at(-1) :
    pageTitle || heading?.textContent.trim() || document.title;
  const hasSidePanel = !canvasPage && !main.querySelector(":scope > .bases-page") && attachmentPath === null;
  const mobile = element("header", "", { className: "vkr-mobile" });
  const navToggle = control("Открыть проводник", "menu", "vkr-button vkr-icon");
  const panelToggle = control("Оглавление и рецензия", "list", "vkr-button vkr-icon");
  const brand = control("Obsidian-Outsource", "leaf", "vkr-brand", "/");
  const mobileSearch = control("Поиск", "search");
  const mobileGraph = control("Граф связей", "graph", "vkr-button", graphUrl);
  const settings = control("Оформление", "settings", "vkr-button vkr-icon vkr-header-settings vkr-desktop-settings");
  const mobileSettings = control("Оформление", "settings", "vkr-button vkr-icon vkr-header-settings");
  settings.title = mobileSettings.title = "Оформление";
  settings.onclick = mobileSettings.onclick = appearanceDialog(element, control);
  mobile.append(navToggle, brand, panelToggle, mobileSettings);
  panelToggle.hidden = !hasSidePanel || overview;

  const top = element("header", "", { className: "vkr-top" });
  const crumb = element("div", "", { className: "vkr-crumb" });
  const breadcrumb = element("strong", overview ? "Обзор проекта" : title);
  const overviewLink = element("a", "Работа", { href: "/" });
  overviewLink.append(icon("caret"));
  crumb.append(overviewLink, breadcrumb);
  const actions = element("div", "", { className: "vkr-top-actions" });
  const comment = control("Замечание", undefined, "vkr-button vkr-header-comment");
  const edit = control("Предложить правку", undefined, "vkr-button vkr-primary vkr-header-edit");
  const editTools = element("div", "", { className: "vkr-edit-tools" });
  editTools.append(edit);
  const focus = control("Показать или скрыть правую панель", "panel", "vkr-button vkr-icon vkr-focus");
  focus.hidden = !hasSidePanel || overview;
  comment.hidden = edit.hidden = true;
  const search = control("Поиск по проекта", "search", "vkr-button vkr-icon");
  search.title = "Поиск по проекта (Ctrl+K)";
  const openGraph = control("Граф связей", "graph", "vkr-button vkr-icon", graphUrl);
  openGraph.title = "Граф связей";
  const account = element("form", "", { action: "/logout", method: "post", className: "vkr-account", hidden: true });
  actions.append(search, openGraph, comment, editTools, focus, settings);
  top.append(crumb, actions);

  const closeNav = control("Закрыть проводник", "close", "vkr-button vkr-icon vkr-drawer-close");
  treeHeader.append(closeNav);
  const navigatorTools = element("div", "", { className: "vkr-navigator-tools" });
  const mobileTools = element("div", "", { className: "vkr-mobile-tools" });
  mobileTools.append(mobileSearch, mobileGraph);
  navigatorTools.append(mobileTools, account);
  nav.after(navigatorTools);
  bindExplorer(nav, view);
  const openSearch = searchDialog();
  search.onclick = openSearch;
  mobileSearch.onclick = () => {
    closeDrawer("nav");
    openSearch();
  };
  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      openSearch();
    }
  }, { signal });

  const tabs = element("div", "", { className: "vkr-tabs" });
  const outlineTab = control("Оглавление", "list", "vkr-tab");
  const reviewTab = control("Рецензии", "comment", "vkr-tab");
  reviewTab.hidden = !version || !article || graphView;
  const closePanel = control("Закрыть панель", "close", "vkr-button vkr-icon vkr-sheet-close");
  const outline = element("section", "", { className: "vkr-outline", id: "vkr-outline" });
  const review = element("section", "", { className: "vkr-review", id: "vkr-review", hidden: true });
  const graph = right.querySelector(".graph");
  right.querySelector(".backlinks")?.remove();
  if (heading && article && version && !overview && !graphView) {
    buildOutline(outline, article, heading, title, closeDrawer, element, signal);
  }
  if (graphView && graph) {
    graph.querySelector("h3").textContent = "Весь проект";
    graph.querySelector(".global-graph-icon").setAttribute("aria-label", "Развернуть граф связей");
  } else {
    graph?.remove();
  }
  tabs.append(outlineTab, reviewTab, closePanel);
  right.prepend(tabs, outline, review);
  left.id = "vkr-navigation";
  right.id = "vkr-side";
  left.setAttribute("aria-label", "Проводник");
  right.setAttribute("aria-label", "Оглавление и рецензия");
  navToggle.setAttribute("aria-controls", left.id);
  panelToggle.setAttribute("aria-controls", right.id);
  focus.setAttribute("aria-controls", right.id);
  outlineTab.setAttribute("aria-controls", outline.id);
  reviewTab.setAttribute("aria-controls", review.id);
  const backdrop = element("button", "", { className: "vkr-backdrop", hidden: true, type: "button", tabIndex: -1 });
  backdrop.setAttribute("aria-label", "Закрыть панель");
  backdrop.setAttribute("aria-hidden", "true");
  shell.prepend(mobile, top, backdrop);
  shell.classList.add("vkr-shell");
  if (overview) shell.classList.add("vkr-home", "vkr-focused");
  if (!hasSidePanel) shell.classList.add("vkr-focused");
  if (canvasPage) {
    shell.classList.add("vkr-canvas");
    for (const [selector, label] of [
      [".canvas-zoom-in", "Увеличить"], [".canvas-zoom-out", "Уменьшить"],
      [".canvas-reset-view", "Сбросить масштаб"],
    ]) {
      const button = article.querySelector(selector);
      button?.setAttribute("aria-label", label);
      button?.setAttribute("title", label);
    }
  }

  const narrow = matchMedia("(max-width: 960px)");
  let drawer;
  let returnFocus;
  const syncPanels = () => {
    const collapsed = shell.classList.contains("vkr-focused");
    navToggle.setAttribute("aria-expanded", String(drawer === "nav"));
    panelToggle.setAttribute("aria-expanded", String(drawer === "panel"));
    focus.setAttribute("aria-expanded", String(!collapsed));
    left.inert = narrow.matches && drawer !== "nav";
    right.inert = narrow.matches ? drawer !== "panel" : collapsed;
    main.inert = narrow.matches && Boolean(drawer);
    mobile.inert = main.inert;
  };
  function closeDrawer(which = drawer, restore = true) {
    if (!drawer || drawer !== which) return;
    drawer = undefined;
    delete shell.dataset.drawer;
    backdrop.hidden = true;
    syncPanels();
    if (restore) returnFocus?.focus();
    returnFocus = undefined;
  }
  function openDrawer(which, opener) {
    if (!narrow.matches) return;
    if (drawer === which) return;
    closeDrawer(drawer, false);
    drawer = which;
    returnFocus = opener;
    shell.dataset.drawer = which;
    backdrop.hidden = false;
    syncPanels();
    (which === "nav" ? closeNav : closePanel).focus();
  }
  function selectPanel(mode, opener, reveal = true) {
    const showReview = mode === "review";
    outline.hidden = showReview;
    review.hidden = !showReview;
    outlineTab.setAttribute("aria-pressed", String(!showReview));
    reviewTab.setAttribute("aria-pressed", String(showReview));
    if (reveal) {
      shell.classList.remove("vkr-focused");
      syncPanels();
      openDrawer("panel", opener || panelToggle);
    }
  }
  navToggle.onclick = () => drawer === "nav" ? closeDrawer() : openDrawer("nav", navToggle);
  closeNav.onclick = () => closeDrawer();
  panelToggle.onclick = () => drawer === "panel" ? closeDrawer() : selectPanel(main.dataset.editing ? "review" : "outline", panelToggle);
  closePanel.onclick = () => closeDrawer();
  backdrop.onclick = () => closeDrawer();
  outlineTab.onclick = () => selectPanel("outline");
  reviewTab.onclick = () => selectPanel("review");
  focus.onclick = () => {
    shell.classList.toggle("vkr-focused");
    syncPanels();
  };
  const placeEdit = () => {
    if (narrow.matches) review.prepend(editTools);
    else focus.before(editTools);
  };
  narrow.addEventListener("change", () => {
    closeDrawer(drawer, false);
    placeEdit();
    syncPanels();
  }, { signal });
  placeEdit();
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !document.querySelector("dialog[open], .global-graph-outer.active")) closeDrawer();
  }, { signal });
  selectPanel("outline", undefined, false);
  syncPanels();

  if (version && heading && !graphView && document.querySelector('meta[name="vkr-heading"]')) {
    const sourceHeading = article?.querySelector("h1");
    if (sourceHeading && sourceHeading !== heading) {
      if (sourceHeading.id) heading.id = sourceHeading.id;
      sourceHeading.removeAttribute("id");
      (sourceHeading.closest(".el-h1") ?? sourceHeading).hidden = true;
    }
  }
  let overviewReviews;
  if (attachmentPath !== null) {
    if (article) article.hidden = true;
    if (heading) heading.textContent = title;
  } else if (graphView && graph) {
    if (heading) heading.textContent = title;
    if (article) article.hidden = true;
    const detail = element("p", "Quartz строит граф из ссылок между опубликованными страницами.", { className: "vkr-detail" });
    main.append(detail, graph);
    const graphCanvas = graph.querySelector(".graph-container");
    graphCanvas.dataset.cfg = JSON.stringify({ ...JSON.parse(graphCanvas.dataset.cfg), depth: -1, scale: 0.9, enableRadial: true, focusOnHover: true });
    main.append(element("p", "Нажмите на узел, чтобы открыть страницу. Граф можно перемещать и масштабировать.", { className: "vkr-graph-tip" }));
    outline.append(element("p", "Добавьте ссылку между заметками в Obsidian. После публикации она появится в графе."));
  } else if (overview) {
    heading.textContent = title;
    overviewReviews = buildOverview(pageHeader, article, element);
  } else if (pageHeader && heading && version) {
    heading.textContent = title;
    if (article) addProperties(pageHeader, article, element);
  }
  if (attachmentPath !== null && heading) {
    void getTree().then((tree) => {
      if (!signal.aborted) showAttachment(main, tree.files.find((item) => item.path === attachmentPath && item.href.startsWith("/?file=")), heading, breadcrumb);
    }).catch(() => {
      if (!signal.aborted) main.append(element("p", "Не удалось загрузить файл."));
    });
  }
  if (graphView) void getTree().then((tree) => {
    if (signal.aborted) return;
    const files = tree.files.filter((item) => item.type === "note" || item.type === "canvas");
    outline.append(...files.map((item) => control(item.title || item.name, fileIcon(item), "vkr-card", item.href)));
  }).catch(() => {
    if (!signal.aborted) outline.append(element("p", "Не удалось загрузить список материалов."));
  });
  return { comment, edit, review, reviewTab, outlineTab, panelToggle, account, selectPanel, closeDrawer, shell, main, left, overviewReviews };
}

function addReview(ui, enabled, { page, version, signal }) {

  if (!enabled) {
    ui.review.append(element("p", "Отправка замечаний сейчас недоступна."));
    return;
  }

  const form = element("form", "", { className: "vkr-form" });
  form.hidden = true;
  const heading = element("h3", "Замечание к странице");
  const newComment = control("Новое замечание", "comment");
  newComment.classList.add("vkr-new-comment");
  const cancel = control("Свернуть");
  cancel.onclick = () => {
    form.hidden = true;
    CSS.highlights?.delete("vkr-quote");
    newComment.focus();
  };
  const status = element("p", "", { className: "vkr-status" });
  status.setAttribute("role", "status");
  const clear = control("Убрать цитату", "close", "vkr-button vkr-clear");
  clear.hidden = true;
  const excerpt = element("blockquote", "", { hidden: true });
  const input = element("textarea", "", { id: "vkr-comment", required: true, maxLength: 3000, rows: 4, placeholder: "Что стоит уточнить или изменить?" });
  const label = element("label", "Текст замечания", { htmlFor: input.id });
  const send = control("Отправить замечание", undefined, "vkr-button vkr-primary");
  send.type = "submit";
  let anchor;

  function showQuote() {
    const hasQuote = Boolean(anchor);
    heading.textContent = hasQuote ? "Замечание к фрагменту" : "Замечание к странице";
    excerpt.textContent = anchor?.quote ?? "";
    excerpt.hidden = clear.hidden = !hasQuote;
  }
  clear.onclick = () => {
    anchor = undefined;
    CSS.highlights?.delete("vkr-quote");
    showQuote();
    input.focus();
  };
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!input.value.trim()) {
      status.textContent = "Введите текст замечания.";
      return;
    }
    const payload = { page, version, ...anchor, comment: input.value };
    send.disabled = input.readOnly = clear.disabled = true;
    status.textContent = "Отправляю…";
    status.classList.remove("vkr-error");
    try {
      const result = await api("/api/review", payload);
      if (signal.aborted) return;
      form.reset();
      anchor = undefined;
      CSS.highlights?.delete("vkr-quote");
      showQuote();
      status.textContent = "";
      form.hidden = true;
      ui.reviews.add(result);
      newComment.focus();
    } catch (error) {
      status.classList.add("vkr-error");
      status.textContent = error.message;
    } finally {
      send.disabled = input.readOnly = clear.disabled = false;
    }
  });
  form.append(heading, excerpt, clear, label, input, send, cancel, status);
  ui.review.prepend(newComment, form);
  ui.comment.hidden = false;
  const compose = (selection, opener) => {
    ui.review.dataset.editing = "false";
    ui.selectPanel("review", opener);
    if (send.disabled) return;
    form.hidden = false;
    if (selection?.quote.length > 2000) {
      status.classList.add("vkr-error");
      status.textContent = "Выделите фрагмент до 2000 символов.";
    } else if (selection) {
      anchor = { quote: selection.quote, context: selection.context };
      CSS.highlights?.set("vkr-quote", new Highlight(selection.range));
      status.classList.remove("vkr-error");
      status.textContent = "";
    }
    showQuote();
    input.focus({ preventScroll: true });
  };
  newComment.onclick = () => compose(undefined, newComment);
  return compose;
}

function addSelectionMenu(ui, review, edit, { article, signal }) {
  if (!review && !edit) return;
  const menu = element("div", "", { className: "vkr-selection", hidden: true });
  const comment = control("Замечание", "comment", "vkr-button vkr-primary");
  const suggest = control("Предложить правку", "pencil");
  const close = control("Закрыть", "close", "vkr-button vkr-icon");
  menu.append(...[review && comment, edit && suggest, close].filter(Boolean));
  document.body.append(menu);
  let selected;
  const hide = () => { menu.hidden = true; };
  menu.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse") event.preventDefault();
  });
  comment.onclick = () => {
    review(selected, ui.comment);
    hide();
  };
  suggest.onclick = () => {
    void edit(selected);
    hide();
  };
  close.onclick = hide;
  document.addEventListener("selectionchange", () => {
    if (menu.contains(document.activeElement) || menu.matches(":hover")) return;
    selected = selectionAnchor(article);
    if (!selected || matchMedia("(pointer: coarse)").matches || !selected.rect.width) {
      hide();
      return;
    }
    menu.hidden = false;
    const left = Math.max(8, Math.min(selected.rect.left, innerWidth - menu.offsetWidth - 8));
    const below = selected.rect.bottom + 8;
    const above = selected.rect.top - menu.offsetHeight - 8;
    menu.style.left = left + "px";
    menu.style.top = Math.max(8, below + menu.offsetHeight < innerHeight ? below : above) + "px";
  }, { signal });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hide();
  }, { signal });
  window.addEventListener("scroll", hide, { passive: true, signal });
  window.addEventListener("resize", hide, { signal });
  for (const [button, action] of [[ui.comment, review], [ui.edit, edit]]) {
    if (!action) continue;
    let saved;
    button.addEventListener("pointerdown", () => { saved = selectionAnchor(article); });
    button.onclick = () => {
      const selection = saved ?? selectionAnchor(article);
      saved = undefined;
      if (button === ui.comment) review(selection, ui.comment);
      else void edit(selection);
      hide();
    };
  }
}

let featuresRequest;
async function activate(ui, view) {
  const { page, version, article, graphView, signal } = view;
  featuresRequest ??= api("/api/features").catch(() => {
    featuresRequest = undefined;
    return {};
  });
  const features = await featuresRequest;
  if (signal.aborted) return;
  if (features.session) {
    const button = control("Выйти", "logout");
    button.title = "Выйти";
    button.type = "submit";
    ui.account.append(button);
    ui.account.hidden = false;
  }
  if (ui.overviewReviews) {
    reviewsList(ui.overviewReviews, { api, element, control, signal });
    return;
  }
  if (!article || !version || graphView) return;
  ui.reviews = reviewsList(ui.review, {
    api, element, control, article, page, signal,
    open: () => ui.selectPanel("review"),
    close: () => ui.closeDrawer("panel", false),
  });
  ui.reviewTab.addEventListener("click", () => void ui.reviews.refresh());
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !ui.review.hidden) void ui.reviews.refresh();
  }, { signal });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) void ui.reviews.refresh();
  }, { signal });
  const review = addReview(ui, features.comments, view);
  const edit = features.editor ? documentEditor(ui, { article, api, page, element, control, signal }) : undefined;
  addSelectionMenu(ui, review, edit, view);
}

let explorerScroll = 0;
document.addEventListener("nav", () => {
  const controller = new AbortController();
  const page = location.pathname.replace(/(?:\/index)?\.html$/, "").replace(/\/$/, "") || "/";
  const params = new URLSearchParams(location.search);
  const attachmentPath = page === "/" ? params.get("file") : null;
  const view = {
    page, attachmentPath, signal: controller.signal,
    version: attachmentPath === null ? document.querySelector('meta[name="vkr-version"]')?.content : undefined,
    article: document.querySelector("main.center article"),
    graphView: page === "/" && attachmentPath === null && params.get("view") === "graph",
  };
  const ui = layout(view);
  if (!ui) return;
  ui.left.scrollTop = explorerScroll;
  window.addCleanup(() => {
    explorerScroll = ui.left.scrollTop;
    controller.abort();
    CSS.highlights?.delete("vkr-quote");
    // Quartz patches the body from static HTML. Discard the enhanced layout and its controls.
    ui.shell.replaceWith(ui.shell.cloneNode(false));
  });
  void activate(ui, view);
});
