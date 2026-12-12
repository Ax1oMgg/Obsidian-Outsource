export const idleSeconds = 30 * 24 * 60 * 60;
const linkSeconds = 7 * 24 * 60 * 60;

export async function sessionId(token) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function newSessionToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function sessions(env) {
  return env.VKR_SESSIONS.getByName("portal");
}

export class SessionStore {
  constructor(ctx) {
    this.storage = ctx.storage;
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, account TEXT NOT NULL, agent TEXT NOT NULL,
      created INTEGER NOT NULL, lastSeen INTEGER NOT NULL,
      expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0
    )`);
    this.sql.exec("CREATE INDEX IF NOT EXISTS sessions_expires ON sessions (expires)");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS login_links (
      account TEXT PRIMARY KEY, id TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL
    )`);
  }

  create(id, account, agent) {
    const now = Math.floor(Date.now() / 1000);
    this.sql.exec("DELETE FROM sessions WHERE expires <= ?", now);
    this.sql.exec(`INSERT INTO sessions (id, account, agent, created, lastSeen, expires)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`, id, account, agent, now, now, now + idleSeconds);
  }

  find(id, touch) {
    const now = Math.floor(Date.now() / 1000);
    const session = this.sql.exec("SELECT account, revoked, expires FROM sessions WHERE id = ?", id).toArray()[0];
    if (!session) return { account: null, known: false };
    if (session.revoked || session.expires <= now) return { account: null, known: true };
    if (touch) this.sql.exec("UPDATE sessions SET lastSeen = ?, expires = ? WHERE id = ?", now, now + idleSeconds, id);
    return { account: session.account, known: true };
  }

  list() {
    const now = Math.floor(Date.now() / 1000);
    this.sql.exec("DELETE FROM sessions WHERE expires <= ?", now);
    return this.sql.exec(`SELECT id, account, agent, created, lastSeen, expires FROM sessions
      WHERE revoked = 0 ORDER BY lastSeen DESC, id`).toArray();
  }

  revoke(id) {
    this.sql.exec("UPDATE sessions SET revoked = 1 WHERE id = ?", id);
  }

  link(account, id) {
    const now = Math.floor(Date.now() / 1000);
    this.sql.exec("DELETE FROM login_links WHERE expires <= ?", now);
    if (!id) return this.sql.exec("SELECT expires FROM login_links WHERE account = ?", account).toArray()[0] ?? null;
    const expires = now + linkSeconds;
    this.sql.exec(`INSERT INTO login_links (account, id, expires) VALUES (?, ?, ?)
      ON CONFLICT(account) DO UPDATE SET id = excluded.id, expires = excluded.expires`, account, id, expires);
    return { expires };
  }

  revokeLink(account) {
    this.sql.exec("DELETE FROM login_links WHERE account = ?", account);
  }

  redeemLink(id, session, agent, activeAccounts) {
    const now = Math.floor(Date.now() / 1000);
    return this.storage.transactionSync(() => {
      const link = this.sql.exec("SELECT account FROM login_links WHERE id = ? AND expires > ?", id, now).toArray()[0];
      if (!link || !activeAccounts.includes(link.account)) return false;
      this.create(session, link.account, agent);
      this.revokeLink(link.account);
      return true;
    });
  }
}
