import assert from "node:assert/strict";
import { pbkdf2Sync, randomBytes } from "node:crypto";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { handleRequest } from "../worker/index.mjs";
import { hasMultiplePatchParts } from "../worker/proposal-parts.mjs";
import { idleSeconds, SessionStore } from "../worker/sessions.mjs";

const origin = "https://site.example";
const commit = "a".repeat(40);
const version = "b".repeat(64);
const apiEnv = {
  GITHUB_REPO: "owner/thesis",
  GITHUB_BRANCH: "main",
  GITHUB_ISSUES_TOKEN: "test",
  GITHUB_EDITOR_TOKEN: "test",
  ASSETS: {
    fetch: async (request) => {
      const url = new URL(request.url ?? request);
      if (url.pathname === "/_review/documents.json") {
        return Response.json({
          "/research": { version, file: "research.md", title: "Исследование", href: "/research", commit },
          "/design": { version, file: "design.md", title: "Дизайн", href: "/design", commit },
        });
      }
      return new Response("Приватная глава");
    },
  },
};
const reviewer = async () => ({ name: "rukovoditel", editor: false });
const editor = async () => ({ name: "avtor", editor: true });
const post = (path, data, from = origin) => new Request(origin + path, {
  method: "POST", headers: { origin: from, "content-type": "application/json" }, body: JSON.stringify(data),
});

test("pages, assets, and API require an authenticated session", async () => {
  for (const path of ["/", "/packaging.svg", "/api/features", "/api/reviews", "/api/reviews/compare?number=17", "/_review/documents.json", "/_review/tree.json", "/_vault/attachment.bin"]) {
    const request = new Request(origin + path, { headers: { cookie: "__Host-vkr_session=fake.session" } });
    assert.equal((await handleRequest(request, apiEnv)).status, 403, path);
  }
  const allowed = await handleRequest(new Request(origin + "/"), apiEnv, reviewer);
  assert.equal(allowed.headers.get("cache-control"), "private, no-store");
  assert.equal(await allowed.text(), "Приватная глава");
});

test("project attachments are delivered byte for byte as downloads after sign-in", async () => {
  const bytes = new Uint8Array([0x50, 0x4b, 0, 255, 13, 10]);
  const env = { ...apiEnv, ASSETS: { fetch: async () => new Response(bytes, { headers: { "content-type": "text/html" } }) } };
  const name = "Пример (1).docx";
  const asset = await handleRequest(new Request(origin + "/_vault/example.bin?name=" + encodeURIComponent(name)), env, reviewer);
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get("content-type"), "application/octet-stream");
  assert.match(asset.headers.get("content-security-policy"), /^sandbox/);
  assert.equal(decodeURIComponent(asset.headers.get("content-disposition").split("''")[1]), name);
  assert.deepEqual(new Uint8Array(await asset.arrayBuffer()), bytes);
});

