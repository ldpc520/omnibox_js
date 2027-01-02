// @name 西瓜影院
// @description 西瓜影院（bzzdyy.com）影视源：MacCMS 接口负责首页/分类/搜索/详情，站内 JL / JL-Z 线路经 hls.xiguadh.com 实时解析为直链 MP4
// @version 1.0.0
// @downloadURL https://github.com/ldpc520/omnibox_js/raw/main/影视/bzzdyy.js
// @indexs: 1

const crypto = require("crypto");
const OmniBox = require("omnibox_sdk");
const runner = require("spider_runner");

// Node 原生 http/https 模块（OmniBox 运行时内置）：可显式设置超时，规避 SDK request 偶发长时间挂起
let NODE_HTTP = null;
try {
    NODE_HTTP = { http: require("http"), https: require("https") };
} catch (_) {
    NODE_HTTP = null;
}

const TAG = "[bzzdyy]";
const SITE_HOST = (process.env.BZZDYY_HOST || "https://www.bzzdyy.com").replace(/\/+$/, "");
const API_URL = `${SITE_HOST}/api.php/provide/vod/`;
const PARSER_HOST = (process.env.BZZDYY_PARSER || "https://hls.xiguadh.com").replace(/\/+$/, "");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const SHOW_PAGE_SIZE = 12;   // 分类页每页 12 条
const SEARCH_PAGE_SIZE = 20; // 接口搜索每页 20 条
const HOME_PAGES = [1, 2, 3]; // 首页取最近 3 页接口数据，过滤出带站内线路的条目
const HOME_LIMIT = 60;

// 播放地址是否套服务端反代：上游直链为 CDN 签名地址（不绑定调用方 IP），默认直连。
// 若实测出现 IP 绑定（TVBox 直连 403/404），把 BZZDYY_PROXY 设为 1 即改为返回 proxy-play 地址。
const PROXY_PATH = "/api/spider-source/proxy-play";
const PROXY_BASE = (process.env.BZZDYY_PROXY_BASE || "").replace(/\/+$/, "");
const USE_PROXY = process.env.BZZDYY_PROXY === "1";
const CACHE_ENABLED = process.env.BZZDYY_CACHE !== "0";

// 只保留站内 JL 线路占比高的分类：综艺/短剧/B站 基本是官方平台外链，过滤后几乎为空
const CLASS_LIST = [
    { type_id: "20", type_name: "电影" },
    { type_id: "37", type_name: "连续剧" },
    { type_id: "43", type_name: "动漫" },
    { type_id: "60", type_name: "海外大片" },
    { type_id: "66", type_name: "纪录片" },
];
const CLASS_NAME = {};
for (const c of CLASS_LIST) CLASS_NAME[c.type_id] = c.type_name;

const SORT_VALUES = [
    { name: "最新", value: "time" },
    { name: "人气", value: "hits" },
    { name: "评分", value: "score" },
];

const memCache = new Map();

function logInfo(message) {
    try {
        OmniBox.log("info", `${TAG} ${message}`);
    } catch (_) {}
}

function logError(message) {
    try {
        OmniBox.log("error", `${TAG} ${message}`);
    } catch (_) {}
}

function safeJson(value) {
    try {
        return JSON.stringify(value);
    } catch (_) {
        return String(value);
    }
}

function hashKey(text) {
    return crypto.createHash("md5").update(String(text)).digest("hex");
}

function cacheGetMem(key) {
    const hit = memCache.get(key);
    if (!hit) return null;
    if (hit.expireAt && hit.expireAt < Date.now()) {
        memCache.delete(key);
        return null;
    }
    return hit.value;
}

async function sdkCacheGet(key) {
    try {
        if (typeof OmniBox.getCache === "function") return await OmniBox.getCache(key);
    } catch (_) {}
    return null;
}

async function sdkCacheSet(key, value, ttl) {
    try {
        if (typeof OmniBox.setCache === "function") await OmniBox.setCache(key, value, ttl);
    } catch (_) {}
}

