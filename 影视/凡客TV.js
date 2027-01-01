// @name 凡客TV
// @description fktv.me 凡客影视采集源：首页、分类筛选、搜索、详情、播放（AES-128-ECB /ysapi 接口）
// @version 1.0.4
// @downloadURL https://github.com/ldpc520/omnibox_js/raw/main/影视/凡客TV.js
// @indexs: 1

const crypto = require("crypto");
let OmniBox;
try {
    OmniBox = require("omnibox_sdk");
} catch (_) {
    OmniBox = {
        log(level, message) { console.log(`[${level}] ${message}`); },
    };
}
let runner;
try {
    runner = require("spider_runner");
} catch (_) {
    runner = { run() {} };
}

const SITE_HOST = (process.env.FKTV_HOST || process.env.SITE_HOST || "https://fktv.me").replace(/\/+$/, "");
const API_BASE = (process.env.SITE_API || `${SITE_HOST}/ysapi`).replace(/\/+$/, "");
const API_KEY = process.env.FKTV_API_KEY || "9ed1a661a6ab787a";
const DEVICE_ID = process.env.FKTV_DEVICE_ID || "ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz102345678";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const PAGE_SIZE = 32;
const CACHE_ON = process.env.FKTV_CACHE !== "0";

const CLASS_LIST = [
    { type_id: "6", type_name: "电影", position: "movie" },
    { type_id: "5", type_name: "电视剧", position: "tv" },
    { type_id: "7", type_name: "动漫", position: "comic" },
    { type_id: "4", type_name: "综艺", position: "zy" },
    { type_id: "9", type_name: "短剧", position: "short_tv" },
    { type_id: "8", type_name: "纪录片", position: "jlp" },
    { type_id: "11", type_name: "电影解说", position: "js" },
];

const YEAR_OPTIONS = ["2027", "2026", "2025", "2024", "2023", "2022", "2021", "2020", "2019", "2018"];
const LANG_OPTIONS = [
    { n: "国语", v: "1" },
    { n: "粤语", v: "2" },
    { n: "英语", v: "3" },
    { n: "韩语", v: "4" },
    { n: "日语", v: "5" },
    { n: "法语", v: "6" },
    { n: "泰语", v: "7" },
    { n: "其他语", v: "8" },
];
const ORDER_OPTIONS = [
    { n: "添加时间", v: "" },
    { n: "人气高低", v: "hot" },
    { n: "收藏最多", v: "ranking" },
];

const memCache = new Map();

function logInfo(method, message) {
    try {
        OmniBox.log("info", `[fktv][${method}] ${message}`);
    } catch (_) {}
}

function logError(method, message) {
    try {
        OmniBox.log("error", `[fktv][${method}] ${message}`);
    } catch (_) {}
}

function pad2(n) {
    return String(n).padStart(2, "0");
}

function timeString() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function shortKey(prefix, raw) {
    const text = String(raw || "");
    const digest = crypto.createHash("md5").update(text).digest("hex").slice(0, 20);
    return `fktv:${prefix}:${digest}`;
}

function cacheGetMemory(key) {
    const hit = memCache.get(key);
    if (!hit) return null;
    if (hit.expireAt && hit.expireAt < Date.now()) {
        memCache.delete(key);
        return null;
    }
    return hit.value;
}

function cacheSetMemory(key, value, ttl) {
    if (!CACHE_ON || ttl <= 0) return;
    memCache.set(key, { value, expireAt: Date.now() + ttl * 1000 });
    if (memCache.size > 400) {
        const first = memCache.keys().next().value;
        memCache.delete(first);
    }
}

async function sdkCacheGet(key) {
    if (!CACHE_ON) return null;
    try {
        if (typeof OmniBox.getCache === "function") return await OmniBox.getCache(key);
    } catch (_) {}
    return null;
}

async function sdkCacheSet(key, value, ttl) {
    if (!CACHE_ON) return;
    try {
        if (typeof OmniBox.setCache === "function") await OmniBox.setCache(key, value, ttl);
    } catch (_) {}
}