function sessionBinding(context) {
  const db = new DatabaseSync(":memory:");
  context.after(() => db.close());
  const store = new SessionStore({ storage: { transactionSync(callback) {
    db.exec("BEGIN");
    try {
      const result = callback();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }, sql: {
    exec: (query, ...values) => {
      const statement = db.prepare(query);
      if (query.startsWith("SELECT")) return { toArray: () => statement.all(...values) };
      return statement.run(...values);
    },
  } } });
  return { getByName: () => store };
}

test("sessions expire after inactivity and can be individually revoked without changing accounts", async (context) => {
  const password = randomBytes(18).toString("base64url");
  const salt = randomBytes(16);
  let now = 1800000000;
  context.mock.method(Date, "now", () => now * 1000);
  const key = randomBytes(32).toString("base64url");
  const env = {
    ...apiEnv,
    VKR_SESSIONS: sessionBinding(context),
    VKR_SESSIONS_ADMIN: key,
    VKR_ACCOUNTS: JSON.stringify({
      key: randomBytes(32).toString("base64"),
      users: {
        avtor: {
          salt: salt.toString("base64"),
          hash: pbkdf2Sync(password, salt, 100000, 32, "sha256").toString("base64"),
          editor: true,
        },
      },
    }),
  };
  const attempt = (value) => {
    const body = new URLSearchParams({ name: "avtor", password: value, next: "/research" });
    return handleRequest(new Request(origin + "/login", {
      method: "POST",
      body,
      headers: { origin, "content-length": String(Buffer.byteLength(body.toString())), "user-agent": "Test browser" },
    }), env);
  };
  assert.equal((await attempt("wrong")).status, 401);
  const login = await attempt(password);
  assert.equal(login.status, 303);
  assert.equal(login.headers.get("location"), "/research");
  const setCookie = login.headers.get("set-cookie");
  assert.match(setCookie, /Secure; HttpOnly; SameSite=Lax/);
  assert.match(setCookie, new RegExp("Max-Age=" + idleSeconds + "$"));
  const cookie = setCookie.split(";")[0];
  const chapterRequest = new Request(origin + "/research", { headers: { cookie } });
  const chapter = await handleRequest(chapterRequest, env);
  assert.equal(chapter.status, 200);
  const tampered = await handleRequest(new Request(origin + "/research", { headers: { cookie: cookie + ".bad" } }), env);
  assert.equal(tampered.status, 403);
  const config = JSON.parse(env.VKR_ACCOUNTS);
  config.users.renamed = { ...config.users.avtor, id: "legacy:avtor", editor: false, hash: "changed-password" };
  delete config.users.avtor;
  const managed = { ...env, VKR_MANAGED_ACCOUNTS: JSON.stringify(config) };
  const open = await handleRequest(new Request(origin + "/api/features", { headers: { cookie } }), managed);
  assert.equal(open.status, 200);
  assert.equal((await open.json()).editor, false);

  const second = (await attempt(password)).headers.get("set-cookie").split(";")[0];
  assert.notEqual(cookie, second);
  const path = origin + "/api/admin/sessions";
  const admin = { authorization: "Bearer " + key };
  assert.equal((await handleRequest(new Request(path, { headers: { cookie } }), managed)).status, 403);
  now += idleSeconds - 1;
  assert.equal((await handleRequest(chapterRequest, managed)).status, 200);
  const { sessions } = await (await handleRequest(new Request(path, { headers: admin }), managed)).json();
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].name, "renamed");
  assert.equal(sessions[0].agent, "Test browser");
  assert.equal(sessions[0].expires, now + idleSeconds);

  config.retired = { "legacy:avtor": { name: "renamed", editor: false } };
  delete config.users.renamed;
  managed.VKR_MANAGED_ACCOUNTS = JSON.stringify(config);
  assert.equal((await handleRequest(chapterRequest, managed)).status, 200);
  for (let attempt = 0; attempt < 2; attempt++) {
    const revoke = new Request(path + "/" + sessions[0].id, { method: "DELETE", headers: admin });
    assert.equal((await handleRequest(revoke, managed)).status, 204);
  }
  assert.equal((await handleRequest(chapterRequest, managed)).status, 403);
  const otherRequest = new Request(origin + "/research", { headers: { cookie: second } });
  assert.equal((await handleRequest(otherRequest, managed)).status, 200);
  now += idleSeconds;
  assert.equal((await handleRequest(otherRequest, managed)).status, 403);
  assert.deepEqual((await (await handleRequest(new Request(path, { headers: admin }), managed)).json()).sessions, []);
});

test("upgrading an existing signed cookie preserves access and logout cannot recreate it", async (context) => {
  const key = randomBytes(32);
  const { createHmac } = await import("node:crypto");
  const data = Buffer.from(JSON.stringify({
    user: "previous-name", revision: "existing-account", exp: Math.floor(Date.now() / 1000) + 3600,
  })).toString("base64url");
  const signature = createHmac("sha256", key).update(data).digest("base64url");
  const cookie = "__Host-vkr_session=" + data + "." + signature;
  const env = {
    ...apiEnv,
    VKR_SESSIONS: sessionBinding(context),
    VKR_MANAGED_ACCOUNTS: JSON.stringify({
      key: key.toString("base64"),
      users: { "updated-name": { id: "existing-account", revision: "existing-account", editor: true } },
    }),
  };
  const chapter = new Request(origin + "/research", { headers: { cookie } });
  const migrated = await handleRequest(chapter, env);
  assert.equal(migrated.status, 200);
  assert.match(migrated.headers.get("set-cookie"), new RegExp("Max-Age=" + idleSeconds + "$"));
  const logout = await handleRequest(new Request(origin + "/logout", { method: "POST", headers: { origin, cookie } }), env);
  assert.equal(logout.status, 303);
  assert.match(logout.headers.get("set-cookie"), /Max-Age=0$/);
  assert.equal((await handleRequest(chapter, env)).status, 403);
});

