import { execFile } from "node:child_process";
import { open, readFile, unlink } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { root } from "./content.mjs";
import { getDocument, proposeEdit } from "../worker/github.mjs";
import { partDescription, partText, proposalBranch, proposalParts } from "../worker/proposal-parts.mjs";
import { commentForPanel, comparisonForPanel, proposalForPanel } from "./owner-reviews.mjs";

const execute = promisify(execFile);
const { githubRepository: repository } = JSON.parse(await readFile(path.join(root, "portal.json"), "utf8"));
if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error("Укажите githubRepository в portal.json.");
const branch = "main";
const issuePrefix = /^Замечание к (?:фрагменту|странице) /;
const reviewBranch = /^review\/[a-f0-9-]{36}$/i;
const [action, arg, expected] = process.argv.slice(2);
const snapshot = ["content", "publication.json", "publication-state.json"];

function progress(message) {
  if (process.env.VKR_OWNER_PROGRESS) console.error(JSON.stringify({ progress: message }));
}

async function command(executable, args, env = {}, input) {
  try {
    const running = execute(executable, args, {
      cwd: root, windowsHide: true, timeout: 90000, maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0", ...env },
    });
    if (input !== undefined) running.child.stdin.end(input, "utf8");
    const { stdout } = await running;
    return stdout;
  } catch (error) {
    const details = error.stderr?.trim() || "";
    const message = executable === process.execPath
      ? /^Error: (.+)$/m.exec(details)?.[1]
      : executable === "git"
        ? /^(?:fatal|error): (.+)$/m.exec(details)?.[0] ?? details.split(/\r?\n/).at(-1)
        : details.split(/\r?\n/).at(-1);
    const wrapped = new Error(message || "Ошибка запуска " + executable + " (" + error.code + ").");
    if (details && details !== message) wrapped.details = details;
    throw wrapped;
  }
}
const git = (...args) => command("git", args).then((value) => value.trim());
const gh = (...args) => command("gh", [...args, "--repo", repository]).then((value) => value.trim());
const sync = (direction, { apply, plan, file } = {}) => command(process.execPath, [
  "scripts/sync.mjs", direction, "--json", ...(apply ? ["--apply"] : []), ...(file ? ["--file=" + file] : []),
],
  { VKR_SYNC_EXPECTED_PLAN: plan || "" }).then(JSON.parse);

async function prepare() {
  const [origin, currentBranch, staged, changes] = await Promise.all([
    git("remote", "get-url", "origin"), git("branch", "--show-current"),
    git("diff", "--cached", "--name-only"), git("status", "--porcelain", "--", ...snapshot),
  ]);
  const remote = /^(?:https:\/\/github\.com\/|git@github\.com:)([^/]+\/[^/]+?)(?:\.git)?$/i.exec(origin)?.[1];
  if (remote?.toLowerCase() !== repository.toLowerCase()) {
    throw new Error("origin должен указывать на приватный репозиторий проекта.");
  }
  const visibility = await command("gh", ["repo", "view", repository, "--json", "visibility", "--jq", ".visibility"]);
  if (visibility.trim() !== "PRIVATE") {
    throw new Error("Для синхронизации рабочих файлов нужен приватный репозиторий.");
  }
  if (currentBranch !== branch) throw new Error("Откройте ветку main в кодовой папке.");
  if (staged) throw new Error("В Git уже подготовлен другой коммит. Завершите его перед синхронизацией.");
  if (changes) throw new Error("В кодовой папке изменён снимок проекта. Проверьте content и файлы синхронизации перед продолжением.");
  return advance();
}

async function advance() {
  await git("fetch", "origin", branch);
  const [remote, head] = (await git("rev-parse", "origin/" + branch, "HEAD")).split(/\r?\n/);
  if (remote === head) return { head };
  const existing = await git("rev-list", "--count", "origin/" + branch + "..HEAD");
  if (existing === "0") {
    await git("merge", "--ff-only", "--quiet", "origin/" + branch);
    return { head: remote };
  }
  if (existing === "1" && await git("rev-parse", "HEAD^") === remote) {
    const message = await git("log", "-1", "--format=%s");
    if (["Outsource: publish from Obsidian", "Outsource: record accepted edits"].includes(message)) return { head, pending: true };
  }
  throw new Error("Локальная и удалённая ветки отличаются. Проверьте Git в кодовой папке.");
}

async function finish(scope, message) {
  await git("add", "-f", "--", ...scope);
  if (await git("diff", "--cached", "--name-only", "--", ...scope)) await git("commit", "--only", "-m", message, "--", ...scope);
  const head = await git("rev-parse", "HEAD");
  await git("push", "origin", branch);
  return head;
}

