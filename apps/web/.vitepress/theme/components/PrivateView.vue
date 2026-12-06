<script setup lang="ts">
import { nextTick, onMounted, ref } from "vue";
import { withBase } from "vitepress";
import { marked } from "marked";

interface PrivateDoc {
  id: string;
  title: string;
  date: string;
  summary: string;
  tags: string[];
  type: "html" | "markdown";
  file: string;
  size: number;
  encrypted: boolean;
}

interface Envelope {
  version: number;
  iterations: number;
  salt: string;
  iv: string;
  aad: string;
  ciphertext: string;
}

interface Manifest {
  version: number;
  generatedAt: string;
  docs: PrivateDoc[];
}

const docs = ref<PrivateDoc[]>([]);
const listLoading = ref(true);
const selected = ref<PrivateDoc | null>(null);
const password = ref("");
const cachedPassword = ref("");
const loading = ref(false);
const error = ref("");
const unlocked = ref(false);
const html = ref("");
const rendered = ref("");
const passwordInput = ref<HTMLInputElement>();
const panel = ref<HTMLElement>();
const envelopeCache = new Map<string, Envelope>();
const insecure = ref(false);

function formatSize(bytes: number): string {
  if (!bytes) return "";
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function loadManifest() {
  try {
    const response = await fetch(withBase("/private/manifest.json"), { cache: "no-store" });
    if (!response.ok) {
      docs.value = [];
      return;
    }
    const data = (await response.json()) as Manifest;
    docs.value = Array.isArray(data.docs) ? data.docs : [];
  } catch {
    docs.value = [];
  } finally {
    listLoading.value = false;
  }
}

async function open(doc: PrivateDoc) {
  selected.value = doc;
  unlocked.value = false;
  html.value = "";
  rendered.value = "";
  error.value = "";
  await nextTick();
  panel.value?.scrollIntoView({ behavior: "smooth", block: "start" });
  if (cachedPassword.value) {
    password.value = cachedPassword.value;
    await unlock(doc);
    password.value = "";
  } else {
    passwordInput.value?.focus();
  }
}

function close() {
  selected.value = null;
  lock();
}

function lock() {
  unlocked.value = false;
  html.value = "";
  rendered.value = "";
  cachedPassword.value = "";
  password.value = "";
  error.value = "";
}

async function unlock(doc: PrivateDoc | null = selected.value) {
  if (!doc) return;
  const attempt = password.value.trim();
  if (!attempt) {
    error.value = "请输入密码";
    passwordInput.value?.focus();
    return;
  }
  if (!globalThis.crypto?.subtle) {
    error.value = "当前页面不是 HTTPS，浏览器不提供解密能力；请用 https://juyaohui.github.io/private/ 打开";
    return;
  }
  loading.value = true;
  error.value = "";
  let stage: "fetch" | "decrypt" = "fetch";
  try {
    let envelope = envelopeCache.get(doc.id);
    if (!envelope) {
      const response = await fetch(withBase(doc.file), { cache: "no-store" });
      if (!response.ok) throw new Error("ciphertext missing");
      envelope = (await response.json()) as Envelope;
      envelopeCache.set(doc.id, envelope);
    }
    if (!envelope.iterations || envelope.iterations < 10_000 || envelope.iterations > 2_000_000) {
      throw new Error("invalid kdf");
    }
    stage = "decrypt";

    const encoder = new TextEncoder();
    const baseKey = await crypto.subtle.importKey(
      "raw",
      encoder.encode(attempt),
      "PBKDF2",
      false,
      ["deriveKey"],
    );
    const key = await crypto.subtle.deriveKey(
      {
        name: "PBKDF2",
        salt: fromBase64(envelope.salt),
        iterations: envelope.iterations,
        hash: "SHA-256",
      },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"],
    );
    const plain = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: fromBase64(envelope.iv),
        additionalData: encoder.encode(envelope.aad),
      },
      key,
      fromBase64(envelope.ciphertext),
    );
    const text = new TextDecoder().decode(plain);

    if (doc.type === "html") {
      html.value = text;
      rendered.value = "";
    } else {
      const module = (await import("dompurify")) as unknown as {
        default?: { sanitize: (value: string) => string };
        sanitize?: (value: string) => string;
      };
      const purify = module.default ?? module;
      const raw = marked.parse(text, { async: false }) as string;
      rendered.value = purify.sanitize(raw);
      html.value = "";
    }

    unlocked.value = true;
    cachedPassword.value = attempt;
    password.value = "";
    await nextTick();
    panel.value?.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch {
    unlocked.value = false;
    html.value = "";
    rendered.value = "";
    error.value = stage === "fetch" ? "密文下载失败，请检查网络后重试" : "密码不对，或文件已损坏";
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  insecure.value = !globalThis.crypto?.subtle;
  loadManifest();
});
</script>

