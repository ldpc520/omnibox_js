# OmniBox 爬虫脚本开发规范（长期遵守）

> 适用：为 OmniBox 编写 / 维护 `type=js` 的影视爬虫脚本（omnibox_sdk + spider_runner）。
> 来源：2027-01-01 为 4kvms.net 开发脚本的实战结论，含对生产实例 `8.138.169.14:10006` 的实测。
> 配套：官方脚本规范仓库 `OmniBox-Spider-Skills/`（本工作区已 clone）。

---

## 0. 一句话原则

**先能跑，再能搜，最后才好看。** 五方法（home/category/search/detail/play）全部跑通、注释标志（flags）验证正确，才算交付；本地语法通过只是最低标准。

---

## 1. 脚本骨架与注释标志

### 1.1 文件格式
- 必须是 CommonJS：`const OmniBox = require("omnibox_sdk");`、`const runner = require("spider_runner");`
- 结尾：`module.exports = { home, category, detail, search, play };` + `runner.run(module.exports);`
- UTF-8 无 BOM；注释属性写在脚本**前 50 行**内，行首 `//`
- 版本号每次改动递增（`@version` x.y.z），`@downloadURL` 指向仓库内实际路径，放错路径要同步改

### 1.2 注解写法（重点，踩过坑）
| 写法 | 实例解析出的 `isSearchable` | 备注 |
|---|---|---|
| `// @indexs: 1` 或 `// @indexs=1` | 1 | **推荐写法**（官方文档同样列出带冒号形式） |
| `// @indexs 1`（空格） | 0 | 官方文档示例写法，但在该实例上反了，**不要用** |
| `// @indexs 0`（空格） | 1 | 反的，**不要用** |
| `// @indexs: 0` | 0 | 要显式关闭时用这个 |
| 不写 `@indexs` 行 | 保持原值 | 上传脚本不会改动该标志 |
| `@push 1` / `@push 0`（空格） | 正常 | push 不受此问题影响 |

**硬规则：**
1. 一律写 `// @indexs: 1`（可搜索采集源）或 `// @indexs: 0`（不参与搜索），禁止用空格写法。
2. **保存脚本会触发后端重新解析注解并回写 flags**。所以每次 `PUT .../script` 之后，必须重新 `GET /api/spider-source/{id}` 复查 `isSearchable` / `isPrefix` 等字段（见 §5）。
3. 换了 OmniBox 版本或新实例 → 用临时探针源重测一次注解解析（套路见 §5.5），不要凭记忆。

### 1.3 源类型与 isSearchable 的匹配规则（重要）
| 源类型 | 具备方法 | isSearchable | 原因 |
|---|---|---|---|
| 采集型 | home/category/search/detail/play | **1** | 参与首页聚合搜索，条目点进详情/播放 |
| 导航型 | 只有 home/category（条目带 `search: true`） | **0** | 条目点击跳全局 `/search?q=标题`；置 1 后聚合搜索会报“search 方法未实现”，条目点击改跳 `/spider-play` 也会报错 |

**硬规则：导航型源永远不要设 isSearchable=1。** 判断方法：看脚本 `module.exports` 里有没有 `search` / `detail` / `play`。

---

## 2. 五个方法的入参与返回（契约）

统一：每个方法包 `try/catch`，**失败返回空结构 + 打 error 日志，不要抛异常**；日志统一前缀 `[脚本短名]`，入口打一行关键入参便于排障。

### 2.1 `home(params, context)`
```js
return {
    class: [{ type_id: "1", type_name: "电影" }, ...],  // 分类，type_id 与 category 入参对应
    filters: { "1": [ { key: "areas", name: "地区", value: [{n:"全部",v:""}, ...] } ] }, // 可选
    list: [ { vod_id, vod_name, vod_pic, vod_remarks, vod_year, vod_douban_score, type_id, type_name } ]
};
```

