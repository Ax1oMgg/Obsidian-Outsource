import { readFileSync } from "node:fs";

const { githubRepository, workerName } = JSON.parse(readFileSync(new URL("./portal.json", import.meta.url), "utf8"));
if (!/^[\w.-]+\/[\w.-]+$/.test(githubRepository)) throw new Error("Укажите githubRepository в portal.json.");
if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(workerName)) throw new Error("Проверьте workerName в portal.json.");

const text = (value: string) => ({ type: "text", value });

export default {
  worker: {
    name: workerName,
    compatibilityDate: "2026-12-09",
    entrypoint: "./worker/portal.mjs",
    assets: {
      runWorkerFirst: true,
      htmlHandling: "drop-trailing-slash",
    },
    workersDev: process.env.VKR_ENABLE_WORKERS_DEV === "1",
    previewUrls: false,
    env: {
      GITHUB_REPO: text(githubRepository),
      GITHUB_BRANCH: text("main"),
      ASSETS: { type: "assets" },
      VKR_SESSIONS: { type: "durable-object", worker: workerName, exportName: "PortalSessions" },
      LOGIN_LIMIT: { type: "rate-limit", namespace: "1001", simple: { limit: 8, period: 60 } },
    },
    exports: {
      PortalSessions: { type: "durable-object", storage: "sqlite" },
    },
  },
};
