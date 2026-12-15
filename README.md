# JSimages

基于 Cloudflare R2 储存的图床 / 视频床 / 文件床服务

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/0-RTT/JSimages)

> 点上面的按钮即可一键部署到你自己的 Cloudflare 账号：R2 桶和 D1 数据库会自动创建并绑定，数据库表会自动建好，你只需要在部署页面填域名、用户名和密码。详细说明见下方「部署」。

## 功能特点

### 核心功能
- 🔐 访客验证功能（Basic Auth，默认开启，`ENABLE_AUTH=false` 才关闭）
- 🗜️ 可选的图片压缩功能（默认开启，可前端切换，压缩后自动转为 JPEG）
- 📦 可选的文件大小限制（默认 10MB，可通过环境变量配置）
- 📁 支持图片、视频等常见媒体格式上传（扩展名白名单 + 文件头魔数校验，含 AVIF / HEIC / HEIF）
- 📤 支持多文件上传、拖拽上传和粘贴上传（Ctrl+V）
- 🚀 多文件并发上传（默认 4 路并发）

### 浏览器插件（快捷上传）
- 🧩 **跨站悬浮按钮**：在 nodeseek.com / yaohuo.me 上提供右下角快捷上传入口
- 🖱️ **单击上传**：直接唤起系统文件选择器（移动端 = 相册），无需打开面板
- 🖐️ **长按设置**：长按悬浮按钮进入图床配置（地址 / 用户名 / 密码）
- 💾 **凭据本地缓存**：配置一次后永久生效，后续上传自动附带
- 📋 **一键导入回复框**：上传成功后，按钮旁出现「导入」按钮，点击即把格式化链接插入当前输入框
- 🎯 **按站点自动格式化**：
  - `nodeseek.com` → Markdown（`![image](url)`）
  - `yaohuo.me` → BBCode（`[img]url[/img]`）
  - 其他站点 → 纯 URL
- 📚 **本地历史记录**：最近 12 条上传链接，点击即复制
- 🔔 **玻璃 Toast 提示**：右上角淡入淡出，与主站视觉一致
- 📱 **移动端适配**：Via 浏览器可用（不依赖 CORS 预检）

### 管理功能
- 📋 支持查看本地历史记录
- 🖼️ 图库管理界面，支持批量操作
- 🗑️ 支持批量删除文件（同步删除 R2 存储、数据库记录和 CDN 缓存）
- ⏰ 显示文件上传时间
- 📋 支持多种格式复制链接（URL、BBCode、Markdown）

### 界面与交互
- 🪟 **苹果液态玻璃（Liquid Glass）视觉风格**
  - 卡片、按钮、下拉菜单、分页器、输入框全部使用 `backdrop-filter` 毛玻璃
  - 多层 `inset box-shadow` 模拟玻璃边缘高光与折射
  - 卡片支持鼠标跟随镜面高光（pointermove 实时更新 `--mx / --my`）
  - 卡片入场动画：`cubic-bezier(0.22, 1, 0.36, 1)` 缓动
- 🔔 **右上角玻璃 Toast 通知**
  - 淡入淡出（opacity + translateY + scale），约 320–420ms 缓动
  - 提示文案精简（如"上传成功"/"上传失败"/"复制成功"/"命中缓存"）
  - 支持 `success` / `error` / `warning` / `info` 四种状态，用彩色小圆点区分
  - 多条通知在右上角自动堆叠
- 🪟 **玻璃确认框**：删除等危险操作使用玻璃风格弹窗替代原生 `confirm()`
- 📱 响应式设计，移动端 Toast 自动撑满左右两侧