### 2.2 `category(params, context)`
- 入参：`categoryId`（兼容 `typeId` / `type_id`）、`page`（从 1 起）、`filters`（对象，key 与 filters 里一致）
- 返回：`{ page, pagecount, total, list: [ ...卡片项 ] }`
- 列表项建议补齐 `type_id` / `type_name`，空值也保留字段

### 2.3 `search(params, context)`
- 入参 `keyword`，**必须做容错**（详见 §3）
- 返回：`{ page, pagecount, total, list: [...] }`
- 站点搜索若只返回前 N 条（如 4kvms 只给 20 条），`pagecount=1`，不要硬造分页

### 2.4 `detail(params, context)`
- 入参：`videoId`（可以是 slug，也可以是 `/play/xxx` 之类 URL，脚本内自行提取）
- 返回：`{ list: [ vodDetail ] }`，找不到时 `{ list: [] }`
- `vodDetail` 关键字段：`vod_id`、`vod_name`、`vod_pic`、`vod_year`、`vod_area`、`vod_actor`、`vod_director`、`vod_content`、`vod_remarks`、`vod_douban_score`、`vod_play_sources: [{ name, episodes: [{ name, playId }] }]`
- 多线路时每集 `playId` 必须能唯一定位线路+集（4kvms 用 `dataid|slug`，详见示例文件 `4kvms.js`）

### 2.5 `play(params, context)`
- 入参：`playId`、`flag`
- 返回：`{ urls: [{ name, url }], flag, header, parse: 0 }`
- 直链用 `parse: 0`；需要播放器二次解析才用其他值
- 失败返回 `{ urls: [], flag, header, parse: 0 }`
- web 端不保证消费 `header`，尽量在 `play()` 内解出**最终可播直链**；确实需要 Referer/UA 时同时给出 header 并考虑代理
- **每个源都必须按 §4.1 判定播放地址是否绑定服务器 IP**；若绑定，直接在 `play()` 内把 `urls[].url` 改写为 OmniBox 反代地址，不能只靠返回 `header`（那只救网页端，TVBox 仍 403）
- 不要假设 `playId` 一定是字符串，先 `String(params.playId || "")`；复杂参数在 `detail` 用 `encodeURIComponent`，`play` 里解码

---

## 3. search 入参容错规则（首页搜索无结果的头号原因）

首页搜索由宿主拼装入参，调试页是手填，二者可能不同。所以 `search()` 入口必须：

1. `params` 可能是 JSON 字符串 → 先尝试 `JSON.parse`
2. 关键词字段兼容：`keyword`、`wd`、`kw`、`q`、`word`、`query`、`key`、`name`、`searchWord`，按序取第一个非空
3. 已经 URL 编码过的关键词（含 `%XX`）或双重编码 → 自动解码（最多 2 次），解码失败保留原值
4. `trim()`；空关键词直接返回空结构
5. 入口打日志：`[x] [search] 入参={"..."} from=web`，用来区分“宿主没传对参数”和“站点没响应”

---

## 4. 代码实现约定

- 统一常量：`SITE_HOST` 用环境变量可覆盖（如 `FOURKVMS_HOST`），去掉末尾 `/`；统一 `UA`、`Referer`
- 网络请求统一封装：`fetchText/fetchHtml(url, {headers})`，带超时；非 2xx 或空响应明确报错
- 缓存：内存 `Map` 或 `OmniBox.getCache/setCache`；**列表类 300s、详情 600s、搜索 120s**；**短期 token（如 userlink）不能缓存，play 时实时取**
- 重定向：`OmniBox.request` **不会自动跟随 3xx**。遇到 301/302/303/307/308 要自己按 `Location` 跳转（最多 3~4 跳，保留原请求头并透传 `Set-Cookie`）；站点 WAF 常用 307 做一次验证再跳回原地址，不跟随就只能拿到空 body
- 并发：`detail` 不要无上限 `Promise.all`，默认限并发（≤4）
- 变量可重新赋值用 `let`，不要误用 `const`（`playSources`、`vodName` 这类）
- 不改动与本次目标无关的代码；改完对照 `git diff`/副本确认只动了该动的地方