test("login links are authorized, replaceable, revocable, expiring and single-use", async (context) => {
  let now = 1800000000;
  context.mock.method(Date, "now", () => now * 1000);
  const config = { key: "test", users: { teacher: { id: "teacher-id", editor: false } } };
  const key = randomBytes(32).toString("base64url");
  const env = { ...apiEnv, VKR_ACCOUNTS: JSON.stringify(config), VKR_SESSIONS_ADMIN: key, VKR_SESSIONS: sessionBinding(context) };
  const admin = origin + "/api/admin/login-links?name=teacher";
  const headers = { authorization: "Bearer " + key };
  const manage = (method) => handleRequest(new Request(admin, { method, headers }), env);
  const issue = async () => {
    const response = await manage("POST");
    assert.equal(response.status, 201);
    return response.json();
  };
  const redeem = (url, from = origin) => {
    const body = new URLSearchParams({ token: new URL(url).hash.slice(1) });
    return handleRequest(new Request(origin + "/login/link", {
      method: "POST", body, headers: { origin: from, "content-length": String(body.toString().length) },
    }), env);
  };
  assert.equal((await handleRequest(new Request(admin, { method: "POST" }), env)).status, 403);
  const { url: replaced } = await issue();
  const { url, expires } = await issue();
  assert.equal(expires, now + 7 * 86400);
  assert.match(url, /\/login\/link#[a-f0-9]{64}$/);
  assert.deepEqual(await (await manage("GET")).json(), { link: { expires } });
  assert.equal((await redeem(replaced)).status, 400);
  assert.equal((await redeem(url, "https://elsewhere.example")).status, 403);
  const landing = await handleRequest(new Request(url), env);
  assert.equal(landing.status, 200);
  assert.equal(landing.headers.has("set-cookie"), false);
  const attempts = await Promise.all([redeem(url), redeem(url)]);
  assert.deepEqual(attempts.map(attempt => attempt.status).sort(), [303, 400]);
  const accepted = attempts.find(attempt => attempt.status === 303);
  const cookie = accepted.headers.get("set-cookie").split(";")[0];
  assert.equal((await handleRequest(new Request(origin + "/", { headers: { cookie } }), env)).status, 200);
  assert.deepEqual(await (await manage("GET")).json(), { link: null });
  const revoked = await issue();
  assert.equal((await manage("DELETE")).status, 204);
  assert.equal((await redeem(revoked.url)).status, 400);
  const expiring = await issue();
  now = expiring.expires;
  assert.equal((await redeem(expiring.url)).status, 400);
  const removed = await issue();
  config.retired = { "teacher-id": { name: "teacher" } };
  delete config.users.teacher;
  env.VKR_ACCOUNTS = JSON.stringify(config);
  assert.equal((await redeem(removed.url)).status, 400);
});

test("comment posts store page, author, immutable revision, quote and context", async (context) => {
  const mocked = context.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.github.com/repos/owner/thesis/issues");
    assert.equal(options.redirect, "manual");
    const body = JSON.parse(options.body);
    assert.match(body.body, /rukovoditel/);
    assert.ok(body.body.includes(origin + "/research"));
    assert.ok(body.body.includes("/blob/" + commit + "/content/research.md"));
    assert.match(body.body, /Цитата[\s\S]*тестовый фрагмент[\s\S]*Соседний текст[\s\S]*окружение[\s\S]*перепроверить/);
    return Response.json({ number: 12 });
  });
  const data = { page: "/research", version, quote: "тестовый фрагмент", context: "окружение", comment: "перепроверить" };
  assert.equal((await handleRequest(post("/api/review", data, "https://elsewhere.example"), apiEnv, reviewer)).status, 403);
  assert.equal((await handleRequest(post("/api/review", { ...data, version: "old" }), apiEnv, reviewer)).status, 409);
  const result = await handleRequest(post("/api/review", data), apiEnv, reviewer);
  assert.equal(result.status, 201);
  const saved = await result.json();
  assert.equal(saved.number, 12);
  assert.equal(saved.kind, "comment");
  assert.equal(saved.quote, data.quote);
  assert.equal(saved.href, "/research");
  assert.equal(mocked.mock.callCount(), 1);
});