function number() {
  if (!/^[1-9]\d{0,9}$/.test(arg ?? "")) throw new Error("Некорректный номер записи.");
  return arg;
}

async function pull() {
  const value = JSON.parse(await gh("pr", "view", number(), "--json", "number,title,state,headRefName,baseRefName,headRefOid,isCrossRepository,files,body,url"));
  if (!reviewBranch.test(value.headRefName) || value.baseRefName !== branch || value.isCrossRepository) {
    throw new Error("Эта правка создана вне сайта проекта.");
  }
  return value;
}

async function publishedFile(proposal) {
  const publication = JSON.parse(await readFile(path.join(root, "publication.json"), "utf8"));
  const file = proposal.files[0]?.path;
  if (proposal.files.length !== 1 || !Object.values(publication.files).some((name) =>
    path.extname(name).toLowerCase() === ".md" && "content/" + name === file)) {
    throw new Error("Ожидается правка одного опубликованного Markdown-файла.");
  }
  return file;
}

async function ghApi(endpoint, { method = "GET", body, allowMissing } = {}) {
  const args = ["api", "/repos/" + repository + endpoint, "--method", method];
  if (body !== undefined) args.push("--input", "-");
  try {
    return JSON.parse(await command("gh", args, {}, body === undefined ? undefined : JSON.stringify(body)));
  } catch (error) {
    error.upstreamStatus = Number(/\(HTTP (\d{3})\)/.exec(error.message)?.[1]);
    if (allowMissing && error.upstreamStatus === 404) return null;
    throw error;
  }
}

async function splitExisting() {
  const proposal = await pull();
  if (proposal.state !== "OPEN" || proposal.headRefOid !== expected) throw new Error("Правка изменилась. Откройте сравнение заново.");
  if (/^Фрагмент проекта: /m.test(proposal.body)) throw new Error("Это уже отдельная правка.");
  const author = /^Предложил\(а\) через закрытый сайт: ([^\r\n]+)\r?$/m.exec(proposal.body)?.[1];
  if (!author) throw new Error("Эта правка создана вне сайта проекта.");
  const file = (await publishedFile(proposal)).slice("content/".length);
  const { parents } = await ghApi("/git/commits/" + proposal.headRefOid);
  if (parents.length !== 1) throw new Error("У предложения нет однозначной исходной версии.");
  const env = { GITHUB_REPO: repository, GITHUB_BRANCH: branch };
  const [document, edited] = await Promise.all([
    getDocument(env, file, parents[0].sha, ghApi), getDocument(env, file, proposal.headRefOid, ghApi),
  ]);
  const parts = proposalParts(document.text, edited.text);
  if (!parts) throw new Error("В предложении слишком много изменённых строк для автоматического разбиения.");
  if (parts.length < 2) throw new Error("В предложении один изменённый участок.");
  const seed = ["split", repository, proposal.number, proposal.headRefOid];
  const created = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    const result = await proposeEdit(env, document, {
      text: partText(document.text, part), author, branch: await proposalBranch(seed, index),
      description: partDescription(part, index, parts.length), previous: proposal.number,
    }, ghApi);
    created.push(result.number);
  }
  const current = await pull();
  if (current.state !== "OPEN" || current.headRefOid !== expected) {
    throw new Error("Исходное предложение изменилось во время разбиения. Созданные части есть в списке рецензий.");
  }
  await gh("pr", "close", number());
  return { created };
}

async function getInbox() {
  const archive = arg === "archive";
  const [issues, pulls, publication] = await Promise.all([
    gh("issue", "list", "--state", archive ? "closed" : "open", "--limit", "100", "--json", "number,title,state,body,url,createdAt,updatedAt"),
    gh("pr", "list", "--state", archive ? "all" : "open", "--base", branch, "--limit", "100", "--json", "number,title,state,headRefName,headRefOid,body,url,createdAt,updatedAt"),
    readFile(path.join(root, "publication.json"), "utf8").then(JSON.parse),
  ]);
  const items = [
    ...JSON.parse(issues).filter((item) => issuePrefix.test(item.title)).map(commentForPanel),
    ...JSON.parse(pulls).filter((item) => reviewBranch.test(item.headRefName) && (!archive || item.state !== "OPEN")).map(proposalForPanel),
  ];
  items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.number - a.number);
  return { items, publication };
}