### 4.1 播放地址 IP 绑定与 TVBox 直连反代（通用硬规则）

**症状**：网页端能播，TVBox 等直连客户端 403。根因是上游播放地址带时效 `auth_key`/token，只认「调用播放接口的 IP」（OmniBox 服务器出口 IP）。网页前端见 `play()` 返回非空 `header` 会自动套 `/api/spider-source/proxy-play` 由服务端代拉；TVBox 不会，用客户端自己的 IP 拉 m3u8/ts 就被拒。key 由后端签出，客户端无法用自己的 IP 重签，所以只能让播放请求从服务器出口发出。

**判定流程（每个新源/每次播放接口改动都必须做，不要凭猜）**：

1. 在生产源执行 `play()` 拿到真实 m3u8 地址
2. 用**本机（非服务器 IP）**模拟 TVBox 直拉，不带 Referer：
   `curl -s -o /dev/null -w "%{http_code} %{content_type}\n" -A "okhttp/3.15" "<m3u8>"`；再从 m3u8 中取首个分片同样直拉
3. m3u8 与首分片均 200 → **不要套反代**（例：4KVMS 上游 `oss.douyinbit.com` + `sns-open-qc.xhscdn.com`，直连 200）。套反代只会多耗服务器带宽并增加 m3u8 重写失败风险
4. 任一返回 403/401/非 m3u8 内容 → 按下面模板改写 `play()` 的 `urls[].url`

**改写模板**（新脚本直接复制，`X_` 换成站点前缀）：

```js
const PROXY_PATH = "/api/spider-source/proxy-play";
const PROXY_BASE = (process.env.X_PROXY_BASE || "").replace(/\/+$/, ""); // 兜底 base
const DIRECT_PLAY = process.env.X_DIRECT_PLAY === "1";                 // 回滚开关

/**
 * 上游 m3u8 的 auth_key 绑定 OmniBox 服务器出口 IP，直连客户端 403；
 * 改由服务端反代代拉，反代会把 m3u8 内分片也重写为代理地址。
 */
function toProxyPlayUrl(url, context) {
    const text = String(url || "");
    if (DIRECT_PLAY || !text) return text;
    if (text.includes(PROXY_PATH)) return text; // 防止二次包装
    const base = ((context && context.baseURL) || PROXY_BASE).replace(/\/+$/, "");
    return base ? `${base}${PROXY_PATH}?url=${encodeURIComponent(text)}` : text;
}
// play() 内 urls 映射：url: toProxyPlayUrl(String(x.url), context)
// 原来的 header 保留即可，发给反代地址无害
```

**实测事实（2027-01-01，实例 `8.138.169.14:10006`）**：

- `context.baseURL` = `http://8.138.169.14:10006`，与 `from`（web/tvbox）无关；`context` 仅含 `baseURL / from / headers / sourceId`
- `/api/spider-source/proxy-play?url=<encoded>` **无需鉴权**；返回 m3u8 时内部分片会被自动重写为 `/api/spider-source/proxy-play?url=...`，因此分片同样走服务器出口
- 网页播放器检测 URL 已含 `proxy-play` 会原样使用、不二次包装，所以统一返回反代地址对 web 与 TVBox 都成立
- 副作用：该接口等价于开放反代（可代拉任意 URL），注意公网暴露面；若用 Nginx 限制目标域名，别把合法上游或 `url` 参数误拦

**验收**：改写后重跑 §5.3，并用本机以 `okhttp/3.15`、无 Referer 拉反代 m3u8 和其中首分片，两者都 200 才算通过。

---

## 5. 测试与验收流程（每次交付必须走完）

### 5.1 语法检查
`node --check 4kvms.js`（或对应文件），必须通过。