function decodeEntities(text) {
    return String(text == null ? "" : text)
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
            try { return String.fromCodePoint(parseInt(hex, 16)); } catch (_) { return ""; }
        })
        .replace(/&#(\d+);/g, (_, dec) => {
            try { return String.fromCodePoint(parseInt(dec, 10)); } catch (_) { return ""; }
        })
        .replace(/&nbsp;/gi, " ")
        .replace(/&quot;/gi, '"')
        .replace(/&apos;|&#39;/gi, "'")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&amp;/gi, "&")
        .trim();
}

function stripTags(text) {
    return decodeEntities(String(text || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " "));
}

function normalizePic(url) {
    let pic = decodeEntities(String(url || "").trim());
    if (!pic) return "";
    if (pic.startsWith("//")) pic = `https:${pic}`;
    if (pic.startsWith("/")) pic = `${SITE_HOST}${pic}`;
    return pic;
}

function resolveLocation(location, currentUrl) {
    if (/^https?:\/\//i.test(location)) return location;
    if (location.startsWith("//")) return `https:${location}`;
    try {
        return new URL(location, currentUrl).toString();
    } catch (_) {
        return `${SITE_HOST}${location.startsWith("/") ? location : "/" + location}`;
    }
}

function collectCookie(cookieHeader, res) {
    const headers = (res && res.headers) || {};
    const raw = headers["set-cookie"] || headers["Set-Cookie"] || "";
    if (!raw) return cookieHeader;
    const parts = Array.isArray(raw) ? raw : String(raw).split(/,(?=\s*[^;,=\s]+=)/);
    const jar = {};
    for (const item of cookieHeader ? cookieHeader.split("; ") : []) {
        const idx = item.indexOf("=");
        if (idx > 0) jar[item.slice(0, idx).trim()] = item.slice(idx + 1).trim();
    }
    for (const part of parts) {
        const pair = String(part).split(";")[0].trim();
        const idx = pair.indexOf("=");
        if (idx > 0) jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
    }
    return Object.keys(jar).map((k) => `${k}=${jar[k]}`).join("; ");
}

function defaultHeaders(extra = {}) {
    return {
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        ...extra,
    };
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 单次 HTTP 请求：优先用 Node 原生 http/https（带超时），运行时无该模块时回退 OmniBox.request
 */
function rawRequestOnce(url, options = {}) {
    const method = (options.method || "GET").toUpperCase();
    const headers = options.headers || {};
    if (!NODE_HTTP) {
        return OmniBox.request(url, { method, headers, body: options.body }).then((res) => ({
            statusCode: res ? Number(res.statusCode) : 0,
            headers: (res && res.headers) || {},
            body: res && res.body != null ? String(res.body) : "",
        }));
    }
    return new Promise((resolve, reject) => {
        let target;
        try {
            target = new URL(url);
        } catch (_) {
            reject(new Error(`URL 非法: ${url}`));
            return;
        }
        const isHttps = target.protocol === "https:";
        const mod = isHttps ? NODE_HTTP.https : NODE_HTTP.http;
        const timeout = options.timeout || 12000;
        // 强制短连接：运行时 http 全局 Agent 默认 keep-alive，复用被 Cloudflare 静默关闭的空闲连接会偶发挂起
        if (!headers.Connection && !headers.connection) headers.Connection = "close";
        let settled = false;
        const finish = (fn, arg) => {
            if (settled) return;
            settled = true;
            fn(arg);
        };
        let req;
        try {
            req = mod.request({
                protocol: target.protocol,
                hostname: target.hostname,
                port: target.port || (isHttps ? 443 : 80),
                path: target.pathname + target.search,
                method,
                headers,
                timeout,
            }, (res) => {
                const chunks = [];
                res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))));
                res.on("end", () => finish(resolve, {
                    statusCode: Number(res.statusCode) || 0,
                    headers: res.headers || {},
                    body: Buffer.concat(chunks).toString("utf8"),
                }));
                res.on("error", (e) => finish(reject, new Error(`响应读取失败: ${e && e.message ? e.message : e}`)));
            });
        } catch (e) {
            reject(new Error(`请求创建失败: ${e && e.message ? e.message : e}`));
            return;
        }
        req.on("timeout", () => { req.destroy(new Error(`请求超时 ${timeout}ms`)); });
        req.on("error", (e) => finish(reject, new Error(e && e.message ? e.message : String(e))));
        if (options.body) req.write(options.body);
        req.end();
    });
}