async function getPublication() {
  const [publication, headSha] = await Promise.all([
    readFile(path.join(root, "publication.json"), "utf8").then(JSON.parse),
    command("gh", ["api", "--method", "GET", "repos/" + repository + "/branches/" + branch, "--jq", ".commit.sha"]).then((value) => value.trim()),
  ]);
  const runs = JSON.parse(await gh("run", "list", "--branch", branch, "--commit", headSha, "--workflow", "site.yml",
    "--limit", "20", "--json", "databaseId,event,headSha,status,conclusion,url"));
  const run = runs.find((item) => item.headSha === headSha && ["push", "workflow_dispatch"].includes(item.event));
  if (!run) return { publication };
  const { jobs } = JSON.parse(await gh("run", "view", String(run.databaseId), "--json", "jobs"));
  const deploy = jobs.find((job) => job.name === "deploy");
  return { publication, deployment: { ...run, deploy: deploy?.conclusion } };
}

async function withLock(work) {
  const lock = path.join(root, ".git", "vkr-obsidian.lock");
  const handle = await open(lock, "wx").catch((error) => {
    if (error.code === "EEXIST") throw new Error("Операция уже запущена. Проверьте, что другая панель проекта закончила работу.");
    throw error;
  });
  try {
    return await work();
  } finally {
    await handle.close();
    await unlink(lock);
  }
}

async function importEdits(file) {
  const plan = await sync("import", { apply: true, file });
  if (plan.stateChanged || plan.files.length) {
    progress("Сохраняем сведения о синхронизации…");
    await finish(["publication-state.json"], "Outsource: record accepted edits");
  }
  return plan.files;
}

async function main() {
  if (action === "inbox") return getInbox();
  if (action === "publication") return getPublication();
  if (action === "diff") {
    const [proposal, diff] = await Promise.all([
      pull(), command("gh", ["pr", "diff", number(), "--color", "never", "--repo", repository]),
    ]);
    const groups = comparisonForPanel(diff);
    const item = proposalForPanel(proposal);
    item.file = proposal.files.length === 1 && proposal.files[0].path.startsWith("content/")
      ? proposal.files[0].path.slice("content/".length) : undefined;
    const canSplit = item.state === "OPEN" && item.file && !item.part &&
      groups.filter((group) => group.type === "change").length > 1;
    return { item, groups, canSplit: Boolean(canSplit) };
  }
  if (action === "close-issue" || action === "reopen-issue") {
    const item = JSON.parse(await gh("issue", "view", number(), "--json", "title"));
    if (!issuePrefix.test(item.title)) throw new Error("Это замечание создано вне сайта проекта.");
    await gh("issue", action === "close-issue" ? "close" : "reopen", number());
    return {};
  }
  if (action === "reject") {
    await pull();
    await gh("pr", "close", number());
    return {};
  }
  if (action === "split") return withLock(splitExisting);
  if (!["preview", "publish", "import", "accept", "retry-push"].includes(action)) throw new Error("Неизвестная команда.");
  return withLock(async () => {
    progress("Проверяем состояние репозитория…");
    const { head, pending } = await prepare();
    if (action === "retry-push") {
      if (!pending || head !== arg) throw new Error("Откройте актуальный предпросмотр.");
      await git("push", "origin", branch);
      return { head };
    }
    if (pending) {
      if (action === "preview") return { head, pending, files: [] };
      throw new Error("Сначала повторите отправку локального коммита из раздела «Публикация».");
    }
    if (action === "preview") return { head, ...await sync("publish") };
    if (action === "import") return { files: await importEdits() };
    if (action === "publish") {
      if (head !== arg || !/^[a-f0-9]{64}$/.test(expected ?? "")) throw new Error("Ветка обновилась. Откройте предпросмотр заново.");
      await sync("publish", { apply: true, plan: expected });
      return { head: await finish(["content", "publication.json", "publication-state.json"], "Outsource: publish from Obsidian") };
    }
    const proposal = await pull();
    if (proposal.state !== "OPEN" || proposal.headRefOid !== expected) throw new Error("Правка изменилась. Откройте сравнение заново.");
    const file = await publishedFile(proposal);
    const name = file.slice("content/".length);
    progress("Сверяем заметку с опубликованной версией…");
    const preflight = await sync("publish", { file: name });
    if (preflight.files.length) {
      throw new Error("В Obsidian есть свои изменения в этой заметке. Согласуйте обе версии перед принятием правки.");
    }
    progress("Принимаем правку в GitHub…");
    await gh("pr", "merge", number(), "--squash", "--match-head-commit", expected);
    try {
      progress("Загружаем принятую версию в Obsidian…");
      await advance();
      return { merged: true, files: await importEdits(name) };
    } catch (error) {
      return { merged: true, warning: error.message, details: error.details };
    }
  });
}

try {
  console.log(JSON.stringify(await main()));
} catch (error) {
  console.error(JSON.stringify({ error: error.message, details: error.details }));
  process.exitCode = 1;
}
