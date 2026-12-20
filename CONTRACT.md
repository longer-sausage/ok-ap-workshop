# OK-AP 工坊协议 v1

服务 https://ok-ap-workshop.longersausage.com 。以下路径均相对 /api/v1 。JSON，错误 {error:string}，时间为 UTC ISO 字符串，ID 为正整数，分享码 AP-<id>，网页 /w/<id>。所有读取公开作品的操作允许游客。网页同源 cookie，写请求校验 Origin。桌面端使用 Authorization: Bearer <token>。所有带身份接口禁止缓存。

## 作品包

路线（`route`）、巡游（`patrol`）和战斗方案（`combat`）共用 ZIP 格式。根目录直接放置小写的 `manifest.json` 和 `meta.py`，两者都必填。每个版本按原始 ZIP 字节计算 SHA-256，逐版审核和签名。

### 容器与路径

| 项目 | 约束 |
| --- | --- |
| ZIP | 单卷、无加密，使用 stored 或 deflate。压缩包最多 32 MiB，展开后合计最多 96 MiB，最多 1000 个条目（含显式目录） |
| 路径 | UTF-8 相对路径，使用 `/` 分隔，最长 240 字符。可包含子目录。每段须非空，禁止点开头、末尾句点或空格、控制字符、Windows 保留设备名或非法字符、反斜杠及盘符 |
| 唯一性 | 同一路径在 Unicode NFC 归一化和忽略大小写后须唯一。父目录拼写保持一致，文件与目录不得重名 |
| 内容 | 仅允许普通文件与目录。扩展名限 `.py`、`.json`、`.jsonl`、`.md`、`.txt`、`.png`、`.webp`、`.npz`。排除链接、重解析点、特殊文件和 `__pycache__` |
| 文本 | 根清单使用 UTF-8，最多 64 KiB。所有 Python 源文件使用 UTF-8，须通过桌面端 Python 3.12 语法检查。`meta.py` 和路线的 `route.json` 各最多 1 MiB |
| 封面 | 根目录可选一张 `cover.webp` 或 `cover.png`，格式须与扩展名一致，最多 2 MiB、16,777,216 像素，使用可完整解码的静态图像。桌面导出路线时可根据实际轨迹生成地图封面 |

### 清单

```json
{"schema_version":1,"api_version":1,"type":"route","name":"示例","version":"1.0.0","description":"介绍","tags":["刷闪"],"requires":{"characters":["Starborn"]},"changelog":"更新说明"}
```

`schema_version`、`api_version` 均为整数 1。`type`、`name`、`version` 必填。名称去空白后须非空，长度上限 80。版本号由三个非负十进制整数组成，中间用点分隔，每段最多六位，除单独的 0 外禁止前导零。同一作品的后续投稿保持类型一致，版本号高于所有先前投稿。

其余字段可省略。服务端按 JavaScript 字符串长度（UTF-16 码元）检查文本上限，清理首尾空白，标签和角色去重。签名绑定的 ZIP 保留作者提交的原始字节。

| 字段 | 含义 |
| --- | --- |
| `description`、`changelog` | 作品介绍最多 4000，更新说明最多 2000 |
| `tags` | 至多 12 个非空标签，每个最多 32 |
| `requires.characters` | 至多 3 个稳定角色类名，每个匹配 `[A-Za-z_][A-Za-z_0-9]{0,99}`。用于展示要求，作者应核对静态推断的结果 |
| `route` | 路线和巡游共用的预览对象。桌面端生成 `area`、`waypoint` 两个数字 ID、`area_name`、`waypoint_name`、分段数 `segments`、四舍五入的轨迹总长 `length_m`、布尔值 `flying` 和路线类型 `type`。包含多条子路线时，额外提供 `subroutes` 数组，每项包含该子路线的 `name`、`area`、`area_name`、`waypoint`、`waypoint_name`、`segments`、`length_m` 和 `flying`，且顶层 `area_name` 列出涉及的所有区域 |
| `route.auto_cover` | 可选。桌面端自动绘制地图封面时写入 `true`，后续更新可以随路线或巡游刷新预览。换用自定义图片或移除封面时删除此字段。旧版本没有此标记时，编辑器默认保留原图 |

