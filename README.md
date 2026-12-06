# GTA VI 互动地图 · PWA 版

把 `https://jeanropke.github.io/GTAVIMap/` 完整本地化，并改造成可「添加到主屏幕」全屏独立运行的渐进式 Web 应用。

- 线上地址：<https://suntoryl2.github.io/gtavimap-pwa/>
- 站点作者：[jeanropke](https://github.com/jeanropke) —— 原站 <https://jeanropke.github.io/GTAVIMap/>（源码仓库已不可公开访问，本副本通过网页端静态抓取 + 资源补全获得，地图数据本身未作改动）
- 地图影像版权：Rockstar Games / MapLibre

---

## 1. 本地运行

```bash
# 方式一：项目自带的脚本（默认 8080）
./serve.sh          # 或 ./serve.sh 3000

# 方式二：直接用 Python
python3 -m http.server 8080 --bind 0.0.0.0
```

打开 <http://localhost:8080>。

> Service Worker 只在**安全上下文**（`https://`、`localhost`、`127.0.0.1`、局域网 IP）下生效。
> 用 `file://` 直接双击 index.html 不会注册 SW，也没有 PWA 安装能力。

手机同一 Wi-Fi 调试：`http://<你的电脑局域网IP>:8080`。iOS/Android 对非 HTTPS 的局域网地址通常也允许注册 SW，若不生效请用下面的 Cloudflare 隧道方案。

```bash
# 临时给手机一个 https 地址
cloudflared tunnel --url http://localhost:8080
```

---

## 2. 目录结构

```
.
├── index.html               # 入口（已注入 PWA 声明 + SW 注册 + 更新提示条）
├── index.html.orig          # 改造前的原始备份
├── manifest.json            # PWA 清单
├── sw.js                    # Service Worker（分层缓存策略）
├── precache-manifest.js     # 预缓存清单（由 tools/gen_precache.py 生成）
├── pwa-boot.html            # PWA 启动脚本源码（已内联进 index.html，留档用）
├── icons/
│   ├── icon-192.png         # 主图标 192（含 maskable 安全区）
│   └── icon-512.png         # 主图标 512（含 maskable 安全区）
├── assets/                  # 打包产物：JS / CSS / 道路数据
├── data/                    # 标点数据集（datasets.json + gtavi/*.json + wildlife/*.json）
├── images/                  # 标点精灵图、图标、logo
├── fonts/                   # 站点自带字体
├── locales/                 # 13 种语言包
├── favicon-*.png
├── serve.sh                 # 本地静态服务器
└── tools/                   # 构建与验证脚本（部署时可整目录排除）
```

体积约 **30 MB**（其中 `data/` 14 MB、`assets/` 7.3 MB、`locales/` 6.4 MB）。

---

## 3. PWA 能力说明

### manifest.json
| 字段 | 值 |
| --- | --- |
| `name` | GTA VI 互动地图 |
| `short_name` | GTA Map |
| `start_url` / `scope` / `id` | `./` |
| `display` | `standalone`（`display_override`: `standalone` → `minimal-ui`） |
| `orientation` | `any` |
| `theme_color` / `background_color` | `#121212` |
| `icons` | 192 / 512，`purpose: "any maskable"` |

`start_url` 与 `scope` 都用相对路径 `./`，因此**GitHub Pages 子路径 `/GTAVIMap/` 与自定义域名根目录都能正常解析**，无需改配置。

### Service Worker 缓存策略

| 请求类型 | 策略 | 缓存空间 |
| --- | --- | --- |
| 页面导航 | 网络优先 → 缓存 → 离线兜底页 | `gta-map-shell-v14` |
| 静态壳（HTML/CSS/字体/图标） | Cache First，安装期预缓存 247 项 | `gta-map-shell-v14` |
| **ES module 脚本（`*.js` / `*.mjs`）** | **纯 `fetch` 透传，绝不返回缓存 Response**（Safari 限制，见下） | — |
| 标点 / 数据集 `.json` | Network First → 离线回退缓存 | `gta-map-shell-v14` |
| PMTiles 地图瓦片（Range 分段） | Cache First + LRU | `gta-map-tiles-v14` |
| 3D 材质 `native-3d-v3/*.json` | Cache First（约 570 KB/个） | `gta-map-tiles-v14` |
| 3D 几何 `geometry.glb`（55 MB） | **SW 完全不接管**，交给浏览器 HTTP 缓存 | — |
| 其它第三方请求 | 仅透传，不写缓存 | — |

- `activate` 阶段自动清理所有非白名单缓存（版本升级即失效旧数据）。
- 瓦片缓存上限 **1500 条**，溢出时削到 90%（1350）后继续累积，避免频繁全量扫描。
- 只处理 `GET`，只处理 `http(s)`，其余协议（`chrome-extension:` / `file:` / `data:` / `blob:`）一律放行不拦截。

#### Safari 不接受「缓存里的 Response」当 ES module（重要权衡）

`sw.js` 里有一条覆盖所有同源 `.js` / `.mjs` 的规则：

```js
const MODULE_SCRIPT_RE = /\.(?:m?js)$/i;

if (sameOrigin && MODULE_SCRIPT_RE.test(url.pathname)) {
  event.respondWith(
    fetch(request).catch(async () => {
      const cache = await caches.open(SHELL_CACHE);
      const hit = await cache.match(request, { ignoreSearch: true });
      return hit || new Response('', { status: 504, headers: { 'content-type': 'text/javascript; charset=utf-8' } });
    })
  );
  return;
}
```

原因：WebKit 会拒绝把 Cache API 取出的 `Response` 交给 `import()` 消费 —— 即使 `status: 200`、`content-type: text/javascript`、body 字节数完全一致，动态 `import()` 依然抛
`TypeError: Importing a module script failed.`。3D 分块 `Native3DLayer-*.js` 正是靠 `import()` 加载，所以症状是点「3D」直接报「无法加载 3D 地图，请重试。」。

已验证的对照实验（Safari）：

| 做法 | `import()` 结果 |
| --- | --- |
| `cache.match()` 直接返回缓存条目 | ❌ `Importing a module script failed.` |
| 从缓存读 body、`new Response(buf, {status:200, headers})` 重建后返回 | ❌ 同上 |
| 缓存里 delete 该条目、`import(chunk + '?' + ts)` 走网络 | ✅ 成功 |
| SW `respondWith(fetch(request))` 透传 | ✅ 成功 |

**代价**：模块脚本不再享受 Cache API 的离线命中，改由浏览器 HTTP 缓存（服务端 `Cache-Control` / 304）承担。
实测影响很小 —— 页面已加载的模块在内存里，离线重载时导航与 CSS/JSON/瓦片仍由 SW 提供；但**首次冷启动若完全离线，主包 JS 在 Safari 上可能拿不到**（Chrome / Firefox 不受此限制，但仍走同一条透传规则）。
若确实需要「Safari 离线也能开」，只能把 `Native3DLayer` 一并内联进主包，或改成经典脚本 + `importScripts` 方案，本项目暂未做。

#### 3D 地图（native-3d-v3）

点右下角 **3D** 按钮后，页面会 `import('./assets/Native3DLayer-Gzs4jIzv.js')`（该 chunk 内部打包了整份 three.js），
再拉取 `tiles/native-3d-v3/` 下的三份资源：

| 文件 | 体积 | 说明 |
| --- | --- | --- |
| `geometry.glb` | 54.8 MB | meshopt 压缩的整州几何，加载后 `native-pause-map-3d` custom layer 以 `renderingMode: '3d'` 挂到 map |
| `day.json` | 569 KB | 白天调色板（`linear8`，`background: #539cb3`） |
| `night.json` | 569 KB | 夜晚调色板（`srgb8`，`background: #222455`） |

**必须满足的四件事**（缺一个就卡在「正在加载 3D 地图（58 MB）…」或报「无法加载 3D 地图，请重试。」）：

1. `assets/Native3DLayer-Gzs4jIzv.js` 这个动态 chunk 必须在本地（原站有，`wget` 抓取抓不到，因为它是 `import()` 动态加载）。
2. `tiles/native-3d-v3/{geometry.glb,day.json,night.json}` 三个文件必须在本地（原站 GitHub Pages 上是 404，只有 CDN `map-tiles.b-cdn.net/assets/gtavi/native-3d-v3/` 有）。
3. **`geometry.glb` 不能进 Cache API**。SW 的瓦片规则 `TILE_RE` 含 `/tiles/`，会把 55 MB 的 glb 当瓦片写进 `gta-map-tiles-*`。所以路由里加了 `BIG_BINARY_RE = /\.(?:glb|gltf|bin|ktx2|hdr|exr)$/i`，命中后直接 `return`（不 `respondWith`），让请求绕过 SW。

4. **必须强制走本地 `tiles/`，不能让 `_t()` 落到 CDN**。
`_t()` 里 `a = j.assets.localTiles || (!n && (localTilesInDevelopment || isLocalhost))`，而调用 `Od()` 时第二个参数 `n` 默认 `true`，所以 `!n === false`；配置里 `localTiles: false` 也让第一项为 `false`。两项都为假 → **即使是 localhost 也返回 CDN URL**，55 MB 文件在受限网络下必然下载超时，`Cd()` 抛 `3D map <theme> material HTTP ...` 或 `3D map HTTP ...`，最终落到 `catch` 分支显示「无法加载 3D 地图，请重试。」。

补丁（`assets/index-DjspRDzV.js`，替换 `_t()` 内一行）：
```js
let s=o.replace(/^\/?tiles\//,``).replace(/^\//,``);
if(s.startsWith(`native-3d-v3/`))return A(`tiles/`+s);   // ← 新增：3D 资源强制本地
if(a)return A(`tiles/`+s);
```
改完实测请求变成 `http://127.0.0.1:8080/tiles/native-3d-v3/geometry.glb`，**加载时间从「永久超时」降到 ~5 秒**，日夜主题都能正常渲染。

开启后：`tiles-layer` 置 `none`、`background` 切成 palette 背景色、`map.easeTo({pitch: 50})`；关闭时反向还原。

#### PMTiles 的坑（重要）

本站地图不是 `{z}/{x}/{y}.png`，而是 **单文件 PMTiles（day 267 MB / night 248 MB）+ HTTP Range 分段读取**。
Cache API 拒绝保存 `206 Partial Content`，所以 SW 把每段响应归一化成 200 存起来，命中后再重建 206 交还给解析器。

**缓存键不能用 URL fragment**：`new Request('url#bytes=0-100')` 里的 `#...` 会被 Request 构造函数丢弃，导致所有分段共用同一个键互相覆盖，PMTiles 读到错位字节 → 瓦片 PNG 解码失败（`InvalidStateError: The source image could not be decoded.`），表现为地图只剩纯色背景。
本实现改用查询参数 `?__pmtiles_range=start-end` 作为键，并用 `x-range-start` / `x-range-end` / `x-total-length` 三个自定义头记录元数据。

---

## 4. 离线验证结果

| 场景 | 结果 |
| --- | --- |
| 首访联网后缓存 | shell 244 条 / tiles 14 条，SW `activated` |
| 切离线后重载 | 页面、侧栏 357 项、地图画布、标点全部正常；顶部显示「离线模式 · 使用缓存地图」 |
| SW 开 / 关 像素对比 | 差异 **0.03%**（仅抗锯齿抖动） |
| 首屏 404 | **0** |

---

## 5. 部署

### GitHub Pages（已部署）

线上地址：<https://suntoryl2.github.io/gtavimap-pwa/>
仓库：<https://github.com/suntoryl2/gtavimap-pwa>

```bash
# 更新流程（本目录已是 git 仓库，直接提交推送即可，Pages 会自动重建）
git add -A
git commit -m "描述本次改动"
git push
```

首次从零部署到别的账号：

```bash
gh repo create <仓库名> --public --source=. --remote=origin
git push -u origin main
gh api -X POST repos/<用户名>/<仓库名>/pages \
  -f 'source[branch]=main' -f 'source[path]=/'
```

因为 `start_url` / `scope` 用相对路径，子路径部署**不需要**任何额外修改。
`.nojekyll` 已存在，避免 Jekyll 忽略下划线开头的目录。

> `tiles/native-3d-v3/geometry.glb` 有 54.8 MB，超过 GitHub 建议的 50 MB 单文件上限。
> 仍可推送（会给出 warning），但仓库会被永久撑大。若在意，可改用 Git LFS 或把它放进
> Releases / 外部存储，再把 `_t()` 里的强制本地分支改回 CDN。

### Cloudflare Pages

```bash
# 方式一：直接上传（无需 Git）
npx wrangler pages deploy . --project-name gta-vi-map
# 首次会打开浏览器授权；域名形如 https://gta-vi-map.pages.dev
```

```bash
# 方式二：连 Git 仓库，在 CF 控制台填
#   Build command:      （留空）
#   Build output dir:   /
# 纯静态，无需构建步骤
```

### 任意静态托管（Vercel / Netlify / Nginx）

```bash
npx vercel deploy --prod          # Vercel
npx netlify deploy --prod --dir . # Netlify
```

Nginx 需要给 `sw.js` 加 `Cache-Control: no-cache`，否则更新推送不出去：

```nginx
location = /sw.js {
    add_header Cache-Control "no-cache, must-revalidate";
}
location = /precache-manifest.js {
    add_header Cache-Control "no-cache, must-revalidate";
}
```

---

## 6. 维护

```bash
# 改了静态资源后重建预缓存清单（会重写 precache-manifest.js）
python3 tools/gen_precache.py

# 改了 sw.js 逻辑后务必改缓存版本号，否则客户端不会更新
#   sw.js 顶部：SHELL_CACHE / TILE_CACHE 的 -v2 → -v3
```

`tools/` 下还有一组基于 CDP 的验证脚本（需要本机 Chrome）：

| 脚本 | 用途 |
| --- | --- |
| `smoke.mjs <url>` | 冒烟：SW 状态、缓存条目数、404 统计、侧栏项数 |
| `diag.mjs <url>` | 诊断：WebGL、画布尺寸、瓦片请求、失败请求 |
| `trace.mjs <url>` | 捕获未捕获异常与 console error 的完整堆栈 |
| `hook.mjs <url> [nosw]` | 挂钩 `createImageBitmap` / `decode`，定位解码失败的图片 |
| `bytes.mjs <url>` | 字节级校验 SW 代理的 Range 响应是否与直连一致 |
| `pair.mjs <url>` | SW 开/关 双跑配对截图，用于像素对照 |
| `offline.mjs <url>` | 在线装 SW → 切离线 → 重载，验证离线可用性 |
| `shot.mjs <url> <out.png>` | 单张截图 |
| `gen_precache.py` | 生成 `precache-manifest.js` |
| `make_icons.py` | 由 `images/logo.png` 生成 PWA 图标 |

---

## 7. 已知限制

- 图标由 `images/logo.png` 缩放到 62% 居中、`#121212` 深底生成，留白满足 maskable 安全区。
- 底图瓦片来自第三方 CDN `map-tiles.b-cdn.net`，**不在本地**。首次浏览某个区域需要联网；缓存过的区域可离线查看（上限 1500 段，约等于若干屏视野）。
- 站点内置的 Google AdSense / Analytics 仍在 `index.html` 中；standalone 模式下侧栏广告位已隐藏，但第三方脚本仍会尝试联网（离线时静默失败，不影响使用）。
- 夜间地图（`night.pmtiles`）与部分按需加载的数据集（野生动物 204 个 JSON，约 11 MB）未纳入预缓存，首次切换时需联网。

## 侧边栏「全部隐藏 / 全部显示」状态同步补丁

原站存在两处逻辑缺陷（在 1440×900 与 393×852 双尺寸实测确认，并用源站线上版本对照复现）：

1. **视觉不同步**：点「全部隐藏」后子项能正确加删除线并置灰，但分组标题行
   （`.category-accordion-header`）仍保留 `.active` 类，不置灰、无删除线。
   根因是打包代码里标题的 `active` 由「存在隐藏项」推导（语义写反），
   且 CSS `.category-accordion-header{text-decoration:none}` 覆盖了父级的删除线。
2. **点击语义反转**：源码 `const c = () => s.some(k => !visible(k)); const l = () => onToggle(s, !c())`
   —— 取反再取反，导致「全部隐藏后点标题」算出的目标仍是关闭，
   该分组被永久锁死，只能逐个点亮子项才能恢复。

修复方式：**不修改打包产物** `assets/index-DjspRDzV.js`，新增独立补丁 `pwa-sidebar-sync.js`
（已在 `index.html` 以 `defer` 引入，并已收入预缓存清单）：

| 层 | 做法 |
| --- | --- |
| A. 视觉同步 | 以 DOM 中真实存在的 `.active` 为唯一事实来源，反推每个标题行状态：0 个叶子可见 → 加 `pwa-group-off`（置灰 + 删除线 + `aria-pressed=false`）；≥1 个可见 → 恢复正常。用 `MutationObserver` 监听 `#sidebar` 的 `childList` + `class` 变化（30ms 节流），跟随站点任何重渲染。 |
| B. 点击语义 | 在 `document` 上以 **capture** 阶段拦标题行点击（点右侧折叠箭头 `.category-caret-button` 时放行），按「有隐藏项 → 全开；全开 → 全关」遍历直属叶子项调用 `leaf.click()`，复用站点原有的 `onCategoryToggle → markerService.updateCategoryVisibility` 链路，**图层数据真的变**，不是只改 CSS。 |
| C. 视觉补齐 | 注入 `#pwa-sidebar-sync-style`，给 `.category-accordion-header.pwa-group-off` 补 `opacity:.5 / color:#999 / text-decoration:line-through !important`，观感与单个分类隐藏时一致。 |

**保留的站点原有行为**：`missions`（任务）与 `easter_eggs`（彩蛋）分组被源码
`Hu = new Set(['easter_eggs','missions'])` 显式排除在批量切换之外，
所以「全部隐藏」后它们仍然可见（线上原站同样如此），不属缺陷。

验证覆盖 7 个阶段、全部通过（无控制台异常）：全部隐藏 → 点亮单项 → 缩放 → 平移 → 再点亮第二项
→ 关掉所有子项 → 全部显示。缩放与平移之后标题状态不漂移。

## 侧边栏补丁（PWA 增强，可选但建议保留）

| 文件 | 作用 |
| --- | --- |
| `pwa-sidebar-sync.js` | 通用分类：让分组标题行与叶子项状态严格同步（全部隐藏 / 单点恢复都不再漂移） |
| `pwa-sections.js` | 多级分区：把「设置 / 自定义 / 导入导出 / 调试」改成可折叠面板；打通彩蛋 / 载具 / 野生动物三个多级分类的**独立多选**（每个子项各自开关，状态互不覆盖）；移除侧栏底部广告占位与多余横线，侧栏高度随 `100dvh` 自适应 |

`pwa-sections.js` 依赖 `assets/index-DjspRDzV.js` 末尾注入的两行：

```js
(window.__gtaApp = new NIe()).start();
window.__gtaAppInternals = { Wl, Jl, Iu, B9, M9, F9, zu, Bu, Gu, Xl, hIe, I9, K, ja };
```

**如果重新抓取或更换站点版本，这两行会被覆盖**，届时 `pwa-sections.js` 会静默降级（只保留纯 DOM 视觉同步）。重新注入方法：在 bundle 里找唯一一处 `new NIe().start()` / `export{`，按上面两行替换。

### 多选语义（v8 起）

- **彩蛋 / 野生动物：完全独立多选。** 每个子项各自一个布尔状态，点一个只切它自己，不会关掉同分类其他项，连着点会依次点亮并在地图上叠加显示。
- 彩蛋的多选状态记录在 `pwa-sections.js` 的 `easterLeafOn`（`Map<markerKey, boolean>`）；地图侧通过 `updateCategoryVisibility` 逐分类开关 + `visibility.hideIds` 精确屏蔽未选中的 marker，缩放 / 平移后由 `map.on('idle'|'moveend')` 重放。
- 野生动物因为站点自身只有单选（`SFe.selectSpecies` 用的是单个 `selection` 字符串），补丁改为自建两个图层 `pwa-wildlife-heat` / `pwa-wildlife-points`，把所有已选物种的 `positions` 合并成一份 `FeatureCollection` 直接 `setData`，从而绕开站点单选限制。
- **载具：多选（站点原生就是多选，未被改动）**，补丁只负责让大类 `<summary>` 的置灰 / 删除线与实际开关状态同步。

### 彩蛋点击定位（v9 起）

点亮某个彩蛋子项时，补丁会调用站点自己的 `markerService.selectSearchResult(markerKey)`：

- **坐标来源**：`Jl.create(category, marker).geometry.coordinates`（站点内部把原生游戏坐标经 `I9()` 换算成 lngLat 的同一函数）。
- **缩放级别**：`Math.min(map.getMaxZoom(), Math.max(map.getZoom(), 11))` —— 与站点其它定位跳转完全一致，不会因为当前已在近景而缩小。
- **弹窗**：站点链路内部会调 `openDetails(feature, lngLat)`，自动展开详情卡片。
- **副作用处理**：`selectSearchResult` 内部会 `clearSpiderfy()` → `clearHiddenIds()`，会清掉彩蛋多选用的 marker 级隐藏集合；补丁因此在调用后 `setTimeout(applyEasterMapOnly, 0)` 与 `420` 两次重放，保证其它未选中彩蛋仍然隐藏。
- **取消选中不跳转**：只有从「关」变「开」时才触发定位。

### 汉化（v9 起）

`locales/zh-Hans.json` 已补齐彩蛋区的全部显示文本（`base.<key>.name` / `.menu_name` / `.desc`），并按 Rockstar 官方中文译名统一了地区与人名：

| 英文 | 采用译名 |
|---|---|
| Leonida | 雷奥奈达 |
| Vice City | 罪恶城（不用「罪恶都市」） |
| Vice-Dale County | 罪恶戴尔县 |
| Leonida Keys | 雷奥奈达群岛 |
| Grassrivers | 草河区 |
| Port Gellhorn | 盖尔霍恩港 |
| Ambrosia | 安布罗西亚 |
| Mount Kalaga | 卡拉加山 |
| Hamlet | 哈姆雷特（原文件里「哈姆莱特」已统一） |
| Gloriana Key | 格洛里亚纳礁 |
| Key Lento | 兰托礁岛 |
| Riquezas Keys | 里奎萨斯礁 |
| Crosstown | 克罗斯敦 |
| Surfside Drive | 瑟夫赛德大道 |
| Badger R&D Tower | 巴杰研发大楼 |
| Jason / Lucia | 杰森 / 露西亚 |

### 交互约定

- 彩蛋大类标题：**点击 = 展开 / 折叠子菜单**（与原站一致）；`Alt + 点击` = 整类开 / 关。
- 载具大类（`<summary>`）：点击 = 原生的 `<details>` 展开 / 折叠；`Alt + 点击` = 整类开 / 关。
- 野生动物：补丁同样改为多选，点一个只切它自己；地图侧由自建双图层叠加显示所有已选物种。
- 「全部隐藏」清空三类；「全部显示」恢复彩蛋整组（与站点默认一致），载具与野生动物保持站点原本的默认关闭态。

---

## 7. 部署到 Synology NAS（Web Station）

本项目已实测部署在 `192.168.3.251`（DSM 自带 nginx + Web Station），站点根目录 `/volume1/web/gtavi`。

### 一次性准备

```bash
# 免密登录（把本机公钥装到 NAS）
ssh admin@192.168.3.251 'mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys' < ~/.ssh/dsh_pve.pub

# ~/.ssh/config 加别名
cat >> ~/.ssh/config <<'EOF'
Host nas
    HostName 192.168.3.251
    User admin
    Port 22
    IdentityFile ~/.ssh/dsh_pve
EOF
```

### 日常更新（一条命令）

```bash
cd gtavimap-pwa
./deploy-nas.sh
```

脚本做的事：打包（排除 `tools/`、原始备份、55 MB 的 glb）→ 在本机起 `:8081` 分发 →
NAS 用 `wget` 拉包解到 `/volume1/web/gtavi` → 补齐 `tiles/native-3d-v3/` 三个文件 → 逐项校验返回码。

> NAS 的 sftp 子系统不可用，所以走 `wget` 拉取而不是 `scp`/`sftp`。

### 访问地址

| 地址 | PWA | 说明 |
| --- | --- | --- |
| `http://192.168.3.251/gtavi/` | ❌ | 能浏览、能看 3D，但**不是安全上下文**（`isSecureContext:false`、`navigator.serviceWorker` 不存在），无法安装、无离线 |
| `https://192.168.3.251/gtavi/` | ✅ | 自签证书，浏览器需先手动信任一次；之后 SW 正常注册（实测 `active: activated`） |
| `https://rwj-220.direct.quickconnect.to/gtavi/` | ✅ | NAS 上已签发的 Let's Encrypt 证书（CN 就是这个域名），内网需让该域名解析到 `192.168.3.251` |

**为什么必须 HTTPS**：Service Worker 只在安全上下文（HTTPS 或 `localhost`）可用。
`http://192.168.x.x` 属于「private network」但**不在** Chrome/Safari 的安全上下文白名单里，所以 SW 直接不可用 —— 这不是配置问题。

### 内网用域名访问（推荐，证书有效）

在路由器/AdGuard/Pi-hole 里加一条 A 记录，或在客户端 hosts 里写：

```
192.168.3.251  rwj-220.direct.quickconnect.to
```

这样 `https://rwj-220.direct.quickconnect.to/gtavi/` 证书校验通过，安装「添加到主屏幕」不会有警告。
注意：该域名在公网 DNS 里指向运营商出口 IP（`113.94.17.246`），内网直连会因为 NAT 回环而超时，所以上面这条本地解析是必需的。

### NAS 侧注意

- Web Station / DSM 自带的 nginx 已监听 `80`/`443` 并托管 `/volume1/web`，**不需要额外装 nginx 或 Docker**。
- `/volume1/web/gtavi` 权限为 `drwxrwxrwx admin:users`，Web Station 的 `http` 用户可读。
- `sw.js` 由 nginx 直接返回，带 `ETag` 但无强制 `Cache-Control`；`index.html` 里注册 SW 时用了 `updateViaCache: 'none'`，所以升级 SW 无需手动清缓存。
- 3D 的 `geometry.glb`（55 MB）由 nginx 原生支持 `Accept-Ranges: bytes`（实测 206 生效），但本项目让 SW 完全跳过它，走浏览器 HTTP 缓存。