/**
 * 带重试的请求（GET 网络错误/超时默认重试 1 次）
 */
async function httpRequest(url, options = {}) {
    const retries = options.retries == null ? 1 : options.retries;
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            return await rawRequestOnce(url, options);
        } catch (e) {
            lastErr = e;
            if (attempt < retries) {
                logInfo(`[http] ${options.method || "GET"} ${url.slice(0, 90)} 第${attempt + 1}次失败(${e.message})，重试`);
                await sleep(400 + attempt * 400);
            }
        }
    }
    throw lastErr || new Error("请求失败");
}

/**
 * 统一抓取：手动跟随 3xx，透传 Cookie，可选缓存（GET）；非 2xx 抛错
 */
async function fetchText(url, options = {}) {
    const method = (options.method || "GET").toUpperCase();
    const ttl = Number(options.ttl) || 0;
    const tag = options.tag || "page";
    const force = !!options.force;
    const cacheKey = `bzzdyy:${tag}:${hashKey(url)}`;
    const useCache = ttl > 0 && method === "GET" && !force && CACHE_ENABLED;

    if (useCache) {
        const fromMem = cacheGetMem(cacheKey);
        if (typeof fromMem === "string" && fromMem) return fromMem;
        const fromSdk = await sdkCacheGet(cacheKey);
        if (typeof fromSdk === "string" && fromSdk) {
            memCache.set(cacheKey, { value: fromSdk, expireAt: Date.now() + ttl * 1000 });
            return fromSdk;
        }
    }

    let currentUrl = url;
    let cookieHeader = "";
    let res = null;
    const maxHops = options.maxHops == null ? 4 : options.maxHops;
    for (let hop = 0; hop <= maxHops; hop++) {
        const headers = defaultHeaders(options.headers || {});
        if (cookieHeader) headers.Cookie = cookieHeader;
        res = await httpRequest(currentUrl, { method, headers, body: options.body, timeout: options.timeout });
        cookieHeader = collectCookie(cookieHeader, res);
        const status = res ? Number(res.statusCode) : 0;
        const loc = res && res.headers ? (res.headers.location || res.headers.Location || "") : "";
        if (status >= 300 && status < 400 && loc) {
            currentUrl = resolveLocation(String(loc), currentUrl);
            continue;
        }
        break;
    }
    const status = res ? Number(res.statusCode) : 0;
    const body = res && res.body != null ? String(res.body) : "";
    if (!res || status < 200 || status >= 300) {
        throw new Error(`HTTP ${res ? status : "unknown"}: ${body.slice(0, 140)}`);
    }
    if (useCache && body) {
        memCache.set(cacheKey, { value: body, expireAt: Date.now() + ttl * 1000 });
        await sdkCacheSet(cacheKey, body, ttl);
    }
    return body;
}

/**
 * 调站点 MacCMS 采集接口（/api.php/provide/vod/），返回解析后的 JSON
 */
async function apiRequest(query, ttl, tag) {
    const url = `${API_URL}?${query}`;
    const text = await fetchText(url, {
        ttl,
        tag: tag || "api",
        headers: {
            "Accept": "application/json, text/plain, */*",
            "Referer": `${SITE_HOST}/`,
        },
    });
    let data = null;
    try {
        data = JSON.parse(text);
    } catch (_) {
        throw new Error(`接口返回非 JSON: ${text.slice(0, 120)}`);
    }
    if (!data || Number(data.code) !== 1 || !Array.isArray(data.list)) {
        throw new Error(`接口异常 code=${data && data.code} msg=${data && data.msg}`);
    }
    return data;
}

function pickScore(vod) {
    const douban = parseFloat(vod.vod_douban_score || "0");
    if (douban > 0) return douban.toFixed(1);
    const site = parseFloat(vod.vod_score || "0");
    if (site > 0) return site.toFixed(1);
    return "";
}

/**
 * 站内可播线路判定：值是站内令牌（JL-Z.... / JL-R....），不是 http 外链。
 * 官方平台外链（youku/qq/qiyi/bilibili/mgtv）经解析服务大多返回 404 或链接极短时效，不纳入播放线路。
 */