test("editor splits distant edits and resumes a partial batch without duplicate pull requests", async (context) => {
  const lines = Array.from({ length: 12 }, (_, index) => "Исходная строка " + (index + 1));
  const source = lines.join("\r\n") + "\r\n";
  const revised = lines.map((line, index) => index % 2 ? line : "Правка " + (index + 1)).join("\r\n") + "\r\n";
  const newer = "c".repeat(40);
  let main = commit;
  let fail = true;
  const refs = new Map();
  const saved = [];
  const staged = new Map();
  context.mock.method(globalThis, "fetch", async (url, options) => {
    const address = new URL(url);
    const end = address.pathname.replace("/repos/owner/thesis", "");
    if (end === "/git/ref/heads/main") return Response.json({ object: { sha: main } });
    if (end.startsWith("/compare/")) {
      assert.equal(end, "/compare/" + commit + "..." + newer);
      return Response.json({ status: "ahead" });
    }
    if (end.startsWith("/git/ref/heads/review/")) return Response.json({ object: { sha: refs.get(end.slice("/git/ref/heads/".length)) } });
    if (end === "/contents/content/research.md" && options.method === "GET") {
      const ref = address.searchParams.get("ref");
      const value = ref === commit ? source : ref === newer ? source.replace(lines[0], "Правка 1") : staged.get(ref);
      assert(value);
      return Response.json({ sha: ref === commit ? "file" : ref, size: value.length, encoding: "base64", content: Buffer.from(value).toString("base64") });
    }
    if (end === "/pulls" && options.method === "GET") {
      const head = address.searchParams.get("head").split(":")[1];
      return Response.json(saved.filter((item) => item.head.ref === head));
    }
    const body = JSON.parse(options.body);
    if (end === "/git/refs") {
      assert.equal(body.sha, commit);
      assert.match(body.ref, /^refs\/heads\/review\/[a-f0-9-]{36}$/);
      const ref = body.ref.slice("refs/heads/".length);
      if (refs.has(ref)) return new Response(null, { status: 422 });
      refs.set(ref, body.sha);
      return Response.json({});
    }
    if (end === "/contents/content/research.md") {
      assert.equal(body.sha, "file");
      assert.equal(refs.get(body.branch), commit);
      refs.set(body.branch, body.branch);
      staged.set(body.branch, Buffer.from(body.content, "base64").toString("utf8"));
      return Response.json({});
    }
    assert.equal(end, "/pulls");
    assert.equal(body.base, "main");
    assert.match(body.body, /Фрагмент проекта: Правка [1-6] из 6/);
    if (saved.length === 2 && fail) {
      fail = false;
      return new Response(null, { status: 503 });
    }
    const pull = { number: saved.length + 17, state: "open", head: { ref: body.head }, base: { ref: body.base } };
    saved.push(pull);
    return Response.json(pull);
  });
  const data = { page: "/research", text: revised, base: commit, submission: "11111111-1111-4111-8111-111111111111" };
  const send = (fields, identify = editor) => handleRequest(post("/api/edit", { ...data, ...fields }), apiEnv, identify);
  assert.equal((await send({}, reviewer)).status, 403);
  assert.equal((await send({ base: "old" })).status, 409);
  assert.equal((await send({})).status, 502);
  assert.equal(saved.length, 2);
  const retry = await send({});
  assert.equal(retry.status, 201);
  const first = await retry.json();
  assert.equal(first.next, 5);
  assert.equal(first.submitted, 6);
  assert.deepEqual(first.proposals.map(({ number }) => number), [17, 18, 19, 20, 21]);
  main = newer;
  const last = await (await send({ cursor: first.next })).json();
  assert.equal(last.next, null);
  assert.equal(last.proposals[0].description, "Правка 6 из 6, строка 11");
  assert.equal(saved.length, 6);
  assert.equal(refs.size, 6);
  for (const [index, item] of saved.entries()) {
    assert.equal(staged.get(item.head.ref), source.replace(lines[index * 2] + "\r\n", "Правка " + (index * 2 + 1) + "\r\n"));
  }
});

