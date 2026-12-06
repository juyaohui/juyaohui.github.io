# 私密文档（/private/）

目标：某些文档需要密码才能看，而且**明文不能出现在 GitHub、构建产物或页面 HTML 里**。

## 方案

- 明文只放在本地 `private-src/`（已 gitignore）
- 仓库里只提交 `apps/web/src/public/private/<id>.enc`
- 加密：PBKDF2-SHA256（600,000 次）派生 256 位密钥 → AES-256-GCM，每条文档独立 salt/IV
- 图片：加密前把本地图片内联成 data URI，图片跟正文一起进密文
- 浏览器输入密码后，用 WebCrypto 在内存里解密；密码不写 localStorage、不发请求
- 标题/日期/摘要公开（用于列表），正文和图片加密
- `/private/` 页面加 `noindex`，并从 sitemap 排除

> 这比旧版 `keys` + MD5 的做法安全：旧版正文仍在 Markdown/HTML 里，只是前端遮了一下。

## 文件

```
private-src/                         明文源（gitignore，自己备份）
  manifest.json                      文档清单（id/title/date/type/source）
  weibo-archive.html                 第一个文档
.secrets/private-docs.password       全局密码（gitignore）
apps/web/src/public/private/
  manifest.json                      公开元数据
  weibo-archive.enc                  密文（约 2.2 MB，图片 520px）
```

## 加一篇文档

1. 把文件放进 `private-src/`（Markdown 或自包含 HTML）。
2. 在 `private-src/manifest.json` 里加一项：

   ```json
   {
     "id": "my-doc",
     "title": "标题",
     "date": "2026-12-06",
     "summary": "列表里显示的一句话",
     "tags": ["标签"],
     "type": "markdown",
     "source": "my-doc.md"
   }
   ```

   `type` 只能是 `markdown` 或 `html`。Markdown 里的本地图片会被内联进密文；HTML 建议本身已是自包含的。

3. 重新加密并构建：

   ```powershell
   pnpm encrypt:private
   pnpm build
   ```

## 密码

密码在 `G:\demoshowcase\blog\.secrets\private-docs.password`（一行，不要提交）。

想换密码：直接改这个文件，然后重新运行 `pnpm encrypt:private`，所有文档会用新密码重新加密并覆盖旧 `.enc`。

- 密码丢失无法恢复，只能重新加密
- 所有私密文档共用一个密码；一篇泄露等于全部泄露
- PBKDF2 只能减缓离线暴力破解，密码本身要足够强（默认生成的是 32 位随机串）

## 安全边界

- 已经以明文提交/发布过的文档，再加密码也删不掉 Git 历史、fork、缓存和搜索引擎快照；这种文档必须当作已泄露。
- 标题、日期、摘要、文档数量是公开的；如果标题也敏感，需要把 manifest 的标题一起加密（目前没做）。
- 解密后的内容会出现在浏览器内存/DOM 里；恶意扩展、录屏、浏览器漏洞不在防护范围内。
- 这个方案防的是「GitHub 上直接读原文」和「拿到密文后简单解码」，不是端到端加密通信。