### 性能与安全
- ⚡ Workers Cache 前置缓存（热图命中不执行 Worker，图片缓存 1 年，删除时主动清理）
- 🎬 支持 HTTP Range 请求（视频可拖动进度条）
- 🔒 扩展名白名单 + `X-Content-Type-Options: nosniff`
- 🛡️ SVG 强制下载 + 严格 CSP，避免存储型 XSS
- 🎨 图片懒加载和骨架屏优化
- 🌅 Bing 每日壁纸背景（自动轮播）
- 🪶 **首页与管理页均零外部依赖**（无 jQuery / Bootstrap / FontAwesome / toastr / 任何 CDN 资源）
- 🌐 **上传接口支持跨域**（CORS），并提供 Header / Form 双通道 Basic Auth，兼容 Via 等不支持预检的环境

## 更新日志

> **最近更新**: 2026-12-15

<details>
<summary>历史更新记录</summary>

### 2026-12-15
- **访客验证默认开启**：`ENABLE_AUTH` 不设置即开启，只有显式设为 `false` 才关闭（公开上传，不推荐）
- 上传增加文件头魔数校验，支持 AVIF / HEIC / HEIF；Header 认证前置，超限请求在解析表单前拒绝
- 上传写 D1 失败时回滚 R2 对象；删除只处理数据库中存在的链接，分片执行并返回实际删除结果
- 图片缓存延长到 1 年并支持 ETag 条件请求；缓存写入改走 `waitUntil`，不阻塞响应
- 性能极致版：启用 Workers Cache 前置缓存（部署时开启 `cache.enabled`，`cross_version_cache` 保持关闭以免旧版本缓存残留，热图命中不执行 Worker），图片带 `Cache-Tag`，删除时按 tag + 路径前缀主动 purge；不要再叠加 Cache API（按机房存储，删除清不干净）；域名开启 Tiered Cache、浏览器缓存 TTL 设为尊重源站头
- 上传时前端一次解码生成 320px 缩略图与最大宽 1920 的 WebP 变体（`createImageBitmap` 优先），管理后台用缩略图加载；D1 `media` 表需有 `thumb_url`、`variant_url` 两列（`ALTER TABLE media ADD COLUMN thumb_url TEXT;` 同理 variant_url），老库无列时自动回退
- 可选预签名直传 R2：配置 `R2_ACCOUNT_ID`、`R2_BUCKET_NAME` 及密钥 `R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`（R2 API Token，Object Read & Write 且只限本桶），并给桶加 CORS 允许站点域名 PUT；未配置时前端自动回退普通上传。油猴脚本仍走普通上传通道
- Basic Auth 支持密码含冒号和中文；管理页/删除接口不再带 CORS 头，删除接口增加 Origin 校验
- 首页多图链接与缩略图按选择顺序排列，进度条显示整体进度；透明图压缩铺白底，压缩变大则用原图
- 本地缓存区分压缩开关、命中前探活、去重并设上限

### 2026-09-13（插件版）
- **新增浏览器插件**：在 `nodeseek.com` / `yaohuo.me` 上提供跨站快捷上传
- 插件支持单击上传、长按设置、一键导入回复框、按站点自动格式化（Markdown / BBCode）
- 插件凭据本地缓存，配合 `GM_setValue` 或 `localStorage` 持久化
- **服务端支持跨域上传**：新增 `CORS_HEADERS` 与 `withCors()`，处理 OPTIONS 预检
- **`handleUploadRequest` 支持双通道认证**：`Authorization` 头 或 form 字段 `_u` / `_p`
- 双通道认证让 Via 浏览器（不支持 CORS 预检）也能正常上传
- 原有客户端与浏览器直接访问行为完全不受影响

