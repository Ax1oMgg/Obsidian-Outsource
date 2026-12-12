import { fromBase64 } from "./encoding.mjs";
import { idleSeconds, newSessionToken, sessionId, sessions } from "./sessions.mjs";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const cookie = "__Host-vkr_session";
const noStore = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };

function configuration(env) {
  try {
    const config = JSON.parse(env.VKR_MANAGED_ACCOUNTS ?? env.VKR_ACCOUNTS);
    return config.key && config.users ? config : null;
  } catch {
    return null;
  }
}

async function hmacKey(key) {
  return crypto.subtle.importKey("raw", fromBase64(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

function accountId(name, record) {
  return record.id ?? record.revision ?? "legacy:" + name;
}

function accounts(config) {
  const active = Object.entries(config.users).map(([name, record]) => ({
    id: accountId(name, record), name, editor: record.editor === true, legacyRevision: record.legacyRevision ?? record.revision,
  }));
  const retired = Object.entries(config.retired ?? {}).map(([id, record]) => ({
    id, name: record.name, editor: record.editor === true, legacyRevision: record.legacyRevision, retired: true,
  }));
  return [...active, ...retired];
}

function sessionCookie(request) {
  return request.headers.get("cookie")?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(cookie + "="))?.slice(cookie.length + 1);
}

function cookieHeader(token, seconds = idleSeconds) {
  return cookie + "=" + token + "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=" + seconds;
}

async function legacyAccount(value, config, records) {
  try {
    const [data, signature, extra] = value.split(".");
    if (!data || !signature || extra !== undefined) return null;
    if (!await crypto.subtle.verify("HMAC", await hmacKey(config.key), fromBase64(signature), encoder.encode(data))) return null;
    const { user, exp, revision } = JSON.parse(decoder.decode(fromBase64(data)));
    if (!Number.isFinite(exp) || exp <= Date.now() / 1000 || typeof user !== "string") return null;
    return records.find(record => revision === undefined ? record.id === "legacy:" + user
      : record.legacyRevision === revision)?.id ?? null;
  } catch {
    return null;
  }
}

function userAgent(request) {
  return request.headers.get("user-agent")?.slice(0, 240) ?? "";
}

export async function signedInUser(request, env, touch = true, config = configuration(env)) {
  const value = sessionCookie(request);
  if (!config || !value || value.length > 600 || !/^(?:[a-f0-9]{64}|[\w-]+\.[\w-]+)$/.test(value)) return null;
  const id = await sessionId(value);
  const store = sessions(env);
  const records = accounts(config);
  let session = await store.find(id, touch);
  if (!session.known && value.includes(".")) {
    let account = await legacyAccount(value, config, records);
    if (!account && env.VKR_MANAGED_ACCOUNTS && env.VKR_ACCOUNTS) {
      try {
        const older = JSON.parse(env.VKR_ACCOUNTS);
        account = await legacyAccount(value, older, records.filter(record => record.id.startsWith("legacy:")));
      } catch {}
    }
    if (account) {
      await store.create(id, account, userAgent(request));
      session = await store.find(id, touch);
    }
  }
  const account = records.find(record => record.id === session.account);
  return account ? { ...account, accountRevision: config.revision, sessionId: id,
    cookie: touch ? cookieHeader(value) : undefined } : null;
}

const adminHeaders = { ...noStore, "x-robots-tag": "noindex, nofollow" };

function isAdmin(request, env) {
  const key = env.VKR_SESSIONS_ADMIN;
  const auth = request.headers.get("authorization");
  if (!key || !auth?.startsWith("Bearer ") || auth.length !== key.length + 7) return false;
  let mismatch = 0;
  for (let i = 0; i < key.length; i++) mismatch |= key.charCodeAt(i) ^ auth.charCodeAt(i + 7);
  return mismatch === 0;
}

export async function manageSessions(request, env, url) {
  const headers = adminHeaders;
  if (!isAdmin(request, env)) return new Response(null, { status: 403, headers });
  const store = sessions(env);
  if (request.method === "GET" && url.pathname === "/api/admin/sessions") {
    const config = configuration(env);
    if (!config) return new Response(null, { status: 503, headers });
    const names = new Map(accounts(config).map(account => [account.id, account]));
    const entries = (await store.list()).map(({ account, ...entry }) => ({
      ...entry, name: names.get(account)?.name ?? account, retired: names.get(account)?.retired === true,
    }));
    return Response.json({ sessions: entries }, { headers });
  }
  const id = /^\/api\/admin\/sessions\/([a-f0-9]{64})$/.exec(url.pathname)?.[1];
  if (request.method === "DELETE" && id) {
    await store.revoke(id);
    return new Response(null, { status: 204, headers });
  }
  return new Response(null, { status: 405, headers });
}

export async function manageLoginLink(request, env, url) {
  const headers = adminHeaders;
  if (!isAdmin(request, env)) return new Response(null, { status: 403, headers });
  const config = configuration(env);
  if (!config) return new Response(null, { status: 503, headers });
  const name = url.searchParams.get("name");
  if (!name || !Object.hasOwn(config.users, name)) return new Response(null, { status: 404, headers });
  const account = accountId(name, config.users[name]);
  const store = sessions(env);
  if (request.method === "GET") return Response.json({ link: await store.link(account) }, { headers });
  if (request.method === "DELETE") {
    await store.revokeLink(account);
    return new Response(null, { status: 204, headers });
  }
  if (request.method === "POST") {
    const token = newSessionToken();
    const { expires } = await store.link(account, await sessionId(token));
    return Response.json({ url: url.origin + "/login/link#" + token, expires }, { status: 201, headers });
  }
  return new Response(null, { status: 405, headers });
}

function loginPage(error = "", status = 200, next = "/", linkForm = false) {
  const safeNext = /^\/(?!\/)[\p{L}\d_./%~-]*$/u.test(next) ? next : "/";
  const nonce = linkForm ? newSessionToken() : "";
  return new Response(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Вход на сайт проекта</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100dvh;display:grid;grid-template-columns:minmax(260px,2fr) 3fr;background:#f9f8f2;color:#232d24;font:1rem/1.5 Inter,system-ui,sans-serif}
  aside{display:flex;flex-direction:column;justify-content:space-between;gap:4rem;background:#192d25;color:#eff4e9;padding:clamp(28px,5vw,80px)}
  .brand{display:flex;align-items:center;gap:13px;font-weight:650}
  svg{width:42px;height:42px;padding:10px;border-radius:10px;background:#f1cb73;color:#192d25}
  .project{font:clamp(2.2rem,4.5vw,4.8rem)/1.08 Literata,Georgia,serif;margin:0}
  main{align-self:center;justify-self:center;width:min(450px,calc(100% - 36px));padding:clamp(20px,4vw,42px);margin-block:32px;border:1px solid #d9ded2;border-radius:16px;background:#fffdf8}
  h1{font:500 clamp(1.8rem,3vw,2.55rem)/1.15 Literata,Georgia,serif;margin:0 0 12px}
  main>p{color:#536356;margin:0 0 23px}
  form{display:grid;gap:7px}
  label{font-weight:600;font-size:.9rem}
  input,button{font:inherit;border:1px solid #d9ded2;border-radius:8px;padding:11px 12px;color:inherit;background:#fffdf8}
  input{margin-bottom:10px;min-width:0}
  button{margin-top:3px;background:#29604b;border-color:#29604b;color:#fff;cursor:pointer;font-weight:650}
  button:hover{background:#1e4e3c}
  :focus-visible{outline:2px solid #29604b;outline-offset:3px}
  p[role=alert]{color:#963d33;background:#fae9e2;border-radius:8px;padding:10px}
  @media(max-width:670px){body{display:block}aside{padding:16px 20px}.project{display:none}main{margin:30px auto}}
</style>
<aside><div class="brand"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 4c0 10-4 16-11 14-4-1-5-5-3-8 2-4 7-5 14-6ZM4 21l9-9"/></svg>Obsidian-Outsource</div>
</aside>
<main><h1>Вход на сайт проекта</h1>
<p>${linkForm ? "Подтвердите вход по одноразовой ссылке." : "Введите логин и пароль, чтобы открыть главы и материалы проекта."}</p>
${error ? '<p role="alert">' + error + '</p>' : ''}
${linkForm ? `<form method="post" action="/login/link"><input id="token" name="token" type="hidden">
<button id="confirm" type="submit" disabled>Войти</button></form>
<p id="invalid" role="alert" hidden>Откройте полную ссылку, которую прислал автор.</p>
<script nonce="${nonce}">
  const token = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
  if (/^[a-f0-9]{64}$/.test(token)) {
    document.getElementById("token").value = token;
    document.getElementById("confirm").disabled = false;
  } else {
    document.getElementById("invalid").hidden = false;
  }
</script>` : `<form method="post" action="/login"><input name="next" type="hidden" value="${safeNext}">
<label for="name">Логин</label><input id="name" name="name" autocomplete="username" autocapitalize="none" required maxlength="32">
<label for="password">Пароль</label><input id="password" name="password" autocomplete="current-password" type="password" required maxlength="128">
<button type="submit">Войти</button></form>`}</main></html>`, {
    status,
    headers: {
      ...noStore,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
        + (linkForm ? "; script-src 'nonce-" + nonce + "'" : ""),
      "referrer-policy": "same-origin",
      "x-robots-tag": "noindex, nofollow",
    },
  });
}

function redirect(location, token, seconds) {
  const headers = { ...noStore, location };
  if (token !== undefined) headers["set-cookie"] = cookieHeader(token, seconds);
  return new Response(null, { status: 303, headers });
}

async function verifyPassword(password, recorded, fallback) {
  const passwordKey = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const { salt, hash } = recorded ?? fallback;
  const derived = new Uint8Array(await crypto.subtle.deriveBits({
    name: "PBKDF2", hash: "SHA-256", salt: fromBase64(salt), iterations: 100000,
  }, passwordKey, 256));
  const expected = fromBase64(hash);
  let difference = 0;
  for (let index = 0; index < derived.length; index++) difference |= derived[index] ^ expected[index];
  return Boolean(recorded) && difference === 0;
}

export async function loginRequest(request, env, url) {
  const config = configuration(env);
  if (!config) return loginPage("Учётные записи пока не настроены.", 503);
  if (url.pathname === "/logout") {
    if (request.method !== "POST" || request.headers.get("origin") !== url.origin) return new Response(null, { status: 405, headers: noStore });
    const user = await signedInUser(request, env, false, config);
    if (user) await sessions(env).revoke(user.sessionId);
    return redirect("/login", "", 0);
  }
  const byLink = url.pathname === "/login/link";
  if (request.method === "GET") return loginPage("", 200, url.searchParams.get("next") || "/", byLink);
  if (request.method !== "POST" || request.headers.get("origin") !== url.origin) return new Response(null, { status: 403, headers: noStore });
  const length = Number(request.headers.get("content-length"));
  if (!length || length > 2600 || !request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) {
    return loginPage("Заполните поля входа.", 400);
  }
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  if (env.LOGIN_LIMIT && !(await env.LOGIN_LIMIT.limit({ key: ip })).success) return loginPage("Слишком много попыток. Повторите через минуту.", 429);
  const data = new URLSearchParams(await request.text());
  if (byLink) {
    const token = data.get("token") ?? "";
    const session = newSessionToken();
    const active = Object.entries(config.users).map(([name, record]) => accountId(name, record));
    if (/^[a-f0-9]{64}$/.test(token) && await sessions(env).redeemLink(await sessionId(token), await sessionId(session), userAgent(request), active)) {
      return redirect("/", session, idleSeconds);
    }
    return loginPage("Ссылка недействительна. Войдите с паролем или попросите автора прислать новую ссылку.", 400);
  }
  const name = data.get("name")?.trim().toLowerCase();
  const password = data.get("password");
  const next = data.get("next") || "/";
  const recorded = name && Object.hasOwn(config.users, name) ? config.users[name] : null;
  if (!password || password.length > 128 ||
      !await verifyPassword(password, recorded, Object.values(config.users)[0])) {
    return loginPage("Неверный логин или пароль.", 401, next);
  }
  const token = newSessionToken();
  await sessions(env).create(await sessionId(token), accountId(name, recorded), userAgent(request));
  return redirect(/^\/(?!\/)[\p{L}\d_./%~-]*$/u.test(next) ? next : "/", token, idleSeconds);
}

export function requireLogin(request, url) {
  if (url.pathname.startsWith("/api/") || !request.headers.get("accept")?.includes("text/html")) return null;
  return redirect("/login?next=" + encodeURIComponent(url.pathname));
}