async function getCachedJson(prefix, rawKey, ttl, producer) {
    const key = shortKey(prefix, rawKey);
    const fromMem = cacheGetMemory(key);
    if (fromMem != null) return fromMem;
    const fromSdk = await sdkCacheGet(key);
    if (fromSdk != null) {
        let parsed = fromSdk;
        if (typeof fromSdk === "string") {
            try { parsed = JSON.parse(fromSdk); } catch (_) { parsed = null; }
        }
        if (parsed != null) {
            cacheSetMemory(key, parsed, ttl);
            return parsed;
        }
    }
    const value = await producer();
    if (value != null) {
        cacheSetMemory(key, value, ttl);
        await sdkCacheSet(key, JSON.stringify(value), ttl);
    }
    return value;
}

function defaultHeaders(extra = {}) {
    return {
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        ...extra,
    };
}

/** OmniBox.request 不自动跟随 3xx，这里手动跟随最多 4 跳；网络抖动时重试 1 次 */
async function fetchText(url, options = {}) {
    const headers = defaultHeaders(options.headers || {});
    // Cloudflare 静态 HTML 走 gzip 可将宿主机首页请求 9s -> 2.3s；/ysapi POST 带该头反而变慢，故仅限 GET
    if (String(options.method || "GET").toUpperCase() === "GET" && !headers["Accept-Encoding"]) {
        headers["Accept-Encoding"] = "gzip";
    }
    const timeout = options.timeout || 30000;
    let lastError;
    for (let attempt = 0; attempt < 2; attempt += 1) {
        let current = url;
        try {
            for (let i = 0; i <= 4; i += 1) {
                let res;
                if (typeof OmniBox.request === "function") {
                    res = await OmniBox.request(current, {
                        method: options.method || "GET",
                        headers,
                        body: options.body,
                        timeout,
                    });
                } else {
                    const r = await fetch(current, {
                        method: options.method || "GET",
                        headers,
                        body: options.body,
                        signal: AbortSignal.timeout(timeout),
                    });
                    res = { statusCode: r.status, headers: Object.fromEntries(r.headers.entries()), body: await r.text() };
                }
                const status = res && res.statusCode != null ? Number(res.statusCode) : 0;
                const body = res && res.body != null ? String(res.body) : "";
                if (status >= 300 && status < 400 && status !== 304) {
                    const resHeaders = (res && res.headers) || {};
                    const location = resHeaders.location || resHeaders.Location || "";
                    if (!location) throw new Error(`HTTP ${status} 缺少 Location: ${current}`);
                    current = new URL(location, current).toString();
                    continue;
                }
                if (status !== 200) {
                    throw new Error(`HTTP ${status}: ${current} ${body.slice(0, 160)}`);
                }
                return body;
            }
            throw new Error(`重定向次数过多: ${url}`);
        } catch (e) {
            lastError = e;
            if (attempt === 0) {
                logInfo("http", `重试一次: ${url} 原因=${e.message}`);
            }
        }
    }
    throw lastError;
}

function aesEncrypt(text) {
    const cipher = crypto.createCipheriv("aes-128-ecb", Buffer.from(API_KEY, "utf8"), null);
    cipher.setAutoPadding(true);
    return Buffer.concat([cipher.update(String(text), "utf8"), cipher.final()]).toString("base64");
}

function aesDecrypt(text) {
    const raw = String(text || "").trim();
    if (!raw) return "";
    if (raw.startsWith("{") || raw.startsWith("[")) return raw;
    const decipher = crypto.createDecipheriv("aes-128-ecb", Buffer.from(API_KEY, "utf8"), null);
    return Buffer.concat([decipher.update(Buffer.from(raw, "base64")), decipher.final()]).toString("utf8");
}