### 运行入口与校验范围

- 三类作品的 `meta.py` 都提供 `META` 字典，可相对导入同包模块。桌面端静态检查可判定的字面量结构。动态构造的字段、类和工厂在加载作品时解析。
- **战斗方案**的根目录禁止出现 `route.json`。`META` 提供 `scheduler` 和三个槽位的 `chars`。每个槽位使用具体角色类或 `None`，`None` 表示不限角色。可用非空 `name` 指定方案显示名。
- **路线**额外包含 UTF-8 V3 `route.json` 和非空分段录制。传统单起点路线在根目录放置从 `0001.jsonl` 起连续编号的分段；多子路线在 `route.json` 中以 `subroutes` 数组替代顶层 `area`/`waypoint`/`origin`，每项声明唯一 `id`、可选 `name`、`area`、`waypoint`、`origin` 和 `options`，对应分段位于 `subroutes/<id>/0001.jsonl` 起连续编号的非空文件（不得同时存在根目录 `.jsonl` 或未登记的 `.jsonl`）。桌面校验器使用当前地图目录核对每条子路线的区域、传送点、起点、分段头、观测序列及衔接。飞行观测需要可解码的 480 × 270 参考图（JPEG、PNG 或 WebP）。`META` 可直接提供 `scheduler`，也可按 `route.json` 的 `type` 选择包含 `scheduler` 的子字典。
- **巡游**额外包含最多 1 MiB 的 UTF-8 `patrol.json`，版本 `version: 1`，支持两种兼容结构：传统单起点结构在顶层包含 `area`、`waypoint`、可选 `start_height` 与非空 `points`；多子路线结构以非空 `subroutes` 数组替代上述顶层字段，每条子路线包含可选 `name`、`area`、`waypoint`、可选 `start_height`、可选 `options` 与非空 `points`。起点和各点升降值均为相对米数（±1000），全程、子路线和每点均可带 `options` 对象。`META.scheduler` 为巡游调度器。校验机用桌面端地图检查所有落点与边界。
- Worker 投稿时读取 ZIP 目录（中央目录最多 1 MiB）、清单、入口及必要的路线和封面信息。启用[自动源码审核](README.md#自动源码审核)后，校验机会核对整包并仅向模型提交全部 Python 源码。通过后自动签名发布，作品未通过检查时直接退回，审核服务故障时保持待审。客户端应在投稿前提醒作者移除源码中的敏感信息。
- 桌面端在线安装和更新时自动验证发布签名、文件大小、SHA-256 和包结构。安装、更新、回退或导入 ZIP 后即可使用。安装过程不执行作品代码。加载时核对安装登记和撤销状态，本地有改动时复查包结构和 Python 语法，再从同一份临时副本加载代码及配套文件。

## 登录

- GET /me → User 或游客 {user:null}。User 为 {id,login,avatar_url,admin:boolean}。此接口及列表和详情的 `viewer` 可带 `rejection: {id,work_id,name,version,reason}`，表示当前作者版本 ID 最大的一条未读退回通知。
- POST /me/rejections/:id/read 使用版本 ID，仅作者可标记已读，返回更新后的 User。仍有未读时返回下一条通知。已读不影响版本中的退回原因。
- 浏览器 GET /auth/github?next=/... 跳转 GitHub OAuth2，回调 /api/v1/auth/github/callback。POST /auth/logout。
- 桌面 POST /auth/device → {device_code,user_code,verification_url,expires_in,interval}，打开系统浏览器访问 verification_url（网页 /device?code=...）。网页显示验证码，请用户对照确认后 POST /auth/device/approve {user_code}。桌面 POST /auth/device/poll {device_code} → 202 {pending:true} 或 200 {token,user}，凭据只领取一次。
- GET /config → {public_key,api_version:1}，public_key 为 base64 原始 32 字节 Ed25519 公钥。

## 浏览与互动

- GET /works?type=route|patrol|combat&q=...&tag=...&sort=updated|downloads|likes|rating&page=1&limit=24&scope=all|mine|favorites|subscriptions → {items:Work[],total,page,limit}。q 支持 AP-数字、作品名、作者、标签。GET /tags → {items:string[]}。
- 列表可传 `include=viewer,tags` 合并读取当前用户（游客为 null）和标签。详情可传 `include=viewer,versions` 一并获取当前用户、可见版本和发布公钥 `public_key`。原有独立接口仍可用。
- GET /covers?ids=1,2,3 按版本 ID 批量获取已发布且未下架的封面，返回 `{items:[{id,type,data}]}`，type 为图片 MIME，data 为 Base64。每次最多 6 个 ID，原图总计最多 1 MiB。缺少的封面可以单独请求。只有公开版本封面允许长期缓存。
- 下载接口增加 `format=zip` 时直接返回 ZIP，响应头 `X-Workshop-Release` 是包含签名字段的 JSON。仍须用可信公钥核对签名、文件大小和 SHA-256。默认响应保持原有 JSON 格式。
- Work 为 {id,type,name,description,tags:string[],author:string,author_id,avatar_url,cover_url:string|null,downloads,likes,rating:number,ratings:number,status,reason,version,version_id,updated_at,manifest,liked:boolean,favorited:boolean,subscribed:boolean,my_rating:number}。公开为最新已发布，mine 包括待审/拒绝版本。GET /works/:id → Work。GET /works/:id/versions → {items:Version[]}（作者和管理员可见待审和拒绝）。Version 为 {id,work_id,version,status,manifest,sha256,file_size,created_at,reason,cover_url}。状态 pending/publishing/published/rejected/revoked，作品另有 disabled。发布中断的 publishing 记录仍列在待审队列，可继续同一次发布。
- GET /works/:id/download[?version_id=N] → Release。GET /versions/:id/file → 原始 ZIP（公开已发布，其他仅作者和管理员），可用于查看源码。Release 为 {work_id,version_id,version,type,sha256,file_size,manifest,url,signature}。url 为绝对地址。signature 为 base64 Ed25519 签名，消息为 UTF-8 字符串 `ok-ap-v1\n{work_id}\n{version_id}\n{type}\n{version}\n{sha256}\n{file_size}`（末尾无换行，哈希小写 hex）。
- POST /updates {items:[{work_id,version_id}]}（最多 100 项）→ {items:[{work_id,version_id,revoked:boolean,latest:Version|null}]}。revoked 指该已装版本失效或作品下架。latest 是当前发布版本。
- POST /works/:id/like、/favorite、/subscribe 各传 {enabled:boolean}。POST /works/:id/rating {rating:1..5}。GET /works/:id/comments?page=1 → {items:[{id,author,author_id,body,created_at}],total,page,limit}。POST 同路径 {body}。DELETE /comments/:id 作者或管理员删除。POST /works/:id/report {reason,comment_id?}。评论与原因最多 1000 字。
- POST /works（新作品）或 POST /works/:id/versions（更新，包括编辑说明）直接发送 application/zip 原始字节，返回 Version。服务端从包读取所有元数据，成功即提交待审。版本号递增。被拒可用更高版本重投。旧发布版在审核中继续可用。POST /works/:id/withdraw 作者撤下作品。
- 所有未另述的成功写操作返回 {ok:true}。

## 管理

自动审核沿用原有版本状态、签名和下载协议。管理列表增加可空的 `ai_state`。管理员 GET `/admin/ai-reviews/:id` 按版本查询 `{enabled,report}`，报告含 `state,model,summary,files,updated_at`。状态为 queued、running、passed、high、uncertain、error 或 cancelled。未排队时报告为空。管理员 POST 同路径并传 `{sha256}` 可为未排队或服务出错的待审版本创建任务。自动发布和自动退回分别在操作记录中显示为 `auto_approve` 和 `auto_reject`。

管理列表和详情会根据领取条件细分未完成的状态。`retry_wait` 表示临时失败后等待重试，到期后显示 `queued`。报告中的 `attempts` 和 `max_attempts` 表示本轮已领取次数和上限，`retry_at` 为允许再次领取的 Unix 秒数或 null，`can_retry` 表示能否手动创建新一轮审核。等待期间 `summary` 保留最近一次失败原因。

`paused_work` 表示作品已撤下或下架，`paused_author` 表示作者被封禁。管理列表将这两类未完成任务单列在 `status=paused`，版本自身仍为 `pending`。`paused_config` 表示缺少审核配置，`no_poll` 表示最近 10 分钟未记录到服务轮询，`expired` 表示领取已过期、等待重试或转为失败。恢复领取条件后继续处理。下架、撤下和封禁会立即使旧领取凭据失效。

管理员 GET `/admin/ai-settings` 获取接口格式、基础地址、模型、提示词、配置版本和密钥设置状态。响应不含密钥或密文。POST 同路径提交 `{revision,provider,base_url,model,prompt,api_key?,clear_key?}`。省略密钥或留空会沿用原值，更换地址须重新输入。清除密钥会暂停领取。版本冲突返回 409。保存会立即使旧任务凭据失效并重新排队，已完成的结果不变。

校验机专用 POST 接口使用独立的 `X-Review-Token`。向 `/reviewer/claim` 提交 `{"protocol":2}` 领取 `{job}`，无任务时为 null。每次领取后调用 `/reviewer/settings` 获取当前配置和模型密钥，核对 `job.settings_revision`。向 `/reviewer/file` 提交任务中的 `version_id,sha256,lease` 获取对应原包。向 `/reviewer/result` 提交同一组字段及 `state,model,summary,files,complete`。只有有效任务的完整通过结果可触发签名。所有路径均相对 `/api/v1`。

`high` 表示静态检查拦截或模型判定高风险。`uncertain` 表示作品包校验未通过、源码超限或模型明确返回 unknown。两者都将对应版本直接置为 `rejected`，即使未调用模型也会退回。校验机另传给作者的 `reason`（最多 1000 个 UTF-16 码元），只包含未通过的原因。旧校验机省略时按类别提供说明。完整的 `summary` 只供管理员查看。

配置、存储、哈希或模型响应异常时提交 `state="error"`，版本保留待审。临时网络或服务故障另传 `retryable=true`，可附 `retry_after`（非负整数秒）。Worker 按本轮领取次数安排重试，返回 `retry_at`（Unix 秒数，结束本轮时为 null）。前两次失败分别至少等待 60、300 秒，服务建议的间隔最多采用 3600 秒。第三次失败或省略 `retryable` 时保留错误供管理员处理。升级时依次应用 D1 迁移、部署 Worker、更新校验机。

管理员使用同一 GitHub OAuth，按服务端 GitHub 数字 ID 判断。支持额外 Cloudflare Access。GET /admin/reviews?status=pending|paused|published|rejected|revoked&page=1 → {items:(Version & {author,author_id,name,type})[],total,page,limit}。GET /versions/:id/file 查看源码并与历史版比较。POST /admin/versions/:id/approve、/reject、/revoke 传 {sha256,reason}（通过可省略 reason，发布备注可随公开版本读取）。POST /admin/works/:id/disable 或 /restore 传 {reason}。POST /admin/users/:id/ban 或 /unban 传 {reason}。GET /admin/reports?page=1 → {items:[{id,work_id,comment_id,comment_body,comment_author,comment_author_id,comment_deleted,author,reason,status,created_at}],total,page,limit}。POST /admin/reports/:id/resolve {reason}。GET /admin/audit?page=1 → {items:[{id,actor,action,target,reason,created_at}],total,page,limit}。
