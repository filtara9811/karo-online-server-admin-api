import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Express, Request, Response } from "express";
import express from "express";
import { env } from "../config/env.js";
import { fetchPublicLanding } from "./shops.js";

const here = path.dirname(fileURLToPath(import.meta.url));

function firstExisting(...candidates: string[]) {
  return candidates.find((p) => fs.existsSync(path.join(p, "index.html"))) ?? null;
}

function webDist() {
  return firstExisting(
    path.resolve(here, "../../public"),
    path.resolve(process.cwd(), "public"),
    path.resolve(here, "../../../../apps/web/dist"),
    path.resolve(process.cwd(), "../web/dist"),
    path.resolve(process.cwd(), "apps/web/dist"),
    path.resolve(process.cwd(), "../../apps/web/dist"),
  );
}

function adminDist() {
  return firstExisting(
    path.resolve(here, "../../public/admin"),
    path.resolve(process.cwd(), "public/admin"),
    path.resolve(here, "../../../../apps/admin/dist"),
    path.resolve(process.cwd(), "../admin/dist"),
    path.resolve(process.cwd(), "apps/admin/dist"),
    path.resolve(process.cwd(), "../../apps/admin/dist"),
  );
}

function injectMeta(html: string, meta: { title: string; description: string; url: string; image: string }) {
  const tags = [
    `<title>${escapeHtml(meta.title)}</title>`,
    `<meta name="description" content="${escapeHtml(meta.description)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${escapeHtml(meta.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(meta.description)}" />`,
    `<meta property="og:url" content="${escapeHtml(meta.url)}" />`,
    `<meta property="og:image" content="${escapeHtml(meta.image)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<link rel="canonical" href="${escapeHtml(meta.url)}" />`,
  ].join("\n    ");
  if (html.includes("</head>")) return html.replace("</head>", `    ${tags}\n  </head>`);
  return html;
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
}

const LANDING = /^\/(s|q|c|r)\/([^/?#]+)/i;

async function sendWebIndex(req: Request, res: Response, indexPath: string) {
  let html = fs.readFileSync(indexPath, "utf8");
  const match = req.path.match(LANDING);
  if (match) {
    const kind = match[1].toLowerCase();
    const code = decodeURIComponent(match[2]);
    const payload = await fetchPublicLanding(code, null, kind);
    const name =
      payload && typeof payload === "object" && "name" in payload && payload.name
        ? String(payload.name)
        : code;
    const origin = env.publicSiteUrl.replace(/\/$/, "") || `${req.protocol}://${req.get("host")}`;
    html = injectMeta(html, {
      title: `${name} — Karo Online`,
      description: `Open ${name} on Karo Online. Videos, products and chat.`,
      url: `${origin}${req.originalUrl.split("?")[0]}`,
      image: `${origin}/api/public/share-image/${kind === "c" ? "card" : "qr"}/${encodeURIComponent(code)}`,
    });
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.removeHeader("X-Frame-Options");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  res.send(html);
}

const ADMIN_STATIC_EXT =
  /\.(?:js|mjs|cjs|css|map|svg|ico|png|jpe?g|gif|webp|avif|woff2?|ttf|eot|json|webmanifest|txt|xml)$/i;

function createLazyAdminStatic() {
  let cachedDir: string | null = null;
  let cachedStatic: express.RequestHandler | null = null;

  const resolve = () => {
    const dir = adminDist();
    if (dir !== cachedDir) {
      cachedDir = dir;
      cachedStatic = dir
        ? express.static(dir, { index: false, maxAge: 0, etag: false, lastModified: false })
        : null;
      if (dir) {
        console.log(`[karo-api] admin UI  ${dir}  → /admin`);
      }
    }
    return { dir: cachedDir, handler: cachedStatic };
  };

  resolve();
  return resolve;
}

export function mountStaticSites(app: Express) {
  const resolveAdmin = createLazyAdminStatic();
  const web = webDist();

  app.use("/admin", (req, res, next) => {
    const { handler } = resolveAdmin();
    if (!handler) return next();
    handler(req, res, next);
  });
  app.get(/^\/admin(?:\/.*)?$/, (req, res, next) => {
    const { dir } = resolveAdmin();
    if (!dir) return next();
    if (req.path.startsWith("/admin/assets/") || ADMIN_STATIC_EXT.test(req.path)) {
      return next();
    }
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(path.join(dir, "index.html"));
  });

  if (web) {
    app.use(express.static(web, { index: false, maxAge: "1h" }));
    app.get(/.*/, async (req, res, next) => {
      if (req.method !== "GET" && req.method !== "HEAD") return next();
      if (req.path.startsWith("/v1") || req.path.startsWith("/api") || req.path.startsWith("/health") || req.path.startsWith("/admin")) {
        return next();
      }
      if (path.extname(req.path)) return next();
      try {
        await sendWebIndex(req, res, path.join(web, "index.html"));
      } catch (err) {
        next(err);
      }
    });
    console.log(`[karo-api] public web ${web}  → /`);
  }
}