/** /ysapi 统一 POST：请求体与响应体均为 AES-128-ECB(PKCS7) + base64 */
async function apiPost(endpoint, data = {}, method = "detail") {
    const url = `${API_BASE}/${String(endpoint || "").replace(/^\/+/, "")}`;
    const domain = SITE_HOST.replace(/^https?:\/\//i, "");
    const payload = {
        deviceId: DEVICE_ID,
        token: "",
        domain,
        referer: "",
        user_agent: UA,
        shareCode: "",
        channel: "",
        ip: "",
        data,
    };
    const body = await fetchText(url, {
        method: "POST",
        headers: {
            "version": "1.0",
            "deviceType": "pc",
            "time": timeString(),
            "shareCode": "",
            "channel": "",
            "ip": "",
            "Content-Type": "application/octet-stream",
            "Origin": SITE_HOST,
            "Referer": `${SITE_HOST}/`,
        },
        body: aesEncrypt(JSON.stringify(payload)),
        timeout: 20000,
    });
    const plain = aesDecrypt(body);
    let json;
    try {
        json = JSON.parse(plain);
    } catch (_) {
        throw new Error(`[${method}] API 响应解析失败: ${plain.slice(0, 120)}`);
    }
    if (!json || json.status !== "y") {
        throw new Error(`[${method}] API 返回异常: ${plain.slice(0, 160)}`);
    }
    return json.data;
}

/** 拼接 Next.js RSC self.__next_f.push 分片并还原为纯文本 */
function collectRscText(html) {
    const chunks = [];
    const re = /self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g;
    let m;
    while ((m = re.exec(html)) !== null) {
        try {
            chunks.push(JSON.parse(`"${m[1]}"`));
        } catch (_) {}
    }
    return chunks.join("");
}

function extractBalancedObject(text, start) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i += 1) {
        const ch = text[i];
        if (inString) {
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') inString = true;
        else if (ch === "{") depth += 1;
        else if (ch === "}") {
            depth -= 1;
            if (depth === 0) {
                try {
                    return JSON.parse(text.slice(start, i + 1));
                } catch (_) {
                    return null;
                }
            }
        }
    }
    return null;
}

/** 从 RSC 中提取卡片对象（真实封面在 img_x_source，HTML 里是占位图；兼容 "item":{...} 与 "items":[...] 两种序列化） */
function extractRscItems(html) {
    const rsc = collectRscText(html);
    const items = [];
    const seen = new Set();
    const addObj = (obj) => {
        if (!obj || !obj.id || !obj.name || seen.has(obj.id)) return;
        if (!obj.img_x_source && !obj.img_x && !obj.img_y_source) return;
        seen.add(obj.id);
        items.push(obj);
    };
    const marker = '"item":{';
    let pos = 0;
    while ((pos = rsc.indexOf(marker, pos)) !== -1) {
        addObj(extractBalancedObject(rsc, pos + marker.length - 1));
        pos += marker.length;
    }
    // 首页部分模块把卡片列表以 "items":[{...}] 形式内联在 RSC 中
    const pathRe = /"canonical_path":"\/movie\/[^"]+"/g;
    let m;
    while ((m = pathRe.exec(rsc)) !== null) {
        const start = rsc.lastIndexOf("{", m.index);
        if (start < 0) continue;
        addObj(extractBalancedObject(rsc, start));
    }
    return items;
}

/** 从 RSC 中提取详情页 data 对象（含 links / play_links / playback_v2） */
function extractRscDetail(html) {
    const rsc = collectRscText(html);
    const marker = '"data":{';
    let pos = 0;
    while ((pos = rsc.indexOf(marker, pos)) !== -1) {
        const obj = extractBalancedObject(rsc, pos + marker.length - 1);
        pos += marker.length;
        if (obj && obj.id && Array.isArray(obj.links)) return obj;
    }
    return null;
}

function pickImage(item) {
    return String(item.img_x_source || item.img_y_source || item.img_x || item.img_y || "").trim();
}

