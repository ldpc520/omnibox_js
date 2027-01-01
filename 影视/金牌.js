// @name 金牌影院
// @description 金牌影院(jiabaide.cn)影视源：支持首页、分类筛选、搜索、详情、播放解析
// @version 1.0.1
// @downloadURL https://github.com/Silent1566/OmniBox-Spider/raw/refs/heads/main/影视/采集/jiabaide.js
// @indexs: 1

const crypto = require("crypto");
const OmniBox = require("omnibox_sdk");
const runner = require("spider_runner");

const SITE_HOST = (process.env.JIABAIDE_HOST || "https://www.jiabaide.cn").replace(/\/+$/, "");
const API_BASE = `${SITE_HOST}/api/mw-movie`;
const SIGN_KEY = "cb808529bae6b6be45ecfab29a4889bc";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const PAGE_SIZE = 48;
const SEARCH_PAGE_SIZE = 20;

// 播放地址改造：上游 m3u8 的 auth_key 只对「请求 episode/url 的 IP」（即 OmniBox 服务器出口 IP）有效，
// TVBox 等直连客户端自己拉会 403。改为返回 OmniBox 自带反代地址，由服务端代拉（m3u8 内分片也会被重写）。
const PROXY_PATH = "/api/spider-source/proxy-play";
const PROXY_BASE = (process.env.JIABAIDE_PROXY_BASE || "").replace(/\/+$/, "");
const DIRECT_PLAY = process.env.JIABAIDE_DIRECT_PLAY === "1";

const CLASS_LIST = [
    { type_id: "1", type_name: "电影" },
    { type_id: "2", type_name: "电视剧" },
    { type_id: "3", type_name: "综艺" },
    { type_id: "4", type_name: "动漫" },
    { type_id: "88", type_name: "短剧" },
];

const CLASS_NAME = {
    "1": "电影",
    "2": "电视剧",
    "3": "综艺",
    "4": "动漫",
    "88": "短剧",
};

const DEVICE_ID = makeDeviceId();

const memCache = new Map();

