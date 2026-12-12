import { github, HttpError } from "./github.mjs";

async function pages(env, endpoint, options) {
  const records = [];
  for (let page = 1; ; page++) {
    const batch = await github(env, endpoint + "&per_page=100&page=" + page, options);
    records.push(...batch);
    if (batch.length < 100) return records;
  }
}

function commentItem(issue, published) {
  const match = /^Замечание к (?:странице|фрагменту) (.+)$/.exec(issue.title);
  const header = /^Автор: ([^\n]+)\n+Страница: (https?:\/\/[^\s]+)\n+Версия: `[a-f0-9]{64}`(?:\n|$)/.exec(issue.body ?? "");
  if (issue.pull_request || !match || !header) return;
  const document = published.get(match[1]);
  if (!document) return;
  const sections = new Map();
  for (const match of issue.body.slice(header[0].length).matchAll(
    /^\*\*(Цитата|Соседний текст|Замечание)\*\*\r?\n\r?\n(~{3,})text\r?\n([\s\S]*?)\r?\n\2[ \t]*$/gm,
  )) sections.set(match[1], match[3]);
  const comment = sections.get("Замечание");
  if (!comment) return;
  return reviewItem("comment", issue, document, header[1], {
    text: comment,
    quote: sections.get("Цитата"),
    context: sections.get("Соседний текст"),
  });
}

export function reviewItem(kind, { number, created_at }, { href, title }, author, details = {}) {
  return { kind, number, date: created_at ?? new Date().toISOString(), href, title, author, ...details };
}

function proposalAuthor(env, pull) {
  if (!/^review\/[0-9a-f-]+$/i.test(pull.head?.ref ?? "") ||
    pull.head.repo?.full_name?.toLowerCase() !== env.GITHUB_REPO.toLowerCase() ||
    pull.base?.ref !== env.GITHUB_BRANCH || !pull.title.startsWith("Правка ")) return;
  return /^Предложил\(а\) через закрытый сайт: ([^\r\n]+)\r?$/m.exec(pull.body ?? "")?.[1];
}

async function proposalItem(env, pull, published, withPatch = false) {
  const author = proposalAuthor(env, pull);
  if (!author) return;
  const stored = /^Файл проекта: (content\/[^\r\n]+)\r?$/m.exec(pull.body ?? "")?.[1];
  const description = /^Фрагмент проекта: ([^\r\n]+)\r?$/m.exec(pull.body ?? "")?.[1];
  const document = stored && published.get(stored.slice("content/".length));
  if (document && !withPatch) return reviewItem("proposal", pull, document, author, { description });
  const files = await github(env, "/pulls/" + pull.number + "/files?per_page=2", { editor: true });
  if (files.length !== 1) return;
  const [file] = files;
  if (file.status !== "modified" || !file.filename.startsWith("content/")) return;
  const entry = published.get(file.filename.slice("content/".length));
  if (!entry || (stored && document !== entry)) return;
  if (!withPatch) return reviewItem("proposal", pull, entry, author, { description });
  const { patch, additions, deletions } = file;
  const complete = patch && (!Number.isInteger(additions) || (patch.match(/^\+/gm)?.length ?? 0) === additions) &&
    (!Number.isInteger(deletions) || (patch.match(/^-/gm)?.length ?? 0) === deletions);
  const comparison = complete ? patch : await github(env, "/pulls/" + pull.number, { editor: true, diff: true });
  return reviewItem("proposal", pull, entry, author, { description, patch: comparison });
}

export async function listReviews(env, documents, chapter) {
  const published = new Map(Object.values(documents).map((entry) => [entry.file, entry]));
  const [issues, pulls] = await Promise.all([
    env.GITHUB_ISSUES_TOKEN || env.GITHUB_PROJECT_TOKEN ? pages(env, "/issues?state=open") : [],
    env.GITHUB_EDITOR_TOKEN || env.GITHUB_PROJECT_TOKEN ? pages(env, "/pulls?state=open", { editor: true }) : [],
  ]);
  const records = issues.map((issue) => commentItem(issue, published)).filter(Boolean);
  for (let start = 0; start < pulls.length; start += 8) {
    const proposals = await Promise.all(pulls.slice(start, start + 8).map((pull) => proposalItem(env, pull, published)));
    records.push(...proposals.filter(Boolean));
  }
  return records.filter((item) => !chapter || item.href === chapter.href)
    .sort((a, b) => b.date.localeCompare(a.date) || b.number - a.number);
}

export async function compareProposal(env, documents, number) {
  if (!/^[1-9]\d{0,9}$/.test(number ?? "")) throw new HttpError(404, "Предложение не найдено.");
  const published = new Map(Object.values(documents).map((entry) => [entry.file, entry]));
  const pull = await github(env, "/pulls/" + number, { editor: true, allowMissing: true });
  const item = pull?.state === "open" && await proposalItem(env, pull, published, true);
  if (!item) throw new HttpError(404, "Открытое предложение не найдено.");
  return item;
}
