# OK-AP 创意工坊

工坊让玩家分享 V3 路线、巡游和战斗方案。游客可以搜索、查看源码、比较版本和下载。通过 GitHub 登录后即可投稿、订阅、收藏、评分、评论和举报。每个版本独立审核，作者提交更新期间，玩家仍可下载已发布的版本。

[打开工坊](https://ok-ap-workshop.longersausage.com) · [OK-AP 桌面端](https://github.com/longer-sausage/ok-ap) · [作品包与接口协议](CONTRACT.md)

**三类作品都包含可执行的 `meta.py`。** 工坊支持人工审核和[自动源码审核](#自动源码审核)。通过后 Worker 为该版本签名。在桌面端点击「安装」或「更新」，客户端会自动校验签名、大小、SHA-256 和包结构，安装完成后即可使用。作品代码运行时拥有当前 Windows 用户的权限。

## 本地体验

准备 Node.js 22.12 以上版本和 npm。在本仓库根目录执行以下命令。

```powershell
npm ci
npm run demo
```

访问 [本地工坊](http://127.0.0.1:8787)。演示进程只监听本机，模拟 GitHub 登录，使用本地 D1、模拟的 B2 对象存储及临时 Ed25519 密钥。重启会清空演示数据并生成新密钥。按 Ctrl+C 结束。

1. 用[作者身份](http://127.0.0.1:8787/api/v1/auth/github?as=author)登录，提交一个从桌面端导出的 ZIP。
2. 用[管理员身份](http://127.0.0.1:8787/api/v1/auth/github?as=admin)登录，打开[管理中心](http://127.0.0.1:8787/admin)审核。普通登录按钮也使用模拟管理员。
3. 用[读者身份](http://127.0.0.1:8787/api/v1/auth/github?as=reader)登录，按分享码搜索，查看已发布版本。
4. 联调桌面端时，在**启动桌面程序的同一 PowerShell 窗口**设置以下变量。公钥取自本次演示进程的启动输出。结束后关闭该窗口即可恢复平时的配置。

```powershell
$env:OK_AP_WORKSHOP_URL = 'http://127.0.0.1:8787'
$env:OK_AP_WORKSHOP_PUBLIC_KEY = Read-Host '粘贴本次演示的公钥'
```

网站的 Chromium 回归测试和图像来源见 [网页说明](web/README.md)。开发时可分别运行 `npm run check` 检查 Worker 类型、`npm test` 运行服务端测试、`npm run build` 检查和构建 Vue 网站。需要使用 Wrangler 的本地持久化存储时，先构建网站，再运行 `npm run migrate:local` 和 `npm run dev`。真实 OAuth 联调请单独注册测试应用，回调指向本地服务，在忽略提交的 `.dev.vars` 中使用测试配置。

## 服务组成

| 组件 | 职责 |
| --- | --- |
| `web/` | Vue 网站，提供作品目录、投稿、源码对比、设备授权和管理中心。构建到 `web/dist`，随 Worker 一起部署 |
| `src/` | Hono API，路径前缀为 `/api/v1`。处理 OAuth、目录、互动、签名和审核 |
| D1 绑定 `DB` | 用户、会话、作品和版本状态、对象键、签名、互动及审核记录。表结构见 `migrations/` |
| 私有 Backblaze B2 桶 | 存放原始 ZIP。每个 SHA-256 只保存一份，路径为 `packages/<哈希前两位>/<哈希>.zip` |
| D1 表 `b2_objects` | 记录文件大小、封面在 ZIP 中的字节范围和上传状态。不同作品可以共享同一份文件，权限按版本分别判断 |

网页和 API 使用同一域名。浏览器通过 GitHub OAuth 2.0 登录，服务读取公开身份并签发工坊会话。桌面端使用工坊自己的设备配对流程，用户在已登录的网页核对配对码并确认，桌面端领取一次会话。配对码有效期 10 分钟，会话有效期 30 天。D1 保存会话令牌的哈希。

## 维护现有生产站

公开访问地址为 `https://ok-ap-workshop.longersausage.com`，`APP_ORIGIN` 和 GitHub OAuth 回调都使用该域名。[Wrangler 配置](wrangler.jsonc) 为公开域名和回源域名分别绑定 `/*` Worker 路由。公开域名的仅 DNS CNAME 指向 `cdn.longersausage.com`。Cloudflare for SaaS 将该主机名的自定义源服务器设为 `ok-ap-workshop-origin.longersausage.com`，最低 TLS 版本为 1.2，证书采用 HTTP 验证。回源域名使用指向 `100::` 的代理 `AAAA` 记录。[Cloudflare for SaaS 的 Worker 路由说明](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/advanced-settings/worker-as-origin/)

正式配置使用 D1 和一个私有 B2 桶。管理员 `longer-sausage` 对应 GitHub 数字 ID `60384858`。日常发版复用现有资源和密钥。

```powershell
npm ci
npx wrangler whoami
npm test
npx wrangler d1 migrations list DB --remote
```

确认当前账号和目标数据库。有待应用的迁移时，先记录可恢复的数据库时间点，再运行 `npm run migrate:remote`。执行 `npm run deploy` 会检查 Worker 类型、运行服务端集成测试、构建网站并部署。上线后核对[配置接口](https://ok-ap-workshop.longersausage.com/api/v1/config)中的 API 版本和公钥，用游客身份打开目录，再通过 GitHub 登录确认管理中心权限。

### 启用巡游作品

先应用 `0008_patrol.sql`，再部署 Worker 和网站，并用含 `src/patrol/` 的桌面端源码更新校验机。容器部署需重建审核镜像。迁移保留作品 ID、既有版本、签名和审核关联。投稿、搜索和签名使用独立的 `patrol` 类型，地图预览沿用清单的 `route` 字段。

## 独立部署

### 1. 创建 D1 和私有 B2 桶

准备一个由 Cloudflare 管理 DNS 的域名和 Backblaze B2 账号。复制仓库后先改 `wrangler.jsonc` 中的 Worker 名、域名、管理员名单和资源名称。下面以独立的 `my-ap` 实例为例。[Worker 路由说明](https://developers.cloudflare.com/workers/configuration/routing/routes/)

```powershell
npm ci
npm run build
npx wrangler login
npx wrangler whoami
npx wrangler d1 create my-ap-workshop
```

把返回的数据库名称和 ID 填入 `d1_databases`，保留绑定名 `DB`。将 `APP_ORIGIN` 设为用户访问的 HTTPS 站点根地址，将 `routes[].pattern` 设为 `<Worker 路由主机名>/*`，将 `routes[].zone_name` 设为路由主机名所在的 Cloudflare 区域。检查配置中的生产资源均已换成自己的资源，再执行 `npm run migrate:remote`。

部署 Worker 路由前，为路由主机名配置开启代理（橙云）的 DNS 记录。站点由 Worker 提供服务且没有独立源站时，可以添加指向 `100::` 的代理 `AAAA` 记录。[Cloudflare DNS 说明](https://developers.cloudflare.com/dns/manage-dns-records/how-to/create-dns-records/#originless-setups)

在 B2 新建 **Private** 桶。将桶名填入 `vars.B2_BUCKET`，将该桶的 S3 主机名填入 `vars.B2_ENDPOINT`。保持桶私有，用户通过 Worker 下载。创建仅限该桶的读写 Application Key，在终端依次输入 keyID 和 applicationKey。不要在配置文件中填写密钥值。

```powershell
npx wrangler secret put B2_KEY_ID
npx wrangler secret put B2_APPLICATION_KEY
```

建议使用 B2 的 **Keep only the last version of the file** 生命周期规则，清理同一对象名意外产生的旧副本。工坊每个不同 ZIP 都有独立的哈希路径，因此有效的历史版本会保留。不要按文件年龄自动隐藏整个桶的对象。建议在 B2 设置用量告警。[B2 与 Cloudflare 私有桶集成](https://www.backblaze.com/docs/cloud-storage-deliver-private-backblaze-b2-content-through-cloudflare-cdn)

### 2. 配置 GitHub OAuth 与管理员

在 GitHub 的 Developer settings → OAuth Apps 创建应用。以当前站点为例，下表中的主机名在自建时替换为自己的域名。[GitHub OAuth App 设置](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app)

| 项目 | 值 |
| --- | --- |
| Homepage URL | `https://ok-ap-workshop.longersausage.com` |
| Authorization callback URL | `https://ok-ap-workshop.longersausage.com/api/v1/auth/github/callback` |
| `vars.GITHUB_CLIENT_ID` | GitHub 显示的 Client ID |
| `vars.ADMIN_GITHUB_IDS` | 管理员的 GitHub 数字 ID，多个用逗号分隔。可在 GitHub 公开用户 API 的 `id` 字段核对 |

在 GitHub 生成 Client secret。执行下列命令并在提示时输入。首次配置时若 Wrangler 提示创建 Worker，先核对名称。[Worker Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

```powershell
npx wrangler secret put GITHUB_CLIENT_SECRET
```

### 3. 初始化发布签名

新站点在受控 Windows 部署机上运行以下脚本。脚本在首次初始化时生成 Ed25519 密钥对，用当前用户的 DPAPI 加密后写到 `%LOCALAPPDATA%\OK-AP-Workshop\signing.dpapi`。同一 Windows 用户已有该文件时，脚本会复用其中的密钥。不同站点需要独立密钥时使用独立的部署账户。

```powershell
.\scripts\signing-key.ps1 -Initialize -Publish
npx wrangler secret list
npm test
npm run deploy
```

确认 Secrets 中有 `GITHUB_CLIENT_SECRET`、`SIGNING_KEY` 和 `PUBLIC_KEY`。签名私钥采用 Base64 编码的 PKCS#8 DER，公钥采用 Base64 编码的 32 字节原始值。脚本只显示公钥。核对站点 `/api/v1/config` 返回相同公钥后，通过可信渠道发给桌面用户。自建站点用户将 `OK_AP_WORKSHOP_URL` 和 `OK_AP_WORKSHOP_PUBLIC_KEY` 分别设为站点根地址和公钥。官方客户端已内置官方站点公钥。

### 4. 可选的管理员二次验证

在 Cloudflare Access 为同一站点的 `/admin` 页面及子路径、`/api/v1/admin` 及子路径配置管理员访问策略。将 `ACCESS_TEAM_DOMAIN` 填为团队主机名，将 `ACCESS_AUD` 填为保护管理 API 的应用受众值，二者一起写入 Worker 配置并部署。管理 API 会同时核验 GitHub 管理员身份和 Access 签发的 JWT。保持 OAuth 回调、设备配对和公开目录可用。

## 从旧 R2 站点迁移

仅已有 R2 数据的站点需要这一步。先配置 B2 桶和两项密钥，保留原有 D1、域名、OAuth 与发布密钥。核对 `scripts/migrate-r2.mjs` 中的两个旧桶名。首次迁移时，先运行以下命令，再切换到常规部署。

```powershell
npm run check
npm test
npm run build
npm run migrate:remote
npm run migrate:r2
npm run deploy
```

迁移脚本临时部署同时连接两种存储的 Worker，新投稿直接写入 B2，尚未迁移的文件继续从 R2 读取。临时迁移接口仅接受本次脚本生成的随机凭证。脚本核对每份原包的 SHA-256、大小和封面，可重复运行。常规部署会移除临时接口和 R2 绑定。中途失败时保留原桶，排查配置后重新执行迁移和常规部署。

完成后检查原分享码、签名下载和封面，核对 D1 中所有版本均有对应的 ready 对象。迁移脚本不会删除旧桶或旧文件。需要回收旧存储时，只清理已验证并获准删除的副本。清理后应使用支持 B2 的版本回滚。

## 自动源码审核

启用后，网页和桌面端的新投稿都会进入 D1 审核队列。独立 Python 进程在可信校验机上领取任务，使用桌面端校验器检查原包、哈希、Python 语法、路线及封面，再对全部 Python 文件进行静态扫描。审核过程不会导入或运行投稿代码。

**发送给模型的投稿数据仅为 Python 源码字符串数组**，第一项为入口，其余按路径排序。文件名、作者、清单、说明、图片、轨迹、旧版本、工坊凭据和 ZIP 均不会附带。源码中的注释、字符串和硬编码密钥仍属于源码，请在投稿前移除敏感信息。向桌面端投稿者也应说明所用模型服务及其数据处理方式。

| 结果 | 工坊处理 |
| --- | --- |
| 整包通过，静态检查允许交给模型，模型逐文件返回无、低或中风险 | 自动核验 B2 原包、签名、发布，并写入操作记录。自定义调度器同样适用 |
| 作品包无效、Python 语法错误、源码或其 JSON 编码超过 192 KiB | 直接退回并说明校验问题，跳过模型调用 |
| 静态检查命中直接执行命令、动态执行 Python、跨进程读写内存、加载未知 DLL 等规则 | 直接退回并指出触发位置和操作，跳过模型调用 |
| 模型明确报告高风险或无法确定安全性 | 直接退回，作者收到相关文件和未通过的原因 |
| 网络超时、连接中断、HTTP 408、425、429 或 5xx | 自动延迟重试，达到上限后保留待审，管理员可重新提交 |
| 服务配置或运行异常、原包读取失败、哈希不一致、模型拒答、漏文件或返回格式错误 | 保持待审，管理员检查服务后重试或人工审核 |

自动退回和人工驳回都会在作者登录工坊时显示站内通知。通知按版本逐条标记已读，原因保留在「我的作品」和版本详情中。作者修改后用更高的版本号重新提交，已发布的旧版本仍可下载。管理员可在「版本审核 → 已退回」和「操作记录」追溯决定。

升级已有站点时，暂停校验机，应用 `0009_auto_reject.sql` 迁移，部署 Worker 和网站，再用更新的代码重建并启动校验机。迁移只退回仍在待审、最新报告与原包哈希匹配且明确未通过的版本。历史报告按类别提供原因，格式可识别时附上触发位置。无法区分投稿问题和服务异常的旧错误保留待审。已处理版本和新一轮审核不受影响。

常见的 `ctypes`、`win32api` 窗口查询、截图、按键检测和鼠标操作，以及需要结合数据流判断的网络访问等，会随全部源码交给模型。审核报告附上相关模块的使用位置，便于管理员复核。模型会结合实际调用、参数、数据去向和对其他窗口或方案的影响判断风险。

模型可能误判，也可能受到源码中指令的干扰。自动审核无法保证运行安全、实际游戏效果或非代码内容合规。管理员仍可驳回、撤销或下架。详细报告仅管理员可见。

### 使用 Docker 部署审核服务

在工坊目录运行。Windows 部署机需要 Docker Desktop 的 Linux 容器、Compose、Node.js 和同级的可信 OK-AP 源码。先核对 Wrangler 的生产目标、记录数据库恢复点，再应用迁移并部署。已部署本版本时可以跳过迁移与网站部署。

```powershell
npx wrangler whoami
npx wrangler d1 migrations list DB --remote
npx wrangler d1 time-travel info DB
npm run migrate:remote
npm run deploy

# 首次部署时生成服务凭据和加密密钥。已有站点应复用并备份原配置。
.\scripts\reviewer.ps1 -Configure
# 将 REVIEW_TOKEN 和 REVIEW_CONFIG_KEY 保存到 Worker Secrets。
.\scripts\reviewer.ps1 -PublishToken
# 构建镜像、运行校验测试、写入专用凭据卷并启动服务，等待健康检查。
.\scripts\reviewer.ps1 -Docker
docker compose ps
docker compose logs --tail 30 reviewer
```

容器每 30 秒检查一次空闲队列，连续有任务时直接处理下一项。服务使用 `restart: unless-stopped`，Docker 引擎恢复后自动启动。关机或 Docker 停止时，新任务留在 D1。可用 `docker compose stop reviewer` 暂停，`docker compose start reviewer` 恢复。健康检查反映近期是否成功轮询工坊，模型错误请查看管理中心。

构建时从桌面仓库复制校验模块和地图，使用 Python 3.12，并按桌面锁文件选择 Pillow 与 Linux Qt 版本。运行时无需挂载仓库、开放端口或访问 Docker 套接字。校验器代码或地图变更后重新运行 `.\scripts\reviewer.ps1 -Docker`。容器以非 root 用户运行，原包在内存和临时文件系统中校验。

首次启动后，在[管理中心 → AI 审核设置](https://ok-ap-workshop.longersausage.com/admin?tab=ai)填写模型参数。日常切换模型、修改提示词或更换 API 密钥只需在网页保存。

脚本默认连接官方站点。自建站配置时加 `-WorkshopUrl https://你的域名`，并核对 Wrangler 目标。部署凭据保存在当前 Windows 用户的 `%LOCALAPPDATA%\OK-AP-Workshop\reviewer.dpapi`，用 DPAPI 加密。桌面仓库位于其他位置时，启动参数加 `-DesktopRoot`。

Docker 专用卷 `ok-ap-workshop-reviewer-credentials` 只保存工坊地址和审核服务凭据，运行时只读挂载。审核服务每次领取任务后通过 HTTPS 获取模型参数。拥有审核凭据或 Docker 管理权限的人能够取得模型密钥，请保护主机和备份。

模型密钥用 AES-256-GCM 加密后写入 D1，密文绑定 API 基础地址。单独备份 Worker Secret `REVIEW_CONFIG_KEY`。丢失或替换该加密密钥后，需要重新填写模型密钥。请勿用新部署机生成的凭据覆盖已有站点配置。

从旧版升级时，先保留原密钥和部署凭据，应用迁移并更新 Worker。用原配置执行一次 `-Configure` 和 `-PublishToken` 补充加密密钥，在管理页面录入原模型参数，再执行一次 `-Docker` 升级审核进程。旧版容器无法领取新版任务。

如需在 Linux 上单独部署，准备同级桌面仓库或设置 `DESKTOP_ROOT`。在 Worker 设置独立随机的 `REVIEW_TOKEN` 和 `REVIEW_CONFIG_KEY`，后者为 32 字节随机数的 Base64 编码。仓库外的受保护 JSON 文件只需 `WORKSHOP_URL` 和与 Worker 一致的 `REVIEW_TOKEN`。

```sh
docker compose build reviewer
docker volume create ok-ap-workshop-reviewer-credentials
docker run --rm -i --network none --user 0:0 --read-only \
  --mount type=volume,src=ok-ap-workshop-reviewer-credentials,dst=/run/reviewer \
  --entrypoint python ok-ap-workshop-reviewer:local reviewer/install_config.py < "$HOME/.config/ok-ap-reviewer.json"
docker compose up -d --no-build --force-recreate --wait reviewer
```

### 模型配置

进入[管理中心 → AI 审核设置](https://ok-ap-workshop.longersausage.com/admin?tab=ai)，选择接口格式，填写 API 基础地址、模型、密钥和审核提示词，点击「保存并生效」。默认使用 Gemini 和 `gemini-3.8-flash`。自定义网关请填写含版本前缀的 HTTPS 基础地址，工坊自动追加请求路径。Chat Completions 兼容网关需要支持 JSON 模式。

| 接口格式 | 默认基础地址 | 自动追加路径 |
| --- | --- | --- |
| [Gemini](https://ai.google.dev/api/generate-content) | `https://generativelanguage.googleapis.com/v1beta` | `/models/{模型}:generateContent` |
| [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) | `https://api.openai.com/v1` | `/chat/completions` |
| [OpenAI Responses](https://developers.openai.com/api/reference/resources/responses/methods/create) | `https://api.openai.com/v1` | `/responses` |
| [Claude Messages](https://platform.claude.com/docs/en/api/messages/create) | `https://api.anthropic.com/v1` | `/messages` |

- 后台只显示密钥是否已设置。留空沿用原密钥，更换地址时须重新填写。清除密钥会暂停领取，重新设置后继续。
- 默认提示词要求结合调用对象、数据来源和影响范围逐文件判断。静态检查会区分正则表达式 `re.compile` 与 Python 内置 `compile`，正则仍随完整源码交给模型。程序追加忽略投稿指令和逐文件 JSON 格式要求。使用默认提示词的站点随版本更新，自定义内容由管理员维护。
- 保存后，正在审核和等待重试的任务按新配置立即重新排队，尝试次数清零，旧结果失效。已发给原模型的请求可能继续计费。
- 可运行 `docker compose exec -T reviewer python reviewer/review.py --check`，用一行测试代码验证当前设置和响应格式。此命令会调用模型一次，可能产生费用。

### 运维与验证

- 审核凭据可以领取待审包并触发自动发布，须按发布权限保护。校验机无需签名私钥、B2 密钥或管理员登录。生产中建议使用独立的低权限账户。模型密钥只交给配置的模型服务。
- 未设置有效的 `REVIEW_TOKEN` 时保留人工审核。停止进程只会暂停领取，移除 Worker 中的该 Secret 可关闭自动审核。启用前已有的待审版本保持人工审核，管理员可在详情页逐个提交。
- 服务故障排除后，管理员可在调用失败的待审版本上点击「按当前规则重新审核」。重审会重新检查原包，通过后自动签名发布。已退回的版本不会重新排队。
- 每轮最多领取 3 次，包含首次领取和进程中断后的重新领取。临时故障后分别等待 1 分钟和 5 分钟。服务返回更长的 `Retry-After` 时按其延后，最多等待 1 小时。D1 保存重试时间，容器重启后仍有效。等待期间可处理其他投稿，到期后由服务轮询领取。详情页显示尝试次数、最近一次失败原因和预计重试时间。升级前已失败的版本可在详情页重新提交。
- 每次领取有效期 10 分钟，模型网络超时设为 240 秒。提交结果时如果连接短暂中断，校验机会用同一凭据最多补交两次。领取过期后重新检查整包，可能再次调用模型。管理员先通过或驳回时，迟到的结果失效。发布前再次核对版本、哈希、作品可用性和作者封禁状态。
- 「管理中心 → 版本审核」会自动刷新未完成的任务。作者撤下、管理员下架或封禁作者会暂停领取并使在途结果失效。此类暂时无法领取的任务单列在「已暂停」，恢复作品或解封后按原顺序继续审核。已有服务错误的版本仍显示在「待审核」，作品不可用时须先恢复才能重试。
- 缺少凭据或模型密钥时，管理页提示检查设置。最近 10 分钟未收到有效轮询时，检查 Docker 容器和连接。服务每分钟至多写入一次轮询时间。已过期的任务会在下次轮询时重新领取或标记失败。
- 本机调试也可执行 `uv sync --directory ..\OK-AzurPromilia --locked` 后运行 `.\scripts\reviewer.ps1 -Once`，仅领取一次任务。省略 `-Once` 会在前台持续运行。

以下回归使用临时 D1、模拟对象存储、临时发布密钥和模拟模型接口，不消耗模型额度。

```powershell
$env:REVIEW_DESKTOP_ROOT = (Resolve-Path ..\OK-AzurPromilia).Path
uv sync --directory $env:REVIEW_DESKTOP_ROOT --locked
$test = (Resolve-Path tests\test_reviewer.py).Path
uv run --directory $env:REVIEW_DESKTOP_ROOT --locked --offline --no-sync --no-env-file python $test
npm test
```

## 审核和发布

1. 在[管理中心](https://ok-ap-workshop.longersausage.com/admin)进入「版本审核」，选择待审记录，核对作者、作品 ID、版本、说明和文件树。点击「保存审核包」，复制页面显示的 64 位 SHA-256。
2. 在本地运行下方校验脚本。它调用桌面端同一套静态校验器，按 ZIP 原始字节核对哈希，检查全部 Python 的语法、包路径、封面和路线分段。成功时输出清单、哈希和文件列表，失败时返回非零退出码。整个过程无需管理员凭据，也不会执行投稿代码。
3. 对照上一发布版阅读所有 Python 文件和数据改动，确认导入、文件读写、网络访问、外部命令和调度行为符合说明。动态生成的 `META` 和实际游戏行为仍需人工判断。哈希不符时重新打开对应版本并下载原包。有疑问时写明原因并驳回，作者可递增版本号后再提交。
4. 核对完成后勾选「我已检查这个版本的完整内容」，点击「通过审核」。Worker 从 B2 核对原包哈希，保存签名和发布状态。发布中断时可重试同一记录。
5. 在游客目录确认分享码、版本和下载可用。审核决策可在「操作记录」追溯。

校验机需安装 uv、Python 3.12，并准备包含工坊功能的 OK-AP 源码。脚本默认在工坊仓库的同级目录查找 `OK-AzurPromilia`。首次准备或桌面依赖变动后执行第一行。每次审核执行后两行。若目录不同，给脚本加上 `-DesktopRoot 'D:\项目\ok-ap'`，同步依赖时也指定同一路径。

```powershell
uv sync --directory ..\OK-AzurPromilia --locked
$reviewHash = Read-Host '粘贴审核页的 SHA-256'
.\scripts\verify-review.ps1 -Archive 'D:\审核\AP-1-1.0.0.zip' -Sha256 $reviewHash
```

脚本以离线模式运行，校验原始 ZIP。重新打包会改变哈希。审核页面的确认由管理员手动完成。

## 请求额度与缓存

静态页面和前端资源交给 Workers Static Assets。只有 `/api/*` 优先执行 Worker。目录合并读取当前用户和标签，详情合并读取可见版本，下载可在一次请求内完成在线权限检查、签名和 ZIP 传输。旧客户端仍能使用原接口。

网页和桌面端只加载进入可视区域的封面，多个未缓存的公开封面合并读取。版本 ID 对应不可变的 ZIP。浏览器可保留公开封面一年，网页另用 Cache Storage 保存最近 96 张，桌面端按服务限制为 64 MiB 和 512 张。旧封面可能在下架后仍留在设备上。待审封面、登录、审核、下载和撤销结果不会进入共享缓存。

公开列表在当前页面或桌面进程内复用 90 秒，互动和投稿后失效。游客常用目录页和公开标签在各 Cloudflare 边缘节点缓存 60 秒，目录可能在发布或下架后短暂显示旧状态。作品详情、下载和撤销检查按请求读取最新状态。桌面端启动时和每两小时批量同步已安装版本及回退记录，也可手动刷新。没有跟踪版本时跳过网络请求。

## 日常运维

| 场景 | 处理 |
| --- | --- |
| 单个版本有问题 | 在已发布版本中「撤销此版本」，记录原因。Worker 停止该版本的公开下载，保留审核记录和原包。其他已发布版本仍可用 |
| 整个作品需要暂停 | 「下架作品」阻止公开访问，核查完成后可「恢复作品」。作者主动撤下后也由管理员恢复。恢复作品时已撤销版本仍保持撤销 |
| 举报或违规账号 | 在「举报处理」查看上下文，按需删除评论、处置作品或封禁账号，然后记录结果并标记已处理。封禁使用工坊用户 ID，会清除该账号的会话与已授权配对。需下架其作品时单独操作 |
| 客户端仍显示旧状态 | 在桌面工坊刷新同步。客户端保存已知的撤销状态，下次加载时阻止运行。已启动的任务、离线设备和独立分发的副本可能仍可使用，应另行通知受影响用户 |
| 登录失败 | 核对 `APP_ORIGIN`、回调 URL、Client ID、Secret 和浏览器 Cookie。配对过期时重新发起 |
| 发布报错 | 用 `npx wrangler tail` 查看请求错误，核对 B2 端点、私有桶权限、原包大小、签名密钥配对和 CPU 用量。发布中的同一版本可以重试 |
| 接口返回 429 | 等待相应限额窗口重置。每位作者每个 UTC 日最多发起 20 次投稿，登录和设备配对也有独立限额 |

- **数据保留。** D1 在写入新配额记录时触发清理，每小时最多一次，删除过期会话、OAuth 状态、配对和限额记录。站点空闲时清理会延后，过期凭据仍会按有效期失效。保留有版本记录的原包，包括历史、驳回和撤销版本，以便审核及回退。投稿时先在内存中校验，封面按字节范围读取。写入 B2 后未成功关联任何版本的文件，在租约过期超过一天后由后续投稿逐个回收。回收会指定 B2 版本编号，避免只生成隐藏标记。
- **备份与恢复。** 分开备份 D1、B2 原包及部署密钥，并限制备份访问。D1 支持按时间点恢复，免费计划通常保留 7 天，付费计划 30 天。恢复前暂停写入，记录当前恢复点。恢复后逐项核对版本状态、B2 对象、签名、撤销记录及会话，再开放写入。Worker 代码可回退到先前部署，数据库迁移和对象变更需另行处理。[D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)
- **密钥管理。** 避免将私钥、OAuth Secret、会话或含敏感参数的日志放入仓库、聊天或工单。DPAPI 文件依赖原 Windows 身份，备份方案需验证能恢复该身份和解密材料。轮换 OAuth Secret 时先更新 Worker 并验证登录，再停用旧值。轮换签名密钥前暂停发布，安排桌面公钥更新和历史版本重新签名或重新发布。v1 每个版本只保存一份签名，换钥后旧签名无法用新公钥验证。
- **文件分发。** B2 桶保持私有。下载经 Worker 检查版本状态，下架或撤销后，游客无法再用旧链接下载。已经下载到本机的文件会保留，桌面端同步撤销状态后会阻止下次加载对应版本。

## 费用估算

以下按 Cloudflare 公布的标准美元价格估算，账号内其他项目也会消耗额度。实际用量和计费以控制台为准。

| 服务 | 主要成本 |
| --- | --- |
| [Workers](https://developers.cloudflare.com/workers/platform/pricing/) | 静态资源请求免费。免费计划每天 10 万次 Worker 请求，每次 CPU 时间 10 毫秒。付费计划每账号每月 5 美元起。大包校验、签名和复杂请求应实测 CPU 用量 |
| [D1](https://developers.cloudflare.com/d1/platform/pricing/) | 免费计划每天读取 500 万行、写入 10 万行，合计存储 5 GB。列表筛选、统计和下载计数都会产生数据库用量 |
| [Backblaze B2](https://www.backblaze.com/cloud-storage/pricing) | 按量方案前 10 GB 免费，之后每 TB·月约 6.95 美元。常规 A、B、C 类操作免费。经符合条件的 Cloudflare 路径出站免费。其他路径每月免费出站额度为月均存储量的三倍，超出部分每 GB 0.01 美元 |

例如 500 个不同版本，平均每包 5 MB，原包合计约 2.5 GB。审核发布不会额外增加文件副本，封面已包含在 ZIP 中。两个版本即使只改了说明，只要 ZIP 字节不同，仍分别计费。通过 Workers 代理下载仍消耗 Workers 请求额度。可在 B2 控制台核对生命周期、实际存储和出站用量。
