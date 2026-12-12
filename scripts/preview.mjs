import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { inside, root } from "./content.mjs";
import { handleRequest } from "../worker/index.mjs";

const port = Number(process.env.VKR_PREVIEW_PORT ?? 8787);
const origin = "http://127.0.0.1:" + port;
const directory = path.join(root, "public");
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".woff2": "font/woff2",
};
const env = {
  ASSETS: {
    async fetch(request) {
      const url = typeof request === "string" ? new URL(request) : new URL(request.url ?? request.href);
      const name = decodeURIComponent(url.pathname).replace(/^\/+/, "").replace(/\/$/, "") || "index.html";
      let target = inside(directory, !path.extname(name) || name.endsWith(".canvas") ? name + ".html" : name);
      let info = await stat(target).catch(() => null);
      if (!info?.isFile()) {
        for (const candidate of [name + ".html", path.join(name, "index.html")]) {
          target = inside(directory, candidate);
          info = await stat(target).catch(() => null);
          if (info?.isFile()) break;
        }
      }
      if (!info?.isFile()) return new Response("Страница не найдена", { status: 404 });
      return new Response(Readable.toWeb(createReadStream(target)), { headers: {
        "content-type": mime[path.extname(target)] ?? "application/octet-stream",
      } });
    },
  },
};
const localIdentity = async () => ({ name: "local", editor: false });
http.createServer(async (incoming, outgoing) => {
  try {
    const request = new Request(origin + incoming.url, {
      method: incoming.method,
      headers: incoming.headers,
      ...(!["GET", "HEAD"].includes(incoming.method) && { body: Readable.toWeb(incoming), duplex: "half" }),
    });
    const response = await handleRequest(request, env, localIdentity);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body && incoming.method !== "HEAD") Readable.fromWeb(response.body).pipe(outgoing);
    else outgoing.end();
  } catch {
    outgoing.writeHead(400).end();
  }
}).listen(port, "127.0.0.1", () => console.log(origin));
