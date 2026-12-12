import { fromBase64 } from "./encoding.mjs";

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function encodeText(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export async function github(env, end, { method = "GET", body, editor = false, allowMissing = false, diff = false } = {}) {
  const token = (editor ? env.GITHUB_EDITOR_TOKEN : env.GITHUB_ISSUES_TOKEN) ?? env.GITHUB_PROJECT_TOKEN;
  if (!token) throw new HttpError(503, "Интеграция с GitHub ещё не подключена.");
  const response = await fetch("https://api.github.com/repos/" + env.GITHUB_REPO + end, {
    method,
    redirect: "manual",
    headers: {
      authorization: "Bearer " + token,
      accept: diff ? "application/vnd.github.diff" : "application/vnd.github+json",
      "user-agent": "obsidian-outsource-review",
      "content-type": "application/json",
      "x-github-api-version": "2022-11-28",
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  if (allowMissing && response.status === 404) return null;
  if (!response.ok) {
    console.error("GitHub API", method, response.status);
    const error = new HttpError(502, "GitHub не принял запрос. Попробуйте позже.");
    error.upstreamStatus = response.status;
    throw error;
  }
  return diff ? response.text() : response.json();
}

export async function getDocument(env, file, revision, request = github.bind(null, env)) {
  const head = revision ?? (await request("/git/ref/heads/" + encodeURIComponent(env.GITHUB_BRANCH), { editor: true })).object.sha;
  const path = "content/" + file;
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  const document = await request("/contents/" + encoded + "?ref=" + head, { editor: true, allowMissing: Boolean(revision) });
  if (!document) throw new HttpError(409, "Файл не найден в этой версии документа.");
  if (document.encoding !== "base64" || document.size > 192_000) throw new HttpError(422, "Файл слишком большой для редактора.");
  return { encoded, path, base: head, sha: document.sha, text: new TextDecoder().decode(fromBase64(document.content)) };
}

export async function proposeEdit(env, document, { text, author, branch, description, previous }, request = github.bind(null, env)) {
  const existing = async () => {
    const head = encodeURIComponent(env.GITHUB_REPO.split("/")[0] + ":" + branch);
    const pulls = await request("/pulls?state=all&head=" + head + "&base=" + encodeURIComponent(env.GITHUB_BRANCH), { editor: true });
    return pulls.find((pull) => pull.head.ref === branch && pull.base.ref === env.GITHUB_BRANCH);
  };
  let put = true;
  try {
    await request("/git/refs", { editor: true, method: "POST", body: { ref: "refs/heads/" + branch, sha: document.base } });
  } catch (error) {
    if (error.upstreamStatus !== 422) throw error;
    const saved = await existing();
    if (saved) return saved;
    const head = await request("/git/ref/heads/" + branch, { editor: true, allowMissing: true });
    if (!head) throw error;
    const staged = await getDocument(env, document.path.slice("content/".length), head.object.sha, request);
    if (staged.text === text) put = false;
    else if (head.object.sha !== document.base || staged.sha !== document.sha) {
      throw new HttpError(409, "Ветка предложения изменилась. Откройте документ заново.");
    }
  }
  if (put) await request("/contents/" + document.encoded, {
    editor: true, method: "PUT", body: { message: "Предложенная правка проекта", branch, sha: document.sha, content: encodeText(text) },
  });
  const details = ["Предложил(а) через закрытый сайт: " + author, "Файл проекта: " + document.path,
    "Фрагмент проекта: " + description, previous && "Исходное предложение: #" + previous];
  try {
    return await request("/pulls", {
      editor: true, method: "POST", body: {
        title: "Правка " + document.path.split("/").at(-1) + " — " + description.replace(/^Правка /, ""),
        head: branch,
        base: env.GITHUB_BRANCH,
        body: details.filter(Boolean).join("\n\n"),
      },
    });
  } catch (error) {
    if (error.upstreamStatus === 422) {
      const saved = await existing();
      if (saved) return saved;
    }
    throw error;
  }
}