function makeDeviceId() {
    try {
        if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
    } catch (_) {}
    const hex = crypto.randomBytes(16).toString("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function logInfo(message) {
    try {
        OmniBox.log("info", `[jiabaide] ${message}`);
    } catch (_) {}
}

function logError(message) {
    try {
        OmniBox.log("error", `[jiabaide] ${message}`);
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

async function cacheGetSdk(key) {
    try {
        if (typeof OmniBox.getCache === "function") return await OmniBox.getCache(key);
    } catch (_) {}
    return null;
}

async function cacheSetSdk(key, value, ttl) {
    try {
        if (typeof OmniBox.setCache === "function") await OmniBox.setCache(key, value, ttl);
    } catch (_) {}
}

/**
 * 接口签名：sign = SHA1(hex(MD5(x)))，x = "排序后的 k=v&..." + "&key=<SIGN_KEY>&t=<毫秒时间戳>"
 */
function buildSignHeaders(params) {
    const t = Date.now();
    const keys = Object.keys(params).sort();
    const x = keys.map((k) => `${k}=${params[k]}`).join("&");
    const raw = x ? `${x}&key=${SIGN_KEY}&t=${t}` : `key=${SIGN_KEY}&t=${t}`;
    const md5Hex = crypto.createHash("md5").update(raw, "utf8").digest("hex");
    const sign = crypto.createHash("sha1").update(md5Hex, "utf8").digest("hex");
    return { "sign": sign, "t": String(t) };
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
    let raw = headers["set-cookie"] || headers["Set-Cookie"] || "";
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

/**
 * 请求并手动跟随 30x 跳转（站点对机房 IP 会先 307 到 /GE/CC/VALIDATOR 验证再跳回原地址）
 */
async function requestWithRedirects(url, headers, maxHops = 4) {
    let currentUrl = url;
    let cookieHeader = "";
    let res = null;
    for (let hop = 0; hop <= maxHops; hop++) {
        const reqHeaders = { ...headers };
        if (cookieHeader) reqHeaders.Cookie = cookieHeader;
        res = await OmniBox.request(currentUrl, { method: "GET", headers: reqHeaders });
        cookieHeader = collectCookie(cookieHeader, res);
        const status = res ? Number(res.statusCode) : 0;
        const location = res && res.headers ? (res.headers.location || res.headers.Location || "") : "";
        if (status >= 300 && status < 400 && location) {
            currentUrl = resolveLocation(location, currentUrl);
            continue;
        }
        return res;
    }
    return res;
}

/**
 * 调用数据接口（自动清理空参数、签名、缓存）
 */
async function apiRequest(path, params = {}, options = {}) {
    const ttl = options.ttl || 0;
    const tag = options.tag || "api";
    const clean = {};
    for (const key of Object.keys(params || {})) {
        const value = params[key];
        if (value === undefined || value === null || value === "") continue;
        if (typeof value === "number" && isNaN(value)) continue;
        clean[key] = value;
    }
    const qs = Object.keys(clean)
        .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(clean[k]))}`)
        .join("&");
    const url = `${API_BASE}${path}${qs ? `?${qs}` : ""}`;
    const cacheKey = `jiabaide:${tag}:${hashKey(url)}`;
    const useCache = ttl > 0 && process.env.JIABAIDE_CACHE !== "0";

    if (useCache) {
        const fromMem = cacheGetMem(cacheKey);
        if (fromMem !== null && fromMem !== undefined) return fromMem;
        const fromSdk = await cacheGetSdk(cacheKey);
        if (fromSdk !== null && fromSdk !== undefined) {
            memCache.set(cacheKey, { value: fromSdk, expireAt: Date.now() + ttl * 1000 });
            return fromSdk;
        }
    }

    const signHeaders = buildSignHeaders(clean);
    const res = await requestWithRedirects(url, {
        "User-Agent": UA,
        "Accept": "application/json, text/plain, */*",
        "Referer": `${SITE_HOST}/`,
        "client-type": "1",
        "authorization": "",
        "deviceId": DEVICE_ID,
        "sign": signHeaders.sign,
        "t": signHeaders.t,
    });
    const body = res && res.body != null ? String(res.body) : "";
    if (!res || res.statusCode !== 200) {
        throw new Error(`HTTP ${res ? res.statusCode : "unknown"}: ${body.slice(0, 160)}`);
    }
    let json;
    try {
        json = JSON.parse(body);
    } catch (e) {
        throw new Error(`响应非 JSON: ${body.slice(0, 120)}`);
    }
    if (!json || json.code !== 200) {
        throw new Error(`接口错误 code=${json ? json.code : "unknown"} msg=${json ? json.msg : ""}`);
    }
    if (useCache && json.data !== undefined) {
        memCache.set(cacheKey, { value: json.data, expireAt: Date.now() + ttl * 1000 });
        await cacheSetSdk(cacheKey, json.data, ttl);
    }
    return json.data;
}

function normalizePic(url = "") {
    let pic = String(url || "").trim();
    if (!pic) return "";
    if (pic.startsWith("//")) pic = `https:${pic}`;
    if (pic.startsWith("/")) pic = `${SITE_HOST}${pic}`;
    return pic;
}

function pickRemarks(v) {
    if (!v) return "";
    if (v.vodRemarks) return String(v.vodRemarks).trim();
    if (v.vodVersion) return String(v.vodVersion).trim();
    return "";
}

function pickScore(v) {
    if (!v) return "";
    for (const key of ["vodScore", "vodDoubanScore"]) {
        const num = Number(v[key]);
        if (!isNaN(num) && num > 0) return num;
    }
    return "";
}

function mapVod(v, typeId, typeName) {
    if (!v || !v.vodId) return null;
    const year = String(v.vodYear || String(v.vodPubdate || "").slice(0, 4) || "").trim();
    const tid = String(typeId || (v.typeId1 != null ? v.typeId1 : "") || "");
    return {
        vod_id: String(v.vodId),
        vod_name: String(v.vodName || "").trim(),
        vod_pic: normalizePic(v.vodPic || ""),
        type_id: tid,
        type_name: typeName || CLASS_NAME[tid] || "",
        vod_remarks: pickRemarks(v),
        vod_year: /^\d{4}$/.test(year) ? year : "",
        vod_douban_score: pickScore(v),
    };
}

function buildSortOptions(typeId) {
    const first = typeId === "1"
        ? { name: "上映时间", value: "1" }
        : { name: "最近更新", value: "1" };
    return [
        first,
        { name: "添加时间", value: "2" },
        { name: "人气高低", value: "3" },
        { name: "评分高低", value: "4" },
    ];
}

function withAll(options) {
    const result = [{ name: "全部", value: "" }];
    const seen = new Set([""]);
    for (const item of options || []) {
        if (!item || !item.name) continue;
        const value = String(item.value == null ? "" : item.value);
        if (!value || seen.has(value)) continue;
        seen.add(value);
        result.push({ name: String(item.name), value });
    }
    return result;
}

async function getFilters() {
    const data = await apiRequest("/anonymous/v1/get/filer/list", {}, { ttl: 6 * 3600, tag: "filters" });
    const byType = {};
    for (const item of CLASS_LIST) {
        const raw = (data && data[item.type_id]) || {};
        const filters = [];

        if (item.type_id !== "1") {
            const types = (raw.typeList || []).map((x) => ({ name: x.itemText, value: x.itemValue }));
            if (types.length) {
                filters.push({ key: "type", name: "类型", init: "", value: withAll(types) });
            }
        }
        const plots = (raw.plotList || []).map((x) => ({ name: x.itemText, value: x.itemText }));
        if (plots.length) {
            filters.push({ key: "v_class", name: "剧情", init: "", value: withAll(plots) });
        }
        const areas = (raw.districtList || []).map((x) => ({ name: x.itemText, value: x.itemText }));
        if (areas.length) {
            filters.push({ key: "area", name: "地区", init: "", value: withAll(areas) });
        }
        const years = (raw.yearList || []).map((x) => ({ name: x.itemText, value: x.itemText }));
        if (years.length) {
            filters.push({ key: "year", name: "年份", init: "", value: withAll(years) });
        }
        const langs = (raw.languageList || []).map((x) => ({ name: x.itemText, value: x.itemText }));
        if (langs.length) {
            filters.push({ key: "lang", name: "语言", init: "", value: withAll(langs) });
        }
        filters.push({ key: "sort", name: "排序", init: "1", value: buildSortOptions(item.type_id) });
        byType[item.type_id] = filters;
    }
    return byType;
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

function pickFilter(filters, key) {
    if (!filters || typeof filters !== "object") return "";
    let value = filters[key];
    if (Array.isArray(value)) value = value[0];
    if (value && typeof value === "object") value = value.value ?? value.val ?? value.id ?? "";
    if (value === undefined || value === null) return "";
    return String(value).trim();
}

async function home(params, context) {
    try {
        logInfo(`[home] 开始 from=${(context && context.from) || "web"}`);
        const data = await apiRequest("/anonymous/v1/home/all/list", { clientType: 1, pageNum: 1 }, { ttl: 300, tag: "home" });
        const blocks = [
            { key: "homeNewMoviePageData", typeId: "1" },
            { key: "newestTvPageData", typeId: "2" },
            { key: "newestVarietyPageData", typeId: "3" },
            { key: "newestCartoonPageData", typeId: "4" },
            { key: "newestShortTvPageData", typeId: "88" },
        ];
        const list = [];
        const seen = new Set();
        for (const block of blocks) {
            const pageData = data && data[block.key];
            for (const v of (pageData && pageData.list) || []) {
                const item = mapVod(v, block.typeId, CLASS_NAME[block.typeId]);
                if (!item || seen.has(item.vod_id)) continue;
                seen.add(item.vod_id);
                list.push(item);
            }
        }
        let filters = {};
        try {
            filters = await getFilters();
        } catch (e) {
            logError(`[home] 加载筛选项失败: ${e.message}`);
        }
        logInfo(`[home] 返回分类=${CLASS_LIST.length}, 列表=${list.length}`);
        return { class: CLASS_LIST, filters, list };
    } catch (e) {
        logError(`[home] 失败: ${e.message}`);
        return { class: CLASS_LIST, filters: {}, list: [] };
    }
}

async function category(params, context) {
    try {
        const categoryId = CLASS_NAME[String(params.categoryId || params.typeId || params.type_id || "1")]
            ? String(params.categoryId || params.typeId || params.type_id || "1")
            : "1";
        const page = Math.max(1, parseInt(params.page || 1, 10) || 1);
        const rawFilters = normalizeFilters(params.filters || params.extend || params.ext || params.filter);
        const type = pickFilter(rawFilters, "type");
        const vClass = pickFilter(rawFilters, "v_class");
        const area = pickFilter(rawFilters, "area");
        const year = pickFilter(rawFilters, "year");
        const lang = pickFilter(rawFilters, "lang");
        const sort = pickFilter(rawFilters, "sort") || "1";

        const query = {
            type1: categoryId,
            pageNum: page,
            pageSize: PAGE_SIZE,
            sort,
        };
        // 电影（type1=1）只按剧情/题材（v_class）筛选，传 type 无效
        if (categoryId !== "1" && type) query.type = type;
        if (vClass) query.v_class = vClass;
        if (area) query.area = area;
        if (year) query.year = year;
        if (lang) query.lang = lang;
        logInfo(`[category] categoryId=${categoryId}, page=${page}, filters=${safeJson(query)}`);

        const data = await apiRequest("/anonymous/video/list", query, { ttl: 300, tag: "category" });
        const list = (data.list || []).map((v) => mapVod(v, categoryId, CLASS_NAME[categoryId])).filter(Boolean);
        const total = parseInt(data.totalCount, 10) || list.length;
        let pagecount = parseInt(data.totalPage, 10) || 0;
        if (!pagecount && list.length) pagecount = page;
        logInfo(`[category] 返回列表=${list.length}, pagecount=${pagecount}, total=${total}`);
        return { page, pagecount, total, list };
    } catch (e) {
        logError(`[category] 失败: ${e.message}`);
        return { page: 1, pagecount: 0, total: 0, list: [] };
    }
}

function normalizeKeyword(raw) {
    let kw = String(raw == null ? "" : raw).trim();
    // 兼容宿主传入已编码（或双重编码）的关键词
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

async function search(params, context) {
    try {
        let p = params;
        if (typeof p === "string") {
            try {
                p = JSON.parse(p);
            } catch (_) {
                p = { keyword: p };
            }
        }
        p = p && typeof p === "object" ? p : {};
        logInfo(`[search] 入参=${safeJson(params)}, from=${(context && context.from) || "web"}`);
        const rawKeyword = p.keyword || p.wd || p.kw || p.q || p.word || p.query || p.key || p.name || p.searchWord || "";
        const keyword = normalizeKeyword(rawKeyword);
        const page = Math.max(1, parseInt(p.page || 1, 10) || 1);
        if (!keyword) return { page: 1, pagecount: 0, total: 0, list: [] };

        logInfo(`[search] keyword=${keyword}, page=${page}`);
        const data = await apiRequest("/anonymous/video/searchByWordPageable", {
            keyword,
            pageNum: page,
            pageSize: SEARCH_PAGE_SIZE,
        }, { ttl: 120, tag: "search" });
        const list = (data.list || []).map((v) => mapVod(v)).filter(Boolean);
        const total = parseInt(data.totalCount, 10) || list.length;
        const pagecount = parseInt(data.totalPage, 10) || (list.length ? page : 0);
        logInfo(`[search] 返回列表=${list.length}, pagecount=${pagecount}, total=${total}`);
        return { page, pagecount, total, list };
    } catch (e) {
        logError(`[search] 失败: ${e.message}`);
        return { page: 1, pagecount: 0, total: 0, list: [] };
    }
}

function extractVodId(raw) {
    const text = String(raw == null ? "" : raw).trim();
    if (!text) return "";
    if (/^\d+$/.test(text)) return text;
    const m = text.match(/\/detail\/(\d+)/) || text.match(/(\d{2,})/);
    return m ? m[1] : "";
}

async function detail(params, context) {
    try {
        const videoId = extractVodId(params.videoId ?? params.id ?? params.vodId ?? params.video_id);
        logInfo(`[detail] videoId=${safeJson(params.videoId)}, id=${videoId}`);
        if (!videoId) return { list: [] };

        const d = await apiRequest("/anonymous/video/detail", { id: videoId }, { ttl: 600, tag: "detail" });
        if (!d || !d.vodId) {
            logInfo(`[detail] 未找到视频: ${videoId}`);
            return { list: [] };
        }

        const rawEps = (d.episodeList || []).slice().sort((a, b) => (Number(a.sort) || 0) - (Number(b.sort) || 0));
        const episodes = rawEps.map((ep, idx) => ({
            name: rawEps.length === 1 ? "正片" : String(ep.name || ep.sort || idx + 1),
            playId: `${d.vodId}|${ep.nid}`,
        }));
        const sources = episodes.length ? [{ name: "金牌影院", episodes }] : [];

        const year = String(d.vodYear || String(d.vodPubdate || "").slice(0, 4) || "").trim();
        const remarks = String(d.vodRemarks || "").trim()
            || (d.vodTotal ? `共${d.vodTotal}集` : "")
            || String(d.vodVersion || "").trim();
        const vod = {
            vod_id: String(d.vodId),
            vod_name: String(d.vodName || "").trim(),
            vod_pic: normalizePic(d.vodPic || ""),
            type_name: d.typeName || CLASS_NAME[String(d.typeId1)] || "",
            vod_year: /^\d{4}$/.test(year) ? year : "",
            vod_area: String(d.vodArea || "").trim(),
            vod_actor: String(d.vodActor || "").trim(),
            vod_director: String(d.vodDirector || "").trim(),
            vod_content: String(d.vodContent || "").trim(),
            vod_remarks: remarks,
            vod_douban_score: pickScore(d),
            vod_play_sources: sources,
        };
        logInfo(`[detail] id=${videoId}, title=${vod.vod_name}, 线路=${sources.length}, 集数=${episodes.length}`);
        return { list: [vod] };
    } catch (e) {
        logError(`[detail] 失败: ${e.message}`);
        return { list: [] };
    }
}

/**
 * playId 格式："{vodId}|{nid}"（detail 内生成）；也兼容 /vod/play/{vodId}/sid/{nid} 等 URL 形式
 */
function parsePlayId(raw) {
    const text = String(raw == null ? "" : raw).trim();
    if (!text) return { vodId: "", nid: "" };
    if (text.includes("|")) {
        const parts = text.split("|");
        return {
            vodId: String(parts[0] || "").replace(/\D/g, ""),
            nid: String(parts[1] || "").replace(/\D/g, ""),
        };
    }
    const urlMatch = text.match(/\/vod\/play\/(\d+)\/(?:sid\/)?(?:\d+\/)?(\d+)/);
    if (urlMatch) return { vodId: urlMatch[1], nid: urlMatch[2] };
    const nums = text.match(/\d+/g) || [];
    if (nums.length >= 2) return { vodId: nums[0], nid: nums[nums.length - 1] };
    return { vodId: nums[0] || "", nid: "" };
}

/**
 * 把上游播放地址改写为 OmniBox 服务端反代地址：
 * {baseURL}/api/spider-source/proxy-play?url=<encoded>
 * baseURL 取自 context.baseURL（宿主注入，形如 http://host:port），缺省时用 JIABAIDE_PROXY_BASE；
 * 置 JIABAIDE_DIRECT_PLAY=1 可关闭改写（本地直跑/同 IP 调试时用）。
 */
function toProxyPlayUrl(url, context) {
    const text = String(url || "");
    if (DIRECT_PLAY || !text) return text;
    if (text.includes(PROXY_PATH)) return text;
    const fromCtx = context && context.baseURL ? String(context.baseURL) : "";
    const base = (fromCtx || PROXY_BASE).replace(/\/+$/, "");
    if (!base) return text;
    return `${base}${PROXY_PATH}?url=${encodeURIComponent(text)}`;
}

async function play(params, context) {
    const flag = params.flag || "play";
    const header = {
        "User-Agent": UA,
        "Referer": `${SITE_HOST}/`,
        "Origin": SITE_HOST,
    };
    try {
        let { vodId, nid } = parsePlayId(params.playId);
        logInfo(`[play] playId=${safeJson(params.playId)}, vodId=${vodId}, nid=${nid}, from=${(context && context.from) || "web"}`);
        if (!vodId) throw new Error("缺少视频 ID（playId 应为 vodId|nid）");

        if (!nid) {
            const d = await apiRequest("/anonymous/video/detail", { id: vodId }, { ttl: 300, tag: "detail" });
            const first = d && d.episodeList && d.episodeList[0];
            if (first && first.nid) nid = String(first.nid);
        }
        if (!nid) throw new Error("缺少剧集 ID");

        // 播放地址带时效 auth_key，实时获取不缓存
        const data = await apiRequest("/anonymous/v2/video/episode/url", {
            clientType: 1,
            id: vodId,
            nid,
        }, { tag: "play" });

        const urls = ((data && data.list) || [])
            .filter((x) => x && x.url)
            .slice()
            .sort((a, b) => (Number(b.resolution) || 0) - (Number(a.resolution) || 0))
            .map((x) => ({
                name: x.resolutionName ? `${x.resolutionName} ${x.resolution}P` : `${x.resolution}P`,
                url: toProxyPlayUrl(String(x.url), context),
            }));

        if (!urls.length) throw new Error("播放接口未返回可用地址");
        logInfo(`[play] 解析成功: 清晰度=${urls.length}, 首个=${urls[0].name}, 反代=${!DIRECT_PLAY && urls[0].url.includes(PROXY_PATH)}`);
        return { urls, flag, header, parse: 0 };
    } catch (e) {
        logError(`[play] 失败: ${e.message}`);
        return { urls: [], flag, header, parse: 0 };
    }
}

module.exports = { home, category, detail, search, play };
runner.run(module.exports);