### 2026-09-13
- **UI 重构为苹果液态玻璃（Liquid Glass）风格**：卡片、按钮、下拉菜单、分页器、输入框、确认框全部毛玻璃化
- 卡片新增鼠标跟随镜面高光效果（`pointermove` 实时更新高光位置）
- **通知系统重构**：从固定位置提示改为右上角玻璃 Toast，淡入淡出，多通知自动堆叠
- 通知文案精简：上传/复制/缓存命中/压缩开关等只保留简短提示（如"上传成功"/"上传失败"）
- 管理页删除等危险操作改用玻璃风格 `glassConfirm()` 弹窗，替代原生 `confirm()`
- 管理页操作结果改用玻璃 Toast 提示，替代原生 `alert()`
- 兼容旧调用：`window.danmaku` 仍作为 `showToast` 的别名存在
- 移除了此前版本中残留的弹幕通知样式（`.danmaku-layer` / `.danmaku` 等），避免与新 Toast 冲突
- 首页与后台管理页样式独立打包，互不干扰

### 2026-09-12
- 移除首页的 jQuery / Bootstrap / Fileinput / FontAwesome / toastr 外部依赖，改为原生实现，首屏体积从约 220 KB 降到约 12 KB
- 上传 key 增加随机后缀，修复同毫秒并发上传互相覆盖的问题
- 支持 HTTP Range 请求，视频可正常拖动进度条
- 上传扩展名白名单校验，阻止 `.html` / `.js` 等文件上传
- SVG 强制以附件形式下载，配合严格 CSP 防止存储型 XSS
- 上传鉴权前置，未授权请求不再消耗 R2 带宽
- 删除接口校验 URL 归属，只允许删除本站域名下的文件
- 图片读取路径不再查询 D1，未命中 R2 直接返回 404
- 修复管理页删除当前页全部内容后残留空页的问题
- 修复缓存列表顺序被永久修改的问题
- 修复上传成功提示被清除的问题
- 修复同一文件二次选择不触发上传的问题
- 拖拽高亮不再因光标进入子元素而闪烁

### 2026-01-21
- 使用 Claude Opus 4.5 更新代码

### 2025-08-24
- 修复 cdn.bytedance.com 下线导致的页面加载异常的问题

### 2025-08-07
- 修复主页背景图片无法加载的问题

### 2024-12-18
- 更新管理界面样式
- 移除前端的文件类型和文件大小限制
- 通过环境变量控制上传文件的大小

### 2024-12-17
- 前端新增一个压缩按钮，用于控制压缩功能，默认状态为开启

### 2024-12-16
- 同步删除 R2 储存的图片
- 修改自 [0-RTT/telegraph](https://github.com/0-RTT/telegraph)

</details>

## 部署

### 方式一：一键部署（推荐）

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/0-RTT/JSimages)

1. 点按钮，登录 Cloudflare，按页面提示授权 GitHub（它会把本仓库克隆一份到你的账号，之后更新代码推到你自己的仓库即可自动部署）。
2. 在部署页面填写变量，页面上每项都有中文说明。**必填的只有三项**：
   - `DOMAIN`：你的访问域名，不要带 `https://` 和末尾斜杠。用 workers.dev 子域名就填 `<worker名>.<你的子域名>.workers.dev`（子域名在 Cloudflare 控制台 Workers 概览页能看到）；打算绑自定义域名就直接填自定义域名。
   - `USERNAME` / `PASSWORD`：管理员账号密码，密码务必改掉默认值。
   - 其余（`ADMIN_PATH`、`ENABLE_AUTH`、`MAX_SIZE_MB`）都有合理默认值，可以先不动。
3. 点部署。R2 桶、D1 数据库会自动创建绑定，`media` 表会自动建好（`migrations/` + `package.json` 的 deploy 脚本），Workers Cache 前置缓存也已在 `wrangler.toml` 里开启。
4. 部署完成后访问 `https://你的域名/`，用刚才填的账号密码登录即可上传；后台在 `https://你的域名/<ADMIN_PATH>`（默认 `/admin`）。

> ⚠️ 如果部署时 `DOMAIN` 填的和最终访问域名不一致，生成的图片链接会指向错误域名。之后绑了自定义域名，记得去 Worker 设置里把 `DOMAIN` 改成自定义域名并重新部署一次；已经生成的旧链接不会自动更新。