function isTokenPlay(val) {
    const s = String(val == null ? "" : val).trim();
    if (s.length < 6 || s.length > 600) return false;
    if (/^(https?:)?\/\//i.test(s)) return false;
    if (/[\/\s"'<>#?&$]/.test(s)) return false;
    return /^[A-Za-z0-9_\-=+%.]+$/.test(s);
}

/**
 * 把 vod_play_from / vod_play_url 拆成 OmniBox 的 vod_play_sources，只保留可解析的站内线路
 */
function entriesToSources(vod) {
    const froms = String(vod.vod_play_from || "").split("$$$");
    const urlGroups = String(vod.vod_play_url || "").split("$$$");
    const sources = [];
    const total = Math.min(froms.length, urlGroups.length);
    for (let i = 0; i < total; i++) {
        const from = decodeEntities(froms[i]).trim();
        const eps = String(urlGroups[i] || "").split("#");
        const episodes = [];
        for (const ep of eps) {
            const idx = ep.indexOf("$");
            if (idx <= 0) continue;
            const name = decodeEntities(ep.slice(0, idx)).trim();
            const val = ep.slice(idx + 1).trim();
            if (!isTokenPlay(val)) continue;
            episodes.push({ name: name || `第${episodes.length + 1}集`, playId: val });
        }
        if (!episodes.length) continue;
        sources.push({ name: from || `线路${sources.length + 1}`, episodes });
    }
    return sources;
}

function cardOf(vod) {
    return {
        vod_id: String(vod.vod_id),
        vod_name: decodeEntities(vod.vod_name || ""),
        vod_pic: normalizePic(vod.vod_pic || vod.vod_pic_thumb || ""),
        vod_remarks: decodeEntities(vod.vod_remarks || ""),
        vod_year: String(vod.vod_year || ""),
        vod_douban_score: pickScore(vod),
        type_id: String(vod.type_id || ""),
        type_name: decodeEntities(vod.type_name || ""),
    };
}

/**
 * 详情列表 -> 卡片列表（去重 + 只保留带可播线路的条目）
 */
function mapItems(list, onlyPlayable = true) {
    const out = [];
    const seen = new Set();
    for (const vod of list || []) {
        if (!vod || vod.vod_id == null) continue;
        const id = String(vod.vod_id);
        if (seen.has(id)) continue;
        if (onlyPlayable && entriesToSources(vod).length === 0) continue;
        seen.add(id);
        out.push(cardOf(vod));
    }
    return out;
}

function buildFilters() {
    const filters = {};
    for (const c of CLASS_LIST) {
        filters[c.type_id] = [
            { key: "sort", name: "排序", init: "time", value: SORT_VALUES.map((x) => ({ name: x.name, value: x.value })) },
        ];
    }
    return filters;
}

function normalizeFilters(raw) {
    if (!raw) return {};
    if (typeof raw === "string") {
        try {
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === "object" ? parsed : {};
        } catch (_) {
            return {};
        }
    }
    return typeof raw === "object" ? raw : {};
}

function normalizeSort(raw) {
    const s = String(raw || "").trim().toLowerCase();
    return ["time", "hits", "score"].includes(s) ? s : "time";
}

function resolveTypeId(raw) {
    const text = String(raw == null ? "" : raw).trim();
    if (CLASS_NAME[text]) return text;
    for (const c of CLASS_LIST) {
        if (c.type_name === text) return c.type_id;
    }
    if (/^\d+$/.test(text)) return text;
    return "20";
}

function extractShowIds(html) {
    const ids = [];
    const seen = new Set();
    const re = /href="\/index\.php\/vod\/detail\/id\/(\d+)\.html"/gi;
    let m;
    while ((m = re.exec(html))) {
        const id = m[1];
        if (seen.has(id)) continue;
        seen.add(id);
        ids.push(id);
        if (ids.length >= SHOW_PAGE_SIZE) break;
    }
    return ids;
}

function parseShowMeta(html, page, cardCount) {
    let total = 0;
    const tm = html.match(/共检索到\s*[“"「]?\s*(\d+)/);
    if (tm) total = parseInt(tm[1], 10) || 0;
    let pagecount = 0;
    const pm = html.match(/<li class="active num"><a>\s*\d+\s*\/\s*(\d+)\s*<\/a>/i);
    if (pm) pagecount = parseInt(pm[1], 10) || 0;
    if (!total && pagecount) total = pagecount * SHOW_PAGE_SIZE;
    if (!pagecount) pagecount = total ? Math.ceil(total / SHOW_PAGE_SIZE) : (cardCount ? page : 0);
    return { total, pagecount };
}

/**
 * 接口兜底失败时，直接解析分类页卡片（complete 字段较少）
 */
function parseShowFallback(html) {
    const list = [];
    const seen = new Set();
    const re = /<a class="stui-vodlist__thumb lazyload"\s+href="\/index\.php\/vod\/detail\/id\/(\d+)\.html"\s+title="([^"]*)"\s+data-original="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(html))) {
        const id = m[1];
        if (seen.has(id)) continue;
        seen.add(id);
        const inner = m[4];
        let remarks = "";
        const pr = /<span class="pic-text[^"]*"[^>]*>([\s\S]*?)<\/span>/gi;
        let pm;
        while ((pm = pr.exec(inner))) {
            const t = stripTags(pm[1]);
            if (t) remarks = t;
        }
        let typeName = "";
        const tr = inner.match(/<span class="pic-text1[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
        if (tr) typeName = stripTags(tr[1]);
        list.push({
            vod_id: id,
            vod_name: decodeEntities(m[2]),
            vod_pic: normalizePic(decodeEntities(m[3])),
            vod_remarks: remarks,
            type_id: "",
            type_name: typeName,
        });
    }
    return list;
}

function normalizeKeyword(raw) {
    let kw = String(raw == null ? "" : raw).trim();
    for (let i = 0; i < 2; i++) {
        if (!/%[0-9a-fA-F]{2}/.test(kw)) break;
        try {
            const decoded = decodeURIComponent(kw.replace(/\+/g, " ")).trim();
            if (!decoded || decoded === kw) break;
            kw = decoded;
        } catch (_) {
            break;
        }
    }
    return kw;
}

function extractVideoId(raw) {
    const text = String(raw == null ? "" : raw).trim();
    if (/^\d+$/.test(text)) return text;
    const m = text.match(/\/detail\/id\/(\d+)/i) || text.match(/(\d{2,})/);
    return m ? m[1] : "";
}

/**
 * 直链是否需走服务端反代（仅 BZZDYY_PROXY=1 时启用）
 */
function toPlayUrl(url, context) {
    const text = String(url || "");
    if (!USE_PROXY || !text) return text;
    if (text.includes(PROXY_PATH)) return text;
    const base = ((context && context.baseURL) || PROXY_BASE || "").replace(/\/+$/, "");
    return base ? `${base}${PROXY_PATH}?url=${encodeURIComponent(text)}` : text;
}

async function home(params, context) {
    try {
        logInfo(`[home] 开始 from=${(context && context.from) || "web"}`);
        // 首页缓存的是过滤后的卡片列表（原始接口单页 500KB，超过 SDK 缓存 512KB 上限）
        const cacheKey = "bzzdyy:home:v1";
        if (CACHE_ENABLED) {
            const fromMem = cacheGetMem(cacheKey);
            if (typeof fromMem === "string" && fromMem) {
                return { class: CLASS_LIST, filters: buildFilters(), list: JSON.parse(fromMem) };
            }
            const fromSdk = await sdkCacheGet(cacheKey);
            if (typeof fromSdk === "string" && fromSdk) {
                memCache.set(cacheKey, { value: fromSdk, expireAt: Date.now() + 300 * 1000 });
                return { class: CLASS_LIST, filters: buildFilters(), list: JSON.parse(fromSdk) };
            }
        }
        const merged = [];
        for (const pg of HOME_PAGES) {
            try {
                const data = await apiRequest(`ac=detail&pg=${pg}`, 0, "home");
                merged.push(...(data.list || []));
            } catch (e) {
                logError(`[home] 接口第${pg}页失败: ${e.message}`);
            }
        }
        const list = mapItems(merged, true).slice(0, HOME_LIMIT);
        if (list.length && CACHE_ENABLED) {
            const text = JSON.stringify(list);
            memCache.set(cacheKey, { value: text, expireAt: Date.now() + 300 * 1000 });
            await sdkCacheSet(cacheKey, text, 300);
        }
        logInfo(`[home] 分类=${CLASS_LIST.length}, 候选=${merged.length}, 可用列表=${list.length}`);
        return { class: CLASS_LIST, filters: buildFilters(), list };
    } catch (e) {
        logError(`[home] 失败: ${e.message}`);
        return { class: CLASS_LIST, filters: {}, list: [] };
    }
}

async function category(params, context) {
    try {
        const typeId = resolveTypeId(params.categoryId != null ? params.categoryId : (params.typeId != null ? params.typeId : params.type_id));
        const page = Math.max(1, parseInt(params.page || 1, 10) || 1);
        const filters = normalizeFilters(params.filters || params.extend || params.ext || params.filter);
        const sort = normalizeSort(filters.sort);
        const url = sort === "time"
            ? `${SITE_HOST}/index.php/vod/show/id/${typeId}/page/${page}.html`
            : `${SITE_HOST}/index.php/vod/show/by/${sort}/id/${typeId}/page/${page}.html`;
        logInfo(`[category] typeId=${typeId}(${CLASS_NAME[typeId] || ""}), sort=${sort}, page=${page}`);

        const html = await fetchText(url, { ttl: 300, tag: "category", headers: { Referer: `${SITE_HOST}/` } });
        const ids = extractShowIds(html);
        const meta = parseShowMeta(html, page, ids.length);
        let list = [];
        if (ids.length) {
            try {
                const data = await apiRequest(`ac=detail&ids=${ids.join(",")}`, 600, "ids");
                const byId = new Map();
                for (const v of data.list || []) byId.set(String(v.vod_id), v);
                const ordered = ids.map((id) => byId.get(id)).filter(Boolean);
                list = mapItems(ordered, true);
            } catch (e) {
                logError(`[category] 详情补充失败，降级解析列表页: ${e.message}`);
                list = parseShowFallback(html);
            }
        }
        logInfo(`[category] 返回列表=${list.length}/${ids.length}, total=${meta.total}, pagecount=${meta.pagecount}`);
        return { page, pagecount: meta.pagecount, total: meta.total, list };
    } catch (e) {
        logError(`[category] 失败: ${e.message}`);
        return { page: 1, pagecount: 0, total: 0, list: [] };
    }
}

async function search(params, context) {
    try {
        let p = params;
        if (typeof p === "string") {
            try { p = JSON.parse(p); } catch (_) { p = { keyword: p }; }
        }
        p = p && typeof p === "object" ? p : {};
        logInfo(`[search] 入参=${safeJson(params)}, from=${(context && context.from) || "web"}`);
        const keyword = normalizeKeyword(p.keyword || p.wd || p.kw || p.q || p.word || p.query || p.key || p.name || p.searchWord || "");
        const page = Math.max(1, parseInt(p.page || 1, 10) || 1);
        if (!keyword) return { page: 1, pagecount: 0, total: 0, list: [] };

        const data = await apiRequest(`ac=detail&wd=${encodeURIComponent(keyword)}&pg=${page}`, 120, "search");
        const total = parseInt(data.total, 10) || 0;
        let pagecount = parseInt(data.pagecount, 10) || 0;
        if (!pagecount && total) pagecount = Math.ceil(total / SEARCH_PAGE_SIZE);
        const rawList = data.list || [];
        const list = mapItems(rawList, true);
        logInfo(`[search] keyword=${keyword}, page=${page}, 接口返回=${rawList.length}, 可用=${list.length}, total=${total}, pagecount=${pagecount}`);
        return { page, pagecount, total, list };
    } catch (e) {
        logError(`[search] 失败: ${e.message}`);
        return { page: 1, pagecount: 0, total: 0, list: [] };
    }
}

async function detail(params, context) {
    try {
        const rawId = params.videoId != null ? params.videoId : (params.id != null ? params.id : (params.vodId != null ? params.vodId : params.video_id));
        const videoId = extractVideoId(rawId);
        logInfo(`[detail] videoId=${safeJson(rawId)}, id=${videoId}`);
        if (!videoId) return { list: [] };

        const data = await apiRequest(`ac=detail&ids=${videoId}`, 600, "detail");
        const v = (data.list || [])[0];
        if (!v) {
            logInfo(`[detail] 接口未找到 id=${videoId}`);
            return { list: [] };
        }
        const sources = entriesToSources(v);
        const vod = {
            vod_id: String(v.vod_id),
            vod_name: decodeEntities(v.vod_name || ""),
            vod_pic: normalizePic(v.vod_pic || v.vod_pic_thumb || ""),
            vod_year: String(v.vod_year || ""),
            vod_area: decodeEntities(v.vod_area || ""),
            vod_actor: decodeEntities(v.vod_actor || ""),
            vod_director: decodeEntities(v.vod_director || ""),
            vod_content: stripTags(v.vod_content || v.vod_blurb || ""),
            vod_remarks: decodeEntities(v.vod_remarks || ""),
            vod_douban_score: pickScore(v),
            type_name: decodeEntities(v.type_name || ""),
            vod_play_sources: sources,
        };
        logInfo(`[detail] id=${videoId}, name=${vod.vod_name}, 可用线路=${sources.length}, 首线集数=${sources[0] ? sources[0].episodes.length : 0}`);
        return { list: [vod] };
    } catch (e) {
        logError(`[detail] 失败: ${e.message}`);
        return { list: [] };
    }
}

async function play(params, context) {
    const flag = params.flag || "play";
    // 直链为 CDN 签名地址，客户端无需额外请求头；header 置空避免网页端把直链二次包进 proxy-play
    const header = {};
    try {
        const playId = String(params.playId == null ? "" : params.playId).trim();
        logInfo(`[play] playId=${playId.slice(0, 48)}${playId.length > 48 ? "..." : ""}, from=${(context && context.from) || "web"}`);
        if (!isTokenPlay(playId)) throw new Error("playId 非法或为空");

        // 1) 解析页：用站内令牌换一次性的 apiToken（不缓存，实时取）
        const pageUrl = `${PARSER_HOST}/?url=${encodeURIComponent(playId)}`;
        const html = await fetchText(pageUrl, { ttl: 0, tag: "parse-page", headers: { Referer: `${SITE_HOST}/` } });
        const tm = html.match(/apiToken\s*:\s*"([^"]+)"/);
        if (!tm) throw new Error("解析页未返回 apiToken（解析服务可能已变更）");

        // 2) 用 apiToken 换取最终直链
        const apiUrl = `${PARSER_HOST}/api/resolve.php?token=${encodeURIComponent(tm[1])}`;
        const text = await fetchText(apiUrl, {
            ttl: 0,
            tag: "resolve",
            headers: {
                "Referer": `${PARSER_HOST}/`,
                "Origin": PARSER_HOST,
                "X-Requested-With": "XMLHttpRequest",
                "Accept": "application/json, text/plain, */*",
            },
        });
        let data = null;
        try {
            data = JSON.parse(text);
        } catch (_) {
            throw new Error(`解析接口返回非 JSON: ${text.slice(0, 100)}`);
        }
        if (Number(data.code) !== 200 || !data.url) {
            throw new Error(`解析失败 code=${data.code} msg=${data.msg || ""}`);
        }
        const type = String(data.type || "auto").toLowerCase();
        let finalUrl = String(data.url).trim();
        if (finalUrl.startsWith("//")) finalUrl = `https:${finalUrl}`;
        if (!/^https?:\/\//i.test(finalUrl)) throw new Error("解析结果不是有效地址");

        finalUrl = toPlayUrl(finalUrl, context);
        const urlName = type === "mp4" ? "MP4" : (type === "m3u8" ? "HLS" : "直链");
        logInfo(`[play] 成功 type=${type}, url=${finalUrl.slice(0, 130)}`);
        return { urls: [{ name: urlName, url: finalUrl }], flag, header, parse: 0 };
    } catch (e) {
        logError(`[play] 失败: ${e.message}`);
        return { urls: [], flag, header, parse: 0 };
    }
}

module.exports = { home, category, detail, search, play };
runner.run(module.exports);
