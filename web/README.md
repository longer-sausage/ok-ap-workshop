# 工坊网页

网页由 Vue 3 和 Vite 构建，使用同源 `/api/v1`。在仓库根目录运行 `npm run build`，TypeScript 检查通过后生成 `web/dist`。Worker 托管此目录，静态资源的响应头在 `public/_headers` 中配置。

开发时可运行 `npx vite web`，默认将 API 转发到本地 8787 端口。验证 GitHub 登录、设备配对和投稿时，请从同一端口访问网页和 Worker，以便回调、Cookie 和请求来源保持一致。

## 投稿和审核

从 OK-AP 导出 ZIP，登录工坊后选择「发布作品」。路线、巡游和战斗方案的根目录都需要 `manifest.json` 与 `meta.py`。表单会更新工坊信息和可选封面，保留调度器及配套文件。选择「保存为 ZIP」可以先保存编辑结果。完整格式见[工坊协议](../CONTRACT.md)。

编辑新版本时，替换作品 ZIP 会保留原有自定义封面。点击「使用包内封面」可切换到新 ZIP 里的图片，也可以直接更换或移除封面。保存和投稿均使用表单中预览的图片。

审核页可以核对文件列表、逐个查看源码，并与历史版本比较。网页在单独的 Web Worker 中解压，仅按文本或图片预览，不执行投稿代码。较大的文件可分段阅读。审核时还应检查文件名、原始内容和依赖是否可信。

浏览器下载发布包前会验证 Ed25519 签名、大小和 SHA-256。请使用支持 Web Crypto Ed25519 的现代浏览器，并通过 HTTPS 或本地回环地址访问。若启用独立下载域名，可在该域名允许工坊来源的跨域读取。读取失败会回退到同源下载。

## 浏览器回归

[浏览器测试](tests/browser_smoke.py) 启动临时本地静态服务器，用模拟接口检查游客浏览、手机布局、设备授权确认、互动、签名下载、源码对比、审核、投稿与版本编辑。测试不会连接线上服务。它需要 Python、Playwright、Chromium 和 cryptography，仅用于开发验证。

在仓库根目录运行以下命令。已有 Chromium 时可以设置 `PLAYWRIGHT_EXECUTABLE_PATH` 指向浏览器，并跳过安装 Chromium 的命令。设置 `WORKSHOP_SCREENSHOTS` 可以保存页面截图。

```sh
npm run build
uv run --no-project --with playwright --with cryptography playwright install chromium
uv run --no-project --with playwright --with cryptography python web/tests/browser_smoke.py
```

## 图像来源

- `public/mascot.webp` 由 OK-AP 主项目 `icons/icon.png` 缩放、转码。
- `public/valley.webp` 为工坊首页原创背景，使用内置 image_gen 生成后转为 WebP。以下是生成提示词。

> Stylized concept illustration, original full-bleed panoramic landscape art for a Chinese anime fantasy game community workshop header, 3:1 wide. A blue-haired young adult explorer in flowing ivory and blue clothes with a long windblown orange scarf stands in side profile on a sunny grassy cliff at 76 percent of the width, looking left across a turquoise river valley and high distant floating islands with white ruined arches and a few soaring birds. Elegant premium hand painted Japanese anime game environment, clear atmospheric depth, lively gouache foliage and large luminous cumulus clouds against saturated cerulean sky. Place all important subjects within the middle 55 percent of the image vertically so a very shallow panoramic crop still includes the traveler's head and shoulders and valley. Left half is distant soft blue negative space for title overlay later. Natural daylight, rich mint and azure palette, uplifting exploration. No typography, no logos, no text, no border, no UI.