function normalizeCard(item, fallbackTypeId, fallbackTypeName) {
    const id = String(item.id || "").trim();
    const path = String(item.canonical_path || (id && item.seo_slug ? `/movie/${id}/${item.seo_slug}` : "")).trim();
    const name = String(item.name || item.name_tw || "").trim();
    const tags = [item.area, item.language, item.release_at].filter((x) => x && String(x).trim() !== "0");
    let score = String(item.score || "").trim();
    if (score === "0.00" || score === "0") score = "";
    return {
        vod_id: path || id,
        vod_name: name,
        vod_pic: pickImage(item),
        vod_remarks: tags.join(" ") || String(item.category || item.child_title || ""),
        vod_year: String(item.release_at || "").trim(),
        vod_douban_score: score,
        type_id: String(item.cat_id || fallbackTypeId || ""),
        type_name: String(item.category || item.child_title || fallbackTypeName || ""),
    };
}

function parsePageInfo(html) {
    const totalMatch = html.match(/共有\s*<span[^>]*>\s*(\d+)\s*<\/span>\s*个筛选结果/);
    const total = totalMatch ? Number(totalMatch[1]) : 0;
    const nextMatch = html.match(/rel="next"\s+href="([^"]+)"/);
    let nextPage = 0;
    if (nextMatch) {
        const p = nextMatch[1].match(/[?&]page=(\d+)|page\/(\d+)/);
        if (p) nextPage = Number(p[1] || p[2]) || 0;
    }
    const pagecount = total > 0 ? Math.ceil(total / PAGE_SIZE) : (nextPage || 1);
    return { total, pagecount };
}

function getClassInfo(typeId) {
    const id = String(typeId || "");
    return CLASS_LIST.find((c) => c.type_id === id) || CLASS_LIST[0];
}

function buildFilters() {
    const filters = {};
    for (const cls of CLASS_LIST) {
        filters[cls.type_id] = [
            {
                key: "year",
                name: "年份",
                value: [{ n: "全部", v: "" }, ...YEAR_OPTIONS.map((y) => ({ n: y, v: y }))],
            },
            {
                key: "language",
                name: "语言",
                value: [{ n: "全部", v: "" }, ...LANG_OPTIONS],
            },
            {
                key: "order",
                name: "排序",
                value: ORDER_OPTIONS,
            },
        ];
    }
    return filters;
}

function buildCategoryUrl(typeId, page, filters) {
    const cls = getClassInfo(typeId);
    const segments = [`/category/${cls.type_id}/${encodeURIComponent(cls.type_name)}`];
    const year = String(filters.year || "").trim();
    const lang = String(filters.language || "").trim();
    const order = String(filters.order || "").trim();
    if (year && /^\d{4}$/.test(year)) segments.push(`/year/${year}`);
    if (lang && /^\d+$/.test(lang)) segments.push(`/language/${lang}`);
    segments.push(`/position/${cls.position}`);
    if (order && ["hot", "ranking"].includes(order)) segments.push(`/order/${order}`);
    if (page > 1) segments.push(`/page/${page}`);
    return `${SITE_HOST}${segments.join("")}`;
}

function parseFilters(params) {
    const raw = params.filters || params.extend || params.ext || params.filter || {};
    if (typeof raw === "string") {
        try { return JSON.parse(raw); } catch (_) { return {}; }
    }
    return raw && typeof raw === "object" ? raw : {};
}

function normalizeKeyword(params) {
    let p = params;
    if (typeof p === "string") {
        try { p = JSON.parse(p); } catch (_) { p = {}; }
    }
    if (!p || typeof p !== "object") p = {};
    const keys = ["keyword", "wd", "kw", "q", "word", "query", "key", "name", "searchWord"];
    let kw = "";
    for (const k of keys) {
        if (p[k] != null && String(p[k]).trim()) {
            kw = String(p[k]);
            break;
        }
    }
    for (let i = 0; i < 2; i += 1) {
        if (/%[0-9a-fA-F]{2}/.test(kw)) {
            try {
                const decoded = decodeURIComponent(kw);
                if (decoded === kw) break;
                kw = decoded;
            } catch (_) { break; }
        } else break;
    }
    return kw.trim();
}