### 5.2 本地 mock 单测（不依赖 OmniBox 服务）
在临时目录建 mock：`omnibox_sdk`（`request` 用 fetch 实现、`log`、`getCache/setCache/deleteCache`）、`spider_runner`（`run` 存 handlers），然后：
```js
const spider = require('./4kvms.js');
await spider.home({}, {from:'web'});
await spider.category({categoryId:'2', page:1, filters:{areas:'5', sort_by:'hits'}}, {from:'web'});
await spider.search({keyword:'爱', page:1}, {from:'web'});
await spider.detail({videoId:'cgzobzuhl'}, {from:'web'});
await spider.play({playId:'815|cgzobzuhl', flag:'play'}, {from:'web'});
```
注意：Windows 上 Git Bash 的 `/tmp` 是真路径 `C:\Users\Administrator\AppData\Local\Temp`，node 用 `file://` import 时要写盘符绝对路径。

### 5.3 生产源上真机验证（优先用 execute，而非只看页面）
```bash
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"method":"search","params":{"keyword":"爱","page":1}}' \
  "http://<host>/api/spider-source/<id>/execute"
```
五个方法逐一点过，确认 home 有 class/list、search 有结果、category 有分页、detail 有 play_sources、play 有 m3u8 url；再按 §4.1 判定 m3u8/首分片能否本地直连，必要时套反代并复测。

### 5.4 上传后复查 flags
上传脚本后必须 `GET /api/spider-source/<id>` 复查 `isActive` / `isHomeNav` / `isSearchable` / `isPush`；再查可搜索源列表：
`GET /api/spider-source?page=1&size=1000&isActive=1&isSearchable=1`，确认目标源在列。

### 5.5 注解解析探针（换版本/新实例时）
建一个临时源（`isActive:0`）→ `PUT .../script` 上传不同写法的小脚本 → 每次 `GET` 看 `isSearchable` 变化 → 测完 `DELETE` 临时源。
**任何临时测试源用完必须删除，不留垃圾数据。**

### 5.6 上传前 diff
`GET /api/spider-source/<id>/script` 取线上脚本，与本地 diff，确认基线一致再上传，避免覆盖别人改过的内容。

---

## 6. OmniBox 实例 API 速查（curl 用，密码不入文档）

| 用途 | 方法与路径 | 说明 |
|---|---|---|
| 登录 | `POST /api/auth/login` body `{"password":"..."}` | 取 `data.token`，放 `Authorization: Bearer <token>`（前端存 localStorage `auth_token`） |
| 源列表 | `GET /api/spider-source?page=1&size=1000[&isActive=1][&isSearchable=1]` | 查 flags / 找 id |
| 源详情 | `GET /api/spider-source/{id}` | 复查 flags |
| 改属性 | `PUT /api/spider-source/{id}` body 含 `name,type,language,tags,remark,isActive,isHomeNav,isPushSite,priority,isSearchable` | 启停、改可搜索 |
| 取脚本 | `GET /api/spider-source/{id}/script` | 返回 `data.content` |
| 存脚本 | `PUT /api/spider-source/{id}/script` body `{"content":"..."}` | **会重新解析注解并回写 flags** |
| 执行方法 | `POST /api/spider-source/{id}/execute` body `{"method":"...","params":{...}}` | 等同于调试页 |
| 新建/删除 | `POST /api/spider-source` / `DELETE /api/spider-source/{id}` | 仅临时探针用，用完删 |

中文 body 一律写到 JSON 文件再用 `curl --data-binary @file`，避免 shell 编码问题。

---

## 7. 接入新站点的通用流程

1. **判类型**：看 HTML/接口是 MacCMS 还是自定义前台 → 决定通用解析还是单独逆向
2. **摸接口**：首页、分类列表、搜索、详情/选集、播放接口逐个用过 curl 复现（带 UA/Referer），记下分页参数与总数文案
3. **找签名**：遇到加密参数，先下载并运行站点前端 JS/WASM 复现调用（node 直接 import glue + wasm 即可），确认参数含义后再**用纯 JS/Node 原生模块还原**（不要依赖 wasm 跑在脚本里）
4. **写脚本**：按 §2 契约实现五方法，播放地址按 §4.1 判定是否套服务端反代
5. **测试**：§5 全流程
6. **交付说明**：文件路径、版本号变化、语法检查、改了点什么、实测结果表、环境变量、注意事项