test("review lists use published document paths, and only portal proposals can be compared", async (context) => {
  const date = "2026-12-10T10:00:00Z";
  const issue = {
    number: 12, title: "Замечание к фрагменту research.md", created_at: date,
    body: "Автор: rukovoditel\n\nСтраница: " + origin + "/research\n\nВерсия: `" + version +
      "`\n\n**Цитата**\n\n~~~text\nЦитата из главы\n~~~\n\n**Замечание**\n\n~~~~text\nПервый абзац\n~~~\nВторой абзац\n~~~~",
  };
  const pull = {
    number: 17, state: "open", title: "Правка design.md", created_at: date,
    head: { ref: "review/00000000-0000-4000-8000-000000000000", repo: { full_name: "owner/thesis" } },
    base: { ref: "main" }, body: "Предложил(а) через закрытый сайт: avtor",
  };
  const unrelated = { ...pull, number: 18, head: { ...pull.head, ref: "maintenance" } };
  let closed = false;
  let truncated = false;
  const patch = "@@ -2,2 +2,3 @@\n Контекст\n-старое\n+новое\n+ещё одна строка";
  const rawDiff = "diff --git a/content/design.md b/content/design.md\n" + patch;
  context.mock.method(globalThis, "fetch", async (url, options) => {
    const endpoint = new URL(url).pathname.split("/repos/owner/thesis").at(-1);
    if (endpoint === "/issues") return Response.json(closed ? [] : [issue, { ...issue, number: 13, title: "Внутренняя задача" }]);
    if (endpoint === "/pulls") return Response.json(closed ? [unrelated] : [pull, unrelated]);
    if (endpoint === "/pulls/17") {
      if (options.headers.accept === "application/vnd.github.diff") return new Response(rawDiff);
      return Response.json({ ...pull, state: closed ? "closed" : "open" });
    }
    if (endpoint === "/pulls/18") return Response.json(unrelated);
    assert.equal(endpoint, "/pulls/17/files");
    return Response.json([{
      filename: "content/design.md", status: "modified", additions: 2, deletions: 1,
      patch: truncated ? patch.split("\n").slice(0, -1).join("\n") : patch,
    }]);
  });
  const get = (suffix) => handleRequest(new Request(origin + "/api/reviews" + suffix), apiEnv, reviewer);
  const items = await (await get("")).json();
  assert.deepEqual(items.map(({ kind, href }) => [kind, href]), [["proposal", "/design"], ["comment", "/research"]]);
  assert.equal(items[1].text, "Первый абзац\n~~~\nВторой абзац");
  assert.equal(items[1].quote, "Цитата из главы");
  assert.deepEqual(await (await get("?page=%2Fresearch")).json(), [items[1]]);
  assert.equal((await (await get("/compare?number=17")).json()).patch, patch);
  truncated = true;
  assert.equal((await (await get("/compare?number=17")).json()).patch, rawDiff);
  assert.equal((await get("/compare?number=18")).status, 404);
  closed = true;
  assert.deepEqual(await (await get("")).json(), []);
  assert.equal((await get("/compare?number=17")).status, 404);
});

test("legacy proposals can only be split when at least two areas changed", () => {
  const header = "diff --git a/research.md b/research.md\n--- a/research.md\n+++ b/research.md\n";
  assert.equal(hasMultiplePatchParts(header + "@@ -2,2 +2,2 @@\n Контекст\n-старое\n\\ No newline at end of file\n+новое"), false);
  assert.equal(hasMultiplePatchParts(header + "@@ -2,2 +2,2 @@\n-старое\n+новое\n Контекст\n-старое\n+новое"), true);
  assert.equal(hasMultiplePatchParts(header + "@@ -2 +2 @@\n-старое\n+новое\n@@ -8 +8 @@\n-старое\n+новое"), true);
});
