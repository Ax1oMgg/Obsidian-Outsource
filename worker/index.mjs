import { getDocument, github, HttpError, proposeEdit } from "./github.mjs";
import { loginRequest, manageLoginLink, manageSessions, requireLogin, signedInUser } from "./login.mjs";
import { partDescription, partText, proposalBranch, proposalKey, proposalParts } from "./proposal-parts.mjs";
import { compareProposal, listReviews, reviewItem } from "./reviews.mjs";

const noStore = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
const json = (data, status = 200) => Response.json(data, { status, headers: noStore });

async function readBody(request, limit) {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    throw new HttpError(415, "Ожидается JSON.");
  }
  if (!request.body) throw new HttpError(400, "Запрос пуст.");
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let length = 0;
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) {
        await reader.cancel();
        throw new HttpError(413, "Запрос слишком большой.");
      }
      text += decoder.decode(value, { stream: true });
    }
    const data = JSON.parse(text + decoder.decode());
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
    return data;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "Не удалось прочитать запрос.");
  }
}

function field(value, max, required = false) {
  if (value == null && !required) return "";
  if (typeof value !== "string" || value.length > max || (required && !value.trim())) {
    throw new HttpError(422, "Проверьте длину и содержимое полей.");
  }
  return value.trim();
}

function preformatted(value) {
  const fence = "~".repeat(Math.max(3, ...Array.from(value.matchAll(/~+/g), (match) => match[0].length + 1)));
  return fence + "text\n" + value + "\n" + fence;
}

async function addComment(env, data, chapter, page, author) {
  if (data.version !== chapter.version) throw new HttpError(409, "Глава обновилась. Перезагрузите страницу.");
  const comment = field(data.comment, 3000, true);
  const quote = field(data.quote, 2000);
  const context = field(data.context, 1200);
  const label = quote ? "Замечание к фрагменту" : "Замечание к странице";
  const revision = chapter.commit && "https://github.com/" + env.GITHUB_REPO + "/blob/" + chapter.commit + "/content/" + chapter.file.split("/").map(encodeURIComponent).join("/");
  const body = [
    "Автор: " + author,
    "Страница: " + page,
    "Версия: `" + chapter.version + "`",
    revision && "[Документ в этой версии](" + revision + ")",
    quote && "**Цитата**\n\n" + preformatted(quote),
    quote && context && "**Соседний текст**\n\n" + preformatted(context),
    "**Замечание**\n\n" + preformatted(comment),
  ].filter(Boolean).join("\n\n");
  const issue = await github(env, "/issues", { method: "POST", body: { title: label + " " + chapter.file, body } });
  return json(reviewItem("comment", issue, chapter, author, { text: comment, quote, context }), 201);
}

export async function handleRequest(request, env, identify = signedInUser) {
  const url = new URL(request.url);
  if (url.pathname === "/login" || url.pathname === "/login/link" || url.pathname === "/logout") return loginRequest(request, env, url);
  if (url.pathname === "/api/admin/login-links") return manageLoginLink(request, env, url);
  if (url.pathname === "/api/admin/sessions" || url.pathname.startsWith("/api/admin/sessions/")) return manageSessions(request, env, url);
  const author = await identify(request, env);
  if (!author) return requireLogin(request, url) ?? json({ error: "Требуется вход на сайт проекта." }, 403);
  const response = await authenticatedRequest(request, env, url, author);
  if (author.cookie) response.headers.set("set-cookie", author.cookie);
  return response;
}