---

## 8. 案例附录：4kvms.net（可直接参考的实现）

- 站点：自定义 HTML 前台（非 MacCMS）。列表 `/filter?classify=1..4&areas=&types=&years=&tags=&sort_by=&order=desc&page=N`；搜索 `/search?q=`（只返回前 20 条）；详情 `/play/{slug}`（含 `dataid`、`userlink`、`handleEpisodeClick(href, dataid, line, ep)`）
- 播放接口：`/video/play?p={dataid}&v={slug}&q=1080&s=&t=&k=`
  - `s = HMAC-SHA256(key=slug, msg="${dataid}:${t}:${slug}").hex.slice(0,32)`，`t = Date.now()`
  - `k = base64(userlink 字节逐位 XOR 循环密钥 "nbmovie2024secretkey")`；`userlink` 从每次 `/play/{slug}` 页面实时取，短期有效，**不能缓存**
  - 签名逻辑从站点 WASM 里逆出来，脚本用 `require("crypto")` 的 `createHmac` 纯 JS 实现，不依赖 WASM
- 实现文件：`C:\Users\Administrator\Desktop\work\4kvms.js`（v1.0.1，`// @indexs: 1`）
- 线上源 id：4KVMS `2138886385757589504`；豆瓣推荐 `2138826626811564032`（导航型，isActive=1、isSearchable=0）

---

## 9. 案例附录：jiabaide.cn（API 签名 + WAF 307 + 播放地址 IP 绑定）

- 站点：Next.js 前台，数据全在 `/api/mw-movie/anonymous/*` 的 JSON 接口（App Router RSC 页面里也能看到同份数据）；播放页 `/vod/play/{vodId}/sid/{nid}`，分类页 `/vod/show/id/{type1}`
- **接口签名**（所有 `/api/mw-movie/*` 都要带）：
  - 头：`sign`、`t`（毫秒时间戳）、`deviceId`（uuid）、`authorization`（未登录为空）、`client-type: 1`
  - 算法：`x = 非空参数按键名排序的 "k=v" 用 & 连接`（GET 的 params；无参数为空串） → `raw = x ? x+"&key="+SIGN_KEY+"&t="+t : "key="+SIGN_KEY+"&t="+t` → `sign = SHA1(hex(MD5(raw)))`，`SIGN_KEY = cb808529bae6b6be45ecfab29a4889bc`
- **WAF 307**：机房 IP 首次请求会 307 → `/GE/CC/VALIDATOR?key=...&url=...` → 再 307 回原地址，必须手动跟随（见 §4）；本地家宽 IP 直接 200
- **关键接口**（前缀 `https://www.jiabaide.cn/api/mw-movie`）：
  - 分类：`/anonymous/get/filer/type`（一级分类）；`/anonymous/v1/get/filer/list`（各分类的 typeList/plotList/districtList/yearList/languageList）
  - 列表：`/anonymous/video/list?type1=&type=&v_class=&area=&year=&lang=&sort=&pageNum=&pageSize=`；`area/year/lang/v_class` 传**文本**（如 中国大陆/2026/国语/古装），`type` 传子类型数字 id，电影（type1=1）不认 `type` 只认 `v_class`，`sort`：1最近更新(电影为上映时间) 2添加时间 3人气 4评分，`sortBy=1` 降序/`2` 升序
  - 搜索：`/anonymous/video/searchByWordPageable?keyword=&pageNum=&pageSize=`（返回扁平分页）
  - 详情：`/anonymous/video/detail?id=`（`episodeList[].nid` 是每集 id）
  - 播放：`/anonymous/v2/video/episode/url?clientType=1&id={vodId}&nid={nid}` → `list[].url` 多个清晰度（蓝光/高清/标清）
  - 首页：`/anonymous/v1/home/all/list?clientType=1&pageNum=1`（`homeNewMoviePageData`、`newestTvPageData`、`newestVarietyPageData`、`newestCartoonPageData`、`newestShortTvPageData` 等模块）