<template>
  <div class="private-page page">
    <header class="page-head">
      <span class="section-kicker">Private · Encrypted</span>
      <h1>私密文档</h1>
      <p>
        正文和图片都以 AES-256-GCM 密文存放，仓库和构建产物里没有明文。
        密码只在浏览器内存中，刷新或点「锁定」后失效。
      </p>
    </header>

    <div v-if="insecure" class="private-warning">
      当前页面不是 HTTPS，浏览器禁用了 WebCrypto，无法解密私密文档。
      请用 <strong>https://juyaohui.github.io/private/</strong> 打开。
    </div>

    <div v-if="listLoading" class="private-empty">正在读取文档列表…</div>
    <div v-else-if="!docs.length" class="private-empty">
      还没有加密文档。把 Markdown/HTML 放进 <code>private-src/</code>，运行 <code>pnpm encrypt:private</code>。
    </div>

    <div v-else class="private-grid">
      <button
        v-for="doc in docs"
        :key="doc.id"
        type="button"
        class="private-card"
        :class="{ 'is-active': selected?.id === doc.id }"
        @click="open(doc)"
      >
        <span class="private-lock">🔒</span>
        <h2>{{ doc.title }}</h2>
        <p>{{ doc.summary }}</p>
        <div class="private-meta">
          <span>{{ doc.date }}</span>
          <span v-if="doc.tags.length">{{ doc.tags.join(" / ") }}</span>
          <span>{{ formatSize(doc.size) }}</span>
        </div>
      </button>
    </div>

    <section v-if="selected" ref="panel" class="private-panel">
      <header class="private-panel-head">
        <div>
          <span class="private-kicker">PRIVATE DOCUMENT</span>
          <h2>{{ selected.title }}</h2>
        </div>
        <button type="button" class="private-text-btn" @click="close">关闭</button>
      </header>

      <div v-if="!unlocked" class="private-unlock">
        <label>
          <span>输入密码</span>
          <input
            ref="passwordInput"
            v-model="password"
            type="password"
            autocomplete="off"
            placeholder="私密文档密码"
            @keyup.enter="unlock()"
          />
        </label>
        <button type="button" class="private-primary" :disabled="loading" @click="unlock()">
          {{ loading ? "解密中…" : "解锁" }}
        </button>
        <p v-if="error" class="private-error">{{ error }}</p>
        <p class="private-hint">
          首次解锁需下载 {{ formatSize(selected.size) }} 密文；密码不会发送到服务器。
          解锁后可连续打开其他文档，点「锁定」清除。
        </p>
      </div>

      <div v-else class="private-unlocked">
        <div class="private-toolbar">
          <span>已解锁 · {{ selected.type === "html" ? "HTML 文档" : "Markdown" }}</span>
          <button type="button" class="private-text-btn" @click="lock">锁定</button>
        </div>

        <iframe
          v-if="selected.type === 'html'"
          class="private-frame"
          :srcdoc="html"
          sandbox="allow-popups allow-popups-to-escape-sandbox"
          :title="selected.title"
        />
        <div v-else class="prose private-prose" v-html="rendered" />
      </div>
    </section>
  </div>
</template>

<style scoped>
.private-page {
  padding-bottom: 60px;
}

.private-empty {
  padding: 60px 0;
  text-align: center;
  color: var(--muted);
  font-size: 14px;
}

.private-warning {
  margin-bottom: 18px;
  padding: 12px 16px;
  border: 1px solid rgba(251, 191, 36, 0.4);
  border-radius: var(--radius-sm);
  background: rgba(251, 191, 36, 0.1);
  color: #fbbf24;
  font-size: 12.5px;
  line-height: 1.7;
}

.private-empty code {
  font-family: var(--font-mono);
  font-size: 12px;
  background: var(--surface-2);
  padding: 2px 5px;
  border-radius: 4px;
}

.private-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.private-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding: 22px;
  text-align: left;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--fg);
  transition: border-color 0.2s var(--ease), transform 0.2s var(--ease);
}

.private-card:hover {
  transform: translateY(-2px);
  border-color: var(--border-strong);
}

.private-card.is-active {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent);
}

.private-lock {
  font-size: 20px;
  filter: grayscale(1);
  opacity: 0.7;
}

.private-card h2 {
  font-size: 18px;
  letter-spacing: -0.01em;
}

.private-card p {
  font-size: 13px;
  line-height: 1.7;
  color: var(--muted);
}

.private-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 4px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--muted);
}

.private-panel {
  margin-top: 24px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--surface);
  overflow: hidden;
  scroll-margin-top: calc(var(--header-h, 64px) + 20px);
}

.private-panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 20px 22px;
  border-bottom: 1px solid var(--border);
}

.private-kicker {
  display: block;
  margin-bottom: 4px;
  font-family: var(--font-mono);
  font-size: 9.5px;
  letter-spacing: 0.2em;
  color: var(--accent);
}

.private-panel-head h2 {
  font-size: 20px;
}

.private-text-btn {
  padding: 6px 10px;
  border-radius: 8px;
  color: var(--muted);
  font-size: 12px;
  border: 1px solid var(--border);
}

.private-text-btn:hover {
  color: var(--fg);
  border-color: var(--border-strong);
}

.private-unlock {
  padding: 22px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 460px;
}

.private-unlock label {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  letter-spacing: 0.1em;
  color: var(--muted);
  text-transform: uppercase;
}

.private-unlock input {
  font-family: var(--font-body);
  font-size: 15px;
  color: var(--fg);
  background: var(--bg);
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  padding: 11px 13px;
  outline: none;
}

.private-unlock input:focus {
  border-color: var(--accent);
}

.private-primary {
  align-self: flex-start;
  padding: 11px 22px;
  border-radius: 10px;
  background: var(--accent);
  color: var(--bg);
  font-weight: 700;
  font-size: 13px;
}

.private-primary:disabled {
  opacity: 0.5;
}

.private-error {
  color: #f87171;
  font-size: 12px;
}

.private-hint {
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.7;
}

.private-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 22px;
  border-bottom: 1px solid var(--border);
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--muted);
}

.private-frame {
  display: block;
  width: 100%;
  height: min(85vh, 1100px);
  border: 0;
  background: #0b0d10;
}

.private-prose {
  padding: 24px 22px 40px;
}

@media (max-width: 760px) {
  .private-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .private-frame {
    height: 75vh;
  }
}
</style>