async function authenticatedRequest(request, env, url, author) {
  if (!url.pathname.startsWith("/api/")) {
    const asset = await env.ASSETS.fetch(request);
    const response = new Response(asset.body, asset);
    for (const [name, value] of Object.entries(noStore)) response.headers.set(name, value);
    response.headers.set("x-robots-tag", "noindex, nofollow");
    if (url.pathname.startsWith("/_vault/")) {
      const file = url.searchParams.get("name")?.split(/[\\/]/).at(-1) || "attachment";
      const encoded = encodeURIComponent(file).replace(/['()*]/g, (character) => "%" + character.charCodeAt(0).toString(16));
      response.headers.set("content-disposition", "attachment; filename*=UTF-8''" + encoded);
      response.headers.set("content-type", "application/octet-stream");
      response.headers.set("content-security-policy", "sandbox; default-src 'none'");
    } else if (url.pathname.toLowerCase().endsWith(".svg")) {
      response.headers.set("content-security-policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'");
    }
    return response;
  }

  try {
    const editor = author.editor && Boolean(env.GITHUB_EDITOR_TOKEN ?? env.GITHUB_PROJECT_TOKEN);
    if (url.pathname === "/api/features" && request.method === "GET") {
      return json({
        comments: Boolean(env.GITHUB_ISSUES_TOKEN ?? env.GITHUB_PROJECT_TOKEN),
        editor: Boolean(editor),
        session: Boolean(env.VKR_MANAGED_ACCOUNTS ?? env.VKR_ACCOUNTS),
        accountRevision: author.accountRevision,
      });
    }
    const isComment = url.pathname === "/api/review" && request.method === "POST";
    const isEdit = url.pathname === "/api/edit" && ["GET", "POST"].includes(request.method);
    const isList = url.pathname === "/api/reviews" && request.method === "GET";
    const isComparison = url.pathname === "/api/reviews/compare" && request.method === "GET";
    if (!isComment && !isEdit && !isList && !isComparison) throw new HttpError(404, "Маршрут не найден.");
    if (isEdit && !editor) throw new HttpError(403, "Редактор доступен только разрешённым пользователям.");
    if (request.method === "POST" && request.headers.get("origin") !== url.origin) {
      throw new HttpError(403, "Запрос должен быть отправлен с сайта проекта.");
    }

    const data = request.method === "POST" ? await readBody(request, isEdit ? 256_000 : 20_000) : {};
    const page = request.method === "GET" ? url.searchParams.get("page") : data.page;
    const index = await env.ASSETS.fetch(new URL("/_review/documents.json", url));
    const documents = await index.json();
    if (isComparison) return json(await compareProposal(env, documents, url.searchParams.get("number")));
    if (isList && page === null) return json(await listReviews(env, documents));
    if (typeof page !== "string" || !Object.hasOwn(documents, page)) throw new HttpError(404, "Документ не найден.");
    const chapter = documents[page];
    if (isList) return json(await listReviews(env, documents, chapter));
    if (isComment) return await addComment(env, data, chapter, url.origin + page, author.name);

    const current = await getDocument(env, chapter.file);
    if (request.method === "GET") return json({ text: current.text, base: current.base });
    if (typeof data.base !== "string" || !/^[a-f0-9]{40}$/.test(data.base)) {
      throw new HttpError(409, "Не найдена исходная версия. Перечитайте страницу.");
    }
    if (typeof data.submission !== "string" || !/^[a-f0-9-]{36}$/.test(data.submission)) {
      throw new HttpError(409, "Обновите страницу, чтобы отправить изменения отдельными предложениями.");
    }
    if (typeof data.text !== "string" || !data.text.trim() || data.text.length > 125_000) {
      throw new HttpError(422, "Документ пуст или превышает допустимый размер.");
    }
    let document = current;
    if (data.base !== current.base) {
      const comparison = await github(env, `/compare/${data.base}...${current.base}?per_page=1`, { editor: true, allowMissing: true });
      if (comparison?.status !== "ahead") throw new HttpError(409, "История документа изменилась. Перечитайте страницу.");
      document = await getDocument(env, chapter.file, data.base);
    }
    const parts = proposalParts(document.text, data.text);
    if (!parts) throw new HttpError(422, "Изменилось слишком много строк. Отправьте правки к нескольким разделам по очереди.");
    if (!parts.length) throw new HttpError(422, "Документ не изменился.");
    const cursor = data.cursor ?? 0;
    if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor >= parts.length) throw new HttpError(422, "Неверный номер части предложения.");
    const end = Math.min(cursor + 5, parts.length);
    const proposals = [];
    const seed = await proposalKey([data.submission, document.path, document.base, author.name, data.text]);
    for (let index = cursor; index < end; index++) {
      const part = parts[index];
      const description = partDescription(part, index, parts.length);
      const pull = await proposeEdit(env, document, {
        text: partText(document.text, part), author: author.name, branch: await proposalBranch(seed, index), description,
      });
      if (pull.state == null || pull.state === "open") proposals.push(reviewItem("proposal", pull, chapter, author.name, { description }));
    }
    return json({ proposals, next: end < parts.length ? end : null, submitted: parts.length }, 201);
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status);
    console.error("Review request failed", error.name);
    return json({ error: "Запрос не удалось выполнить. Попробуйте позже." }, 502);
  }
}

export default { fetch: (request, env) => handleRequest(request, env) };