- **播放地址 IP 绑定**：`episode/url` 返回的 m3u8 `auth_key` 绑定服务器出口 IP，直连 403。按 **§4.1** 通用模板在 `play()` 内改写为 proxy-play 反代地址（v1.0.1 已实施；站点专属环境变量 `JIABAIDE_PROXY_BASE` 兜底、`JIABAIDE_DIRECT_PLAY=1` 关闭）。实测 TVBox 只带普通 UA 无 Referer 拉 m3u8 200（250431 字节）、ts 200（630740 字节）
- 实现文件：`C:\Users\Administrator\Desktop\work\jiabaide.js`（v1.0.1，`// @indexs: 1`），线上源「金牌影院」id `2138895119468728320`（isActive=1、isSearchable=1、isHomeNav=0）


---

## 10. 案例附录：dushe1.app（毒舌电影，搜索令牌 + 302 地址归一）

- 站点：自定义 HTML 前台（非 MacCMS），**默认 curl UA 直接 403**，所有请求必须带浏览器 `User-Agent` + `Referer: https://www.dushe1.app/`。
- 频道：`1 电影 / 2 连续剧 / 3 动漫 / 4 综艺纪录 / 6 短剧`。
  - 频道首页：`/channel/{id}.html`（48 条，无分页）；分页列表：`/show/{id}-----3-{page}.html`（18 条/页，`3` 为排序值，末段为页码；有 `page-item-next` 表示还有下一页）
  - 搜索：`/search?k=<keyword>&page=<n>&t=<token>`（18 条/页，页面显示「找到 N 部影片」得总数）
  - 详情：`/detail/{vodId}.html`；线路/选集全部内联在页面里，`.source-item` 与 `.episode-list` 按 index 一一对应，选集链接 `/play/{vodId}-{sid}-{eid}.html`
  - 播放：`/play/{vodId}-{sid}-{eid}.html` 内联 `playSource = { src: "...", type: "application/x-mpegURL" }`，带时效 `sign/timestamp`，实时取不缓存；极少数线路 `src: ""`（如 4K 线 35），返回空 urls 提示换线
- **搜索令牌 `t`（本站点最大坑）**：不带 `t` 或 `t` 无效时搜索页返回「找到 0 部影片」，`t` 格式非法（如 `123`）直接 403。令牌是 16 字节 base64 密文，与关键词/页码无关、有时效；从首页 `/` 的热词链接 `/search?k=...&amp;t=<t>` 提取并缓存 300s，搜索结果为空时强制刷新首页令牌重试一次即可，无需逆向 RSA/AES。
- **播放地址 302 归一（按 §4.1 判定后的站点特例）**：m3u8 上游无 IP 绑定，TVBox 不带 Referer 直连 m3u8/ts 均 200，**不要套 proxy-play**；但多数 m3u8 首请求会 302 到另一 IP/端口（如 `64.112.77.77:21301` → `64.112.77.76:11301`），而 m3u8 内 ts 是相对路径，直接把 302 前地址交给部分 TVBox 会把分片解析到错误节点（返回 3 字节 `OK`）。因此 `play()` 内先用 `OmniBox.request` 手动跟随一次 3xx，返回**最终地址**；`header` 保持 `{}` 避免网页端对带跳转上游重复套代理。
- 卡片解析：`parseCards()` 通用匹配 `<a href="/detail/{id}.html" class="v-item|search-result-item|carousel-item">`，封面取非占位的 `data-original`，标题过滤 `display:none` 的 SEO 隐藏标题，备注取 `v-item-bottom` / `carousel-item-tags`。
- 实现文件：`C:/Users/Administrator/Desktop/work/dushe1.js`（v1.0.1，`// @indexs: 1`），线上源「毒舌电影」id `2138902444820664320`（isActive=1、isSearchable=1、isHomeNav=0）。
- 生产实测：home 5 分类/60 条、category 第 2 页 18 条、search「甄嬛传」total 90/pagecount 5/18 条、detail 8 线路首线 79 集、play m3u8 200（12544 字节）+ 首分片 200（1216736 字节）。
---

