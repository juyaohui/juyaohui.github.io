#!/usr/bin/env node
/**
 * Encrypt private documents for the /private/ page.
 *
 * Plaintext lives in private-src/ (gitignored). Only ciphertext is written to
 * apps/web/src/public/private/. The password is read from
 * .secrets/private-docs.password and never printed.
 *
 * Envelope: PBKDF2-SHA256 (600k) -> AES-256-GCM, random salt/IV per document.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { webcrypto } from "node:crypto";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SRC = path.join(ROOT, "private-src");
const OUT = path.join(ROOT, "apps", "web", "src", "public", "private");
const PASSWORD_FILE = path.join(ROOT, ".secrets", "private-docs.password");
const ITERATIONS = 600_000;

const { subtle } = webcrypto;
const enc = new TextEncoder();
const b64 = (view) => Buffer.from(view).toString("base64");

const MIME = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

function isExternal(url) {
  return /^(https?:)?\/\//i.test(url) || /^(data:|#|mailto:)/i.test(url);
}

/** Inline local images as data URIs before encryption, so images are encrypted too. */
function inlineImages(content, baseDir, type) {
  const resolveImage = (url) => {
    if (isExternal(url) || url.startsWith("/")) return null;
    const clean = decodeURIComponent(url.split("?")[0].split("#")[0]);
    const absolute = path.resolve(baseDir, clean);
    const srcRoot = path.resolve(SRC);
    if (!absolute.startsWith(srcRoot + path.sep)) return null;
    if (!fs.existsSync(absolute)) {
      console.warn(`[encrypt] image not found, left as-is: ${url}`);
      return null;
    }
    const ext = path.extname(absolute).toLowerCase();
    const mime = MIME[ext] ?? "application/octet-stream";
    const data = fs.readFileSync(absolute).toString("base64");
    return `data:${mime};base64,${data}`;
  };

  if (type === "markdown") {
    return content.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (match, alt, url) => {
      const data = resolveImage(url);
      return data ? `![${alt}](${data})` : match;
    });
  }

  return content.replace(/(<img\b[^>]*?\bsrc=")([^"]+)(")/gi, (match, prefix, url, suffix) => {
    const data = resolveImage(url);
    return data ? `${prefix}${data}${suffix}` : match;
  });
}

function readPassword() {
  if (!fs.existsSync(PASSWORD_FILE)) {
    throw new Error(`缺少密码文件：${PASSWORD_FILE}`);
  }
  const password = fs.readFileSync(PASSWORD_FILE, "utf8").trim();
  if (password.length < 8) throw new Error("密码至少 8 位");
  return password;
}

async function deriveKey(password, salt) {
  const base = await subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: ITERATIONS, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"],
  );
}

async function encryptDoc(doc, password) {
  if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(doc.id)) throw new Error(`非法 id: ${doc.id}`);
  if (!["html", "markdown"].includes(doc.type)) throw new Error(`非法类型: ${doc.type}`);

  const source = path.resolve(SRC, doc.source);
  if (!source.startsWith(SRC + path.sep)) throw new Error("source 越界");
  if (!fs.existsSync(source)) throw new Error(`source 不存在: ${doc.source}`);

  let text = fs.readFileSync(source, "utf8");
  text = inlineImages(text, path.dirname(source), doc.type);
  const plaintext = Buffer.from(text, "utf8");
  const salt = webcrypto.getRandomValues(new Uint8Array(16));
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const aad = `private-doc:${doc.id}`;
  const key = await deriveKey(password, salt);
  const ciphertext = await subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(aad) },
    key,
    plaintext,
  );

  const envelope = {
    version: 1,
    alg: "AES-256-GCM",
    kdf: "PBKDF2-SHA256",
    iterations: ITERATIONS,
    salt: b64(salt),
    iv: b64(iv),
    aad,
    ciphertext: b64(ciphertext),
  };

  fs.mkdirSync(OUT, { recursive: true });
  const file = `${doc.id}.enc`;
  fs.writeFileSync(path.join(OUT, file), JSON.stringify(envelope), "utf8");

  return {
    id: doc.id,
    title: doc.title,
    date: doc.date,
    summary: doc.summary ?? "",
    tags: Array.isArray(doc.tags) ? doc.tags.map(String) : [],
    type: doc.type,
    file: `/private/${file}`,
    size: Buffer.byteLength(envelope.ciphertext, "utf8"),
    encrypted: true,
  };
}

async function main() {
  const password = readPassword();
  const sourceManifest = JSON.parse(fs.readFileSync(path.join(SRC, "manifest.json"), "utf8"));
  if (!Array.isArray(sourceManifest) || sourceManifest.length === 0) {
    throw new Error("private-src/manifest.json 里没有文档");
  }

  const docs = [];
  for (const doc of sourceManifest) {
    const result = await encryptDoc(doc, password);
    docs.push(result);
    console.log(`[encrypt] ${doc.id} -> ${(result.size / 1048576).toFixed(1)} MB`);
  }

  const publicManifest = {
    version: 1,
    generatedAt: new Date().toISOString(),
    docs,
  };
  fs.writeFileSync(path.join(OUT, "manifest.json"), JSON.stringify(publicManifest, null, 2), "utf8");

  const keep = new Set(docs.map((doc) => `${doc.id}.enc`));
  for (const file of fs.readdirSync(OUT)) {
    if (file.endsWith(".enc") && !keep.has(file)) {
      fs.unlinkSync(path.join(OUT, file));
      console.log(`[encrypt] removed stale ${file}`);
    }
  }
  console.log(`[encrypt] done: ${docs.length} doc(s), output ${OUT}`);
}

main().catch((error) => {
  console.error(`[encrypt] ${error.message}`);
  process.exit(1);
});
