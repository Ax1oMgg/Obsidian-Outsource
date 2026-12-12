import { DurableObject } from "cloudflare:workers";
import worker from "./index.mjs";
import { SessionStore } from "./sessions.mjs";

export class PortalSessions extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.store = new SessionStore(ctx);
  }

  create(id, account, agent) { this.store.create(id, account, agent); }
  find(id, touch) { return this.store.find(id, touch); }
  list() { return this.store.list(); }
  revoke(id) { this.store.revoke(id); }
  link(account, id) { return this.store.link(account, id); }
  revokeLink(account) { this.store.revokeLink(account); }
  redeemLink(id, session, agent, activeAccounts) { return this.store.redeemLink(id, session, agent, activeAccounts); }
}

export default worker;