## 11. 案例附录：4kcz.com 厂长资源（WordPress 自定义主题 + 雷池 TLS 指纹拦截）

- 站点：WordPress 自定义主题（mibt），雷池 SafeLine WAF。首页/分类：`/`、`/{slug}`、`/{slug}/page/N`（25 条/页，末页号取 `.pagenavi_txt`）；搜索：`/nimasile?q=&f=_all&p=N`（20 条/页，总数取「搜索结果：N 条」）；详情：`/movie/{id}.html`（`.moviedteail_list` 详情 + `.paly_list_btn` 选集，playId 为 base64）；播放：`/v_play/{playId}.html` → iframe `py.php?code=cs&if=1&url=...` → 页内 `const mysvg='...'` 即真实直链。

- **雷池按 TLS 指纹（JA3）拦截 Node/Go 默认客户端（本案例核心，通用解可整体复用）**：OmniBox.request、Node fetch、改 okhttp UA 全部 403 静态拦截页（无 JS 挑战，FlareSolverr 无效），curl 因 TLS 指纹同样被拦。**解法**：`require("https")` 直连 + Chrome 密码套件串（`TLS_AES_128_GCM_SHA256:TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:ECDHE-ECDSA-AES128-GCM-SHA256:...`）+ `ALPNProtocols:["http/1.1"]`（强制 h2 会报帧解析错）+ `servername`，生产实测 200；失败自动回退 OmniBox.request 兜底。**判"拦 IP 还是拦指纹"**：同一出口 IP 下换客户端/密码套件对比——全 403 是 IP 信誉拦截（只能换出口），仅默认客户端 403 是 JA3（可指纹伪装穿透）。

- **部署链路先问清再下结论**：本实例走 FRP 内网穿透（阿里云只是入口），脚本出站请求实际走家庭宽带出口。曾据"阿里云 IP"误判为机房 IP 被拦，实际是 NAS 上 Node 默认 TLS 指纹被雷池拦——排查网络问题时先确认流量的真实出口路径。

- **不要按文件名/域名判定广告占位源（本次最大误判）**：`bytetos.com` + `name=bgm.mp4` 是正常真片（CDN 存储文件名而已）；站点播放前几秒广告来自 artplayerads.js 前贴插件，与源地址无关。判定片源真伪的唯一可靠方法：**按 mp4 box 结构遍历 moov→mvhd 解析真实时长**，与站点播放器显示时长一致即真片（心诉 2743s=45:43、我们生活在南京 3017s≈50min）。v1.0.0 曾按文件名误杀此类真源，v1.0.2 已移除。

- **裸 `.ts` 单文件网页端必绿屏（宿主限制，非脚本问题）**：OmniBox 内置播放器只有 artplayer+hls.js、无 mpegts.js，浏览器 `<video>` 原生不支持 MPEG-TS；m3u8（含 PNG 伪装 TS 分片——PNG 头 112 字节小于 hls.js 940 字节同步扫描窗口，实测 `syncOffset=120` 能穿透）反而能播。脚本侧无流改写能力（SDK 无托管 m3u8 接口），只能提示换线；TVBox/exo/ijk 客户端可直接播 .ts。

- 实现文件：`C:/Users/Administrator/Desktop/work/4kcz.js`（v1.0.2，`// @indexs: 1`），线上源「厂长资源」id `2138968055974203392`（isActive=1、isSearchable=1、isHomeNav=0），仓库 `ldpc520/omnibox_js` 的 `影视/4kcz.js`。

- 生产实测：home 18 分类/48 条、category 美剧 p1/p2 各 25 条 pagecount=38、search「甄嬛传」3 条、detail 11166 共 76 集、play OBS mp4 直链 GET/Range 206（约 7.5MB/s）；心诉/度华年经时长解析验证均为真片源，用户实播通过。