### 方式二：手动部署（Wrangler）

```bash
git clone https://github.com/0-RTT/JSimages.git
cd JSimages
# 先改 wrangler.toml 里的 DOMAIN / USERNAME / ADMIN_PATH
npx wrangler login
npx wrangler secret put PASSWORD   # 设置管理员密码
npm run deploy                     # 自动建表 + 部署（R2/D1 不存在时自动创建）
```

### 方式三：手动部署（控制台）

不想用命令行的话，在 Cloudflare 控制台新建 Worker，把 `_worker.js` 全文粘贴进去，然后：

1. **绑定**（Worker 设置 → 绑定，变量名必须恰好一致，代码写死）：
   - R2 存储桶，变量名 `R2_BUCKET`
   - D1 数据库，变量名 `DATABASE`
2. **环境变量**：按下表添加，`PASSWORD` 建议用「密钥」类型。
3. **建表**：在 D1 控制台执行下方 SQL。
4. **开启前置缓存**（可选但推荐）：Worker 设置里开启 Cache（Workers Cache），`cross_version_cache` 保持关闭。
5. 绑定自定义域名后，把 `DOMAIN` 改成该域名。

### 环境变量一览

| 变量名 | 说明 | 必填 | 默认值 / 示例 |
|--------|------|------|------|
| `DOMAIN` | 访问域名，不要带 `https://` 和末尾斜杠 | 是 | `img.example.com` |
| `USERNAME` | 管理员用户名 | 是 | `admin` |
| `PASSWORD` | 管理员密码（可含冒号和中文，建议存为密钥） | 是 | — |
| `ADMIN_PATH` | 管理后台路径，建议改成不容易猜的字符串 | 否 | `admin` |
| `ENABLE_AUTH` | 访客验证，只有设为 `false` 才关闭 | 否 | `true` |
| `MAX_SIZE_MB` | 单文件大小上限（MB，非法值回退默认） | 否 | `10` |

> ⚠️ 访客验证默认开启。若把 `ENABLE_AUTH` 设为 `false`，任何人都能上传，可能被刷导致扣费，不推荐。

### 数据库结构

`media` 表三列（`thumb_url` / `variant_url` 是缩略图与 WebP 变体地址，老版本只有 `url` 一列也能跑，代码会自动回退）：

```sql
CREATE TABLE IF NOT EXISTS media (
    url TEXT PRIMARY KEY,
    thumb_url TEXT,
    variant_url TEXT
);
```

### 可选：预签名直传 R2

默认上传经 Worker 转发，够用。想让文件直传 R2（绕开 Worker，大文件更快）再配这一组，不配则自动回退普通上传，油猴脚本始终走普通通道：

1. Cloudflare 控制台 → R2 → 管理 API 令牌，创建 **Object Read & Write** 且只限本图床桶的令牌。
2. 给 Worker 加变量 `R2_ACCOUNT_ID`（账号 ID）、`R2_BUCKET_NAME`（桶名），密钥 `R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`（令牌的 Access Key / Secret）。
3. 给桶加 CORS 规则：允许你的站点域名 `PUT`，允许头 `content-type`、`content-length`。

### 常见问题

- **部署完打开是 401**：正常，访客验证默认开启，用 `USERNAME` / `PASSWORD` 登录。
- **图片链接域名不对**：`DOMAIN` 和实际访问域名不一致，改完重新部署；旧链接需手动替换域名部分。
- **删图后链接还能打开**：服务端缓存删除时已主动清理；若浏览器里还显示，是浏览器本地的 1 年缓存，强制刷新或无痕窗口验证。
- **后台打不开**：确认访问的是 `https://你的域名/<ADMIN_PATH>`，且已登录。
- **上传报 413**：文件超过 `MAX_SIZE_MB`，调大该变量（注意 Cloudflare 免费版请求体上限约 100MB）。