function extractVideoId(videoId) {
    const text = String(videoId || "").trim();
    const m = text.match(/\/movie\/([a-zA-Z0-9]+)(?:\/([^/?#]+))?/);
    if (m) return { id: m[1], slug: m[2] || "" };
    const bare = text.match(/^([a-zA-Z0-9]{16})(?:\/([^/?#]+))?$/);
    if (bare) return { id: bare[1], slug: bare[2] || "" };
    return { id: text.replace(/[/?#].*$/, ""), slug: "" };
}

async function home(params, context) {
    try {
        logInfo("home", `入参=${JSON.stringify(params || {})} from=${(context && context.from) || "web"}`);
        const html = await getCachedJson("home", SITE_HOST, 300, () => fetchText(`${SITE_HOST}/`));
        const items = extractRscItems(html);
        const list = items.map((item) => normalizeCard(item, "", "")).filter((x) => x.vod_id && x.vod_name);
        logInfo("home", `class=${CLASS_LIST.length} list=${list.length}`);
        return { class: CLASS_LIST.map(({ type_id, type_name }) => ({ type_id, type_name })), filters: buildFilters(), list };
    } catch (e) {
        logError("home", `失败: ${e.message}`);
        return { class: CLASS_LIST.map(({ type_id, type_name }) => ({ type_id, type_name })), filters: buildFilters(), list: [] };
    }
}

async function category(params, context) {
    try {
        const p = params || {};
        const typeId = String(p.categoryId || p.typeId || p.type_id || CLASS_LIST[0].type_id);
        const page = Math.max(1, Number(p.page) || 1);
        const filters = parseFilters(p);
        const url = buildCategoryUrl(typeId, page, filters);
        logInfo("category", `入参=${JSON.stringify(p)} from=${(context && context.from) || "web"} url=${url}`);
        const html = await getCachedJson("category", url, 300, () => fetchText(url));
        const items = extractRscItems(html);
        const { total, pagecount } = parsePageInfo(html);
        const cls = getClassInfo(typeId);
        const list = items.map((item) => normalizeCard(item, cls.type_id, cls.type_name)).filter((x) => x.vod_id && x.vod_name);
        logInfo("category", `url=${url} total=${total} pagecount=${pagecount} list=${list.length}`);
        return { page, pagecount, total, list };
    } catch (e) {
        logError("category", `失败: ${e.message}`);
        return { page: Math.max(1, Number(params && params.page) || 1), pagecount: 1, total: 0, list: [] };
    }
}

async function search(params, context) {
    try {
        const p = params || {};
        const keyword = normalizeKeyword(p);
        const page = Math.max(1, Number(p.page) || 1);
        logInfo("search", `入参=${JSON.stringify(p)} from=${(context && context.from) || "web"} keyword=${keyword}`);
        if (!keyword) return { page, pagecount: 1, total: 0, list: [] };
        let url = `${SITE_HOST}/channel?keywords=${encodeURIComponent(keyword)}`;
        if (page > 1) url += `&page=${page}`;
        const html = await getCachedJson("search", url, 120, () => fetchText(url));
        const items = extractRscItems(html);
        const { total, pagecount } = parsePageInfo(html);
        const list = items.map((item) => normalizeCard(item, "", "")).filter((x) => x.vod_id && x.vod_name);
        logInfo("search", `keyword=${keyword} total=${total} pagecount=${pagecount} list=${list.length}`);
        return { page, pagecount, total, list };
    } catch (e) {
        logError("search", `失败: ${e.message}`);
        return { page: Math.max(1, Number(params && params.page) || 1), pagecount: 1, total: 0, list: [] };
    }
}

function buildPlaySources(detailData, videoId) {
    const links = (detailData.links || []).filter((l) => l && l.id && String(l.fee || "0") === "0");
    const lineNames = (detailData.play_links && detailData.play_links.length)
        ? detailData.play_links.map((l, i) => String(l.name || `线路${i + 1}`))
        : ["线路1", "线路2"];
    const sources = lineNames.map((lineName, lineIdx) => {
        const episodes = (links.length ? links : [{ id: "", name: "正片" }]).map((l, idx) => ({
            name: String(l.name || `第${idx + 1}集`).trim(),
            playId: `${videoId}|${l.id || ""}|${lineIdx}`,
        }));
        return { name: lineName, episodes };
    });
    return sources;
}

async function detail(params, context) {
    try {
        const p = params || {};
        const { id, slug } = extractVideoId(p.videoId);
        logInfo("detail", `入参=${JSON.stringify(p)} from=${(context && context.from) || "web"} id=${id}`);
        if (!id) return { list: [] };
        const url = slug ? `${SITE_HOST}/movie/${id}/${slug}` : `${SITE_HOST}/movie/${id}`;
        const html = await getCachedJson("detail", url, 600, () => fetchText(url));
        const data = extractRscDetail(html);
        if (!data) {
            logError("detail", `未找到详情数据: ${url}`);
            return { list: [] };
        }
        const vodName = String(data.name || "");
        const vodPlaySources = buildPlaySources(data, id);
        const vod = {
            vod_id: String(data.canonical_path || `/movie/${id}/${data.seo_slug || ""}`),
            vod_name: vodName,
            vod_pic: pickImage(data),
            vod_year: String(data.release_at || ""),
            vod_area: String(data.area || ""),
            vod_lang: String(data.language || ""),
            vod_actor: String(data.actor || ""),
            vod_director: String(data.director || ""),
            vod_content: String(data.description || ""),
            vod_remarks: [data.categories || data.child_title, data.area, data.release_at].filter(Boolean).join(" "),
            vod_douban_score: String(data.score === "0.00" ? "" : (data.score || "")),
            vod_play_sources: vodPlaySources,
        };
        logInfo("detail", `id=${id} name=${vodName} lines=${vodPlaySources.length} episodes=${vodPlaySources[0] ? vodPlaySources[0].episodes.length : 0}`);
        return { list: [vod] };
    } catch (e) {
        logError("detail", `失败: ${e.message}`);
        return { list: [] };
    }
}

function padPlaybackMedia(media, pathPrefix) {
    if (!media || !media.url) return "";
    return String(media.url);
}

async function play(params, context) {
    const p = params || {};
    const flag = String(p.flag || "play");
    const empty = { urls: [], flag, header: {}, parse: 0 };
    try {
        const raw = String(p.playId || "");
        const parts = raw.split("|");
        const videoId = parts[0] || "";
        const linkId = parts[1] || "";
        const lineIdx = Math.max(0, Number(parts[2]) || 0);
        logInfo("play", `入参=${JSON.stringify(p)} from=${(context && context.from) || "web"} id=${videoId} linkId=${linkId} lineIdx=${lineIdx}`);
        if (!videoId) return empty;
        const data = await getCachedJson("api", `movie/detail:${videoId}:${linkId}`, 600,
            () => apiPost("movie/detail", { id: videoId, link_id: linkId, is_simple: "y" }, "play"));
        const playLinks = Array.isArray(data.play_links) ? data.play_links.filter((l) => l && l.m3u8_url) : [];
        let chosen = playLinks[lineIdx] || playLinks[0] || null;
        if (!chosen && data.playback_v2 && Array.isArray(data.playback_v2.video_lines)) {
            for (const line of data.playback_v2.video_lines) {
                const url = padPlaybackMedia(line.h264, line.path_prefix);
                if (url) {
                    chosen = { name: line.name || "线路", m3u8_url: url };
                    break;
                }
            }
        }
        if (!chosen) {
            logError("play", `未解析到播放地址: id=${videoId} linkId=${linkId} play_links=${playLinks.length}`);
            return empty;
        }
        const urls = [{ name: String(chosen.name || `线路${lineIdx + 1}`), url: String(chosen.m3u8_url) }];
        logInfo("play", `解析成功: name=${urls[0].name} url=${urls[0].url} play_links=${playLinks.length}`);
        // 实测 m3u8 与 TS 分片均支持无 Referer 直连，不套 /api/spider-source/proxy-play
        return { urls, flag, header: {}, parse: 0 };
    } catch (e) {
        logError("play", `失败: ${e.message}`);
        return empty;
    }
}

module.exports = { home, category, detail, search, play };
runner.run(module.exports);
