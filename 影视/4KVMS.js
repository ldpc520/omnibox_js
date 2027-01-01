// @name 4k影视
// @description 4kvms.net 影视采集源：支持首页、分类筛选、搜索、详情、播放解析
// @version 1.0.1
// @downloadURL https://github.com/Silent1566/OmniBox-Spider/raw/refs/heads/main/影视/采集/4kvms.js
// @indexs: 1

const crypto = require("crypto");
const OmniBox = require("omnibox_sdk");
const runner = require("spider_runner");

const SITE_HOST = (process.env.FOURKVMS_HOST || "https://www.4kvms.net").replace(/\/+$/, "");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const PLAY_KEY_SEED = "nbmovie2024secretkey";

const CLASS_LIST = [
    { type_id: "1", type_name: "电影" },
    { type_id: "2", type_name: "电视剧" },
    { type_id: "3", type_name: "动漫" },
    { type_id: "4", type_name: "综艺" },
];
const CLASSIFY_NAME = {
    "1": "电影",
    "2": "电视剧",
    "3": "动漫",
    "4": "综艺",
};

const memCache = new Map();

function logInfo(message) {
    try {
        OmniBox.log("info", `[4kvms] ${message}`);
    } catch (_) {}
}

function logError(message) {
    try {
        OmniBox.log("error", `[4kvms] ${message}`);
    } catch (_) {}
}

function defaultHeaders(extra = {}) {
    return {
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        ...extra,
    };
}

async function fetchText(url, options = {}) {
    const res = await OmniBox.request(url, {
        method: options.method || "GET",
        headers: defaultHeaders(options.headers || {}),
        body: options.body,
    });
    const body = res && res.body != null ? String(res.body) : "";
    if (!res || res.statusCode !== 200) {
        throw new Error(`HTTP ${res ? res.statusCode : "unknown"}: ${body.slice(0, 160)}`);
    }
    return body;
}

function hashKey(url) {
    return crypto.createHash("md5").update(String(url)).digest("hex");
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

async function sdkCacheGet(key) {
    try {
        if (typeof OmniBox.getCache === "function") {
            return await OmniBox.getCache(key);
        }
    } catch (_) {}
    return null;
}

async function sdkCacheSet(key, value, ttl) {
    try {
        if (typeof OmniBox.setCache === "function") {
            await OmniBox.setCache(key, value, ttl);
        }
    } catch (_) {}
}

async function fetchHtmlCached(url, ttl = 300, prefix = "page", headers = {}) {
    const useCache = ttl > 0 && process.env.FOURKVMS_CACHE !== "0";
    const key = `4kvms:${prefix}:${hashKey(url)}`;
    if (useCache) {
        const fromMem = cacheGetMemory(key);
        if (typeof fromMem === "string" && fromMem.length > 100) return fromMem;
        const fromSdk = await sdkCacheGet(key);
        if (typeof fromSdk === "string" && fromSdk.length > 100) {
            memCache.set(key, { value: fromSdk, expireAt: Date.now() + ttl * 1000 });
            return fromSdk;
        }
    }
    const html = await fetchText(url, { headers });
    if (useCache && html) {
        memCache.set(key, { value: html, expireAt: Date.now() + ttl * 1000 });
        await sdkCacheSet(key, html, ttl);
    }
    return html;
}

function decodeHtml(str = "") {
    return String(str)
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(parseInt(num, 10)))
        .replace(/&nbsp;/gi, " ")
        .replace(/&quot;/gi, '"')
        .replace(/&apos;|&#39;/gi, "'")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&amp;/gi, "&");
}

function cleanText(html = "") {
    return decodeHtml(String(html).replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ")
        .trim();
}

function normalizePic(url = "") {
    let pic = decodeHtml(String(url).trim());
    if (!pic) return "";
    if (pic.startsWith("//")) pic = `https:${pic}`;
    if (pic.startsWith("/")) pic = `${SITE_HOST}${pic}`;
    return pic;
}

function parseMeta(html) {
    const meta = {};
    const tagRe = /<meta\b[^>]*>/gi;
    let m;
    while ((m = tagRe.exec(html))) {
        const tag = m[0];
        const nameMatch = tag.match(/\b(?:name|property|itemprop)="([^"]+)"/i);
        const contentMatch = tag.match(/\bcontent="([^"]*)"/i);
        if (nameMatch && contentMatch) {
            meta[nameMatch[1].toLowerCase()] = decodeHtml(contentMatch[1]);
        }
    }
    return meta;
}

/**
 * 从列表页 HTML 中提取影片卡片
 */
function parseCards(html) {
    const list = [];
    const seen = new Set();
    const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = anchorRe.exec(html))) {
        const attrs = m[1] || "";
        const inner = m[2] || "";
        if (!/data-vod\s*=/.test(attrs)) continue;
        const hrefMatch = attrs.match(/href="\/play\/([A-Za-z0-9_-]+)"/);
        if (!hrefMatch) continue;
        const slug = hrefMatch[1];
        if (seen.has(slug)) continue;

        let title = "";
        let pic = "";
        const imgMatch = inner.match(/<img\b[^>]*>/i);
        if (imgMatch) {
            const imgTag = imgMatch[0];
            const altMatch = imgTag.match(/\balt="([^"]*)"/i);
            if (altMatch) title = decodeHtml(altMatch[1]).trim();
            const srcMatch = imgTag.match(/\bdata-src="([^"]*)"/i)
                || imgTag.match(/\bdata-original="([^"]*)"/i)
                || imgTag.match(/\bsrc="([^"]*)"/i);
            if (srcMatch) pic = normalizePic(srcMatch[1]);
        }
        if (!pic || /placeholder|loading\./i.test(pic)) {
            const cardImg = inner.match(/data-src="([^"]+)"/i);
            if (cardImg) pic = normalizePic(cardImg[1]);
        }
        if (!title) {
            const hMatch = inner.match(/<h[1-4]\b[^>]*>([\s\S]*?)<\/h[1-4]>/i);
            if (hMatch) title = cleanText(hMatch[1]);
        }
        if (!title) continue;

        let year = "";
        const yearMatch = inner.match(/class="[^"]*top-2 left-2[^"]*"[^>]*>\s*(\d{4})\s*</i);
        if (yearMatch) year = yearMatch[1];

        let remarks = "";
        const remarkMatch = inner.match(/class="[^"]*top-2 right-2[^"]*"[^>]*>\s*([^<]{1,16}?)\s*</i);
        if (remarkMatch) remarks = cleanText(remarkMatch[1]);

        let score = "";
        const scoreMatch = inner.match(/ri-star-fill[\s\S]{0,80}?<\/svg>\s*([0-9]+(?:\.[0-9]+)?)/i);
        if (scoreMatch) score = scoreMatch[1];

        seen.add(slug);
        list.push({
            vod_id: slug,
            vod_name: title,
            vod_pic: normalizePic(pic),
            type_id: "",
            type_name: "",
            vod_remarks: remarks,
            vod_year: year,
            vod_douban_score: score,
        });
    }
    return list;
}

/**
 * 解析筛选页的筛选项（地区 / 类型 / 年份 / 标签 / 排序）
 */
function parseFilterOptions(html) {
    const options = { areas: [], types: [], years: [], tags: [], sort_by: [] };
    const seen = new Set();
    const linkRe = /<a\b[^>]*href="\?([a-z_]+)=([^"&]+)(?:&amp;[^"]*)?"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = linkRe.exec(html))) {
        const key = m[1];
        const value = m[2];
        const label = cleanText(m[3]);
        if (!(key in options) || !label || label === "下一页" || label === "上一页") continue;
        const uniq = `${key}:${value}`;
        if (seen.has(uniq)) continue;
        seen.add(uniq);
        options[key].push({ name: label, value, sort: options[key].length });
    }
    for (const key of Object.keys(options)) {
        options[key].sort((a, b) => a.sort - b.sort).forEach((item) => delete item.sort);
    }
    return options;
}

function buildFiltersFromHtml(html) {
    const parsed = parseFilterOptions(html || "");
    const withAll = (items, allName) => {
        const result = [{ name: allName, value: "" }];
        for (const item of items || []) {
            if (!item.value || !item.name) continue;
            if (result.some((x) => String(x.value) === String(item.value))) continue;
            result.push({ name: item.name, value: String(item.value) });
        }
        return result;
    };

    const areas = withAll(parsed.areas, "全部地区");
    const types = withAll(parsed.types, "全部类型");
    const years = withAll(parsed.years, "全部年份");
    const tags = withAll(parsed.tags, "全部标签");

    let sortOptions = (parsed.sort_by || []).filter((x) => x.value && x.name);
    if (!sortOptions.length) {
        sortOptions = [
            { name: "最新上映", value: "update_time" },
            { name: "最受欢迎", value: "hits" },
            { name: "评分最高", value: "score" },
        ];
    }

    const filters = [
        { key: "areas", name: "地区", init: "", value: areas },
        { key: "types", name: "类型", init: "", value: types },
        { key: "years", name: "年份", init: "", value: years },
        { key: "tags", name: "标签", init: "", value: tags },
        { key: "sort_by", name: "排序", init: "update_time", value: sortOptions.map((x) => ({ name: x.name, value: String(x.value) })) },
    ];

    const byCategory = {};
    for (const item of CLASS_LIST) byCategory[item.type_id] = filters;
    return byCategory;
}

function pickFilter(filters, key) {
    if (!filters || typeof filters !== "object") return "";
    let value = filters[key];
    if (Array.isArray(value)) value = value[0];
    if (value && typeof value === "object") value = value.value ?? value.val ?? value.id ?? "";
    if (value == null) return "";
    return String(value).trim();
}

function normalizeFilters(raw) {
    if (!raw) return {};
    if (typeof raw === "string") {
        try {
            return JSON.parse(raw);
        } catch (_) {
            return {};
        }
    }
    return typeof raw === "object" ? raw : {};
}

async function getFiltersCached() {
    const cacheKey = "4kvms:filters:v1";
    const cached = cacheGetMemory(cacheKey);
    if (cached) return cached;
    const sdkCached = await sdkCacheGet(cacheKey);
    if (sdkCached && typeof sdkCached === "object") {
        memCache.set(cacheKey, { value: sdkCached, expireAt: Date.now() + 6 * 3600 * 1000 });
        return sdkCached;
    }
    const html = await fetchHtmlCached(`${SITE_HOST}/filter`, 6 * 3600, "filter");
    const filters = buildFiltersFromHtml(html);
    memCache.set(cacheKey, { value: filters, expireAt: Date.now() + 6 * 3600 * 1000 });
    await sdkCacheSet(cacheKey, filters, 6 * 3600);
    return filters;
}

async function home(params, context) {
    try {
        logInfo(`[home] 开始 from=${(context && context.from) || "web"}`);
        const url = `${SITE_HOST}/filter`;
        const html = await fetchHtmlCached(url, 300, "home");
        const list = parseCards(html);
        let filters = {};
        try {
            filters = await getFiltersCached();
        } catch (e) {
            filters = buildFiltersFromHtml(html);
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
        const categoryId = String(params.categoryId || params.typeId || params.type_id || "1");
        const page = Math.max(1, parseInt(params.page || 1, 10) || 1);
        const rawFilters = normalizeFilters(params.filters || params.extend || params.ext || params.filter);
        const areas = pickFilter(rawFilters, "areas");
        const types = pickFilter(rawFilters, "types");
        const years = pickFilter(rawFilters, "years");
        const tags = pickFilter(rawFilters, "tags");
        const sortBy = pickFilter(rawFilters, "sort_by") || "update_time";

        const qs = new URLSearchParams();
        if (categoryId && categoryId !== "0") qs.set("classify", categoryId);
        if (areas && areas !== "0") qs.set("areas", areas);
        if (types && types !== "0") qs.set("types", types);
        if (years && years !== "0") qs.set("years", years);
        if (tags && tags !== "0") qs.set("tags", tags);
        if (sortBy) {
            qs.set("sort_by", sortBy);
            qs.set("order", "desc");
        }
        qs.set("page", String(page));
        const url = `${SITE_HOST}/filter?${qs.toString()}`;
        logInfo(`[category] categoryId=${categoryId}, page=${page}, url=${url}`);

        const html = await fetchHtmlCached(url, 300, "category");
        let list = parseCards(html);
        const typeName = CLASSIFY_NAME[categoryId] || "";
        list = list.map((item) => ({ ...item, type_id: categoryId, type_name: typeName }));

        const pageCountMatch = html.match(/共\s*(\d+)\s*页/);
        const totalMatch = html.match(/共\s*(\d+)\s*个结果/);
        const pagecount = pageCountMatch ? parseInt(pageCountMatch[1], 10) : (list.length ? page : 0);
        const total = totalMatch ? parseInt(totalMatch[1], 10) : list.length;
        logInfo(`[category] 返回列表=${list.length}, pagecount=${pagecount}, total=${total}`);
        return { page, pagecount, total, list };
    } catch (e) {
        logError(`[category] 失败: ${e.message}`);
        return { page: 1, pagecount: 0, total: 0, list: [] };
    }
}

function parseEpisodesFromHtml(html) {
    const groups = new Map();
    const seen = new Set();
    const tagRe = /<a\b([^>]*)>/gi;
    let m;
    while ((m = tagRe.exec(html))) {
        const attrs = m[1] || "";
        if (attrs.indexOf("handleEpisodeClick") === -1) continue;
        const hrefMatch = attrs.match(/href="\/play\/([A-Za-z0-9_-]+)"/);
        const clickMatch = attrs.match(/handleEpisodeClick\(\s*\$el\.getAttribute\(['"]href['"]\)\s*,\s*['"](\d+)['"]\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/);
        if (!hrefMatch || !clickMatch) continue;
        const slug = hrefMatch[1];
        const dataid = clickMatch[1];
        const lineNo = parseInt(clickMatch[2], 10) || 1;
        const episodeNo = parseInt(clickMatch[3], 10) || 1;
        const dedupeKey = `${lineNo}:${episodeNo}:${dataid}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        if (!groups.has(lineNo)) groups.set(lineNo, []);
        groups.get(lineNo).push({ slug, dataid, episodeNo });
    }

    // 兜底：页面结构变化时，直接从带 dataid 的剧集链接提取
    if (!groups.size) {
        const fallbackRe = /<a\b([^>]*href="\/play\/([A-Za-z0-9_-]+)"[^>]*dataid="(\d+)"[^>]*)>/gi;
        let fm;
        while ((fm = fallbackRe.exec(html))) {
            const slug = fm[2];
            const dataid = fm[3];
            const epNoMatch = fm[1].match(/data-episode="(\d+)"/);
            const episodeNo = epNoMatch ? parseInt(epNoMatch[1], 10) : 1;
            if (!groups.has(1)) groups.set(1, []);
            groups.get(1).push({ slug, dataid, episodeNo });
        }
    }

    const sources = [];
    const lineNos = Array.from(groups.keys()).sort((a, b) => a - b);
    lineNos.forEach((lineNo, idx) => {
        const items = groups.get(lineNo).slice().sort((a, b) => a.episodeNo - b.episodeNo);
        const episodes = items.map((item) => ({
            name: items.length > 1 ? `第${item.episodeNo}集` : "正片",
            playId: `${item.dataid}|${item.slug}`,
            _rawName: `第${item.episodeNo}集`,
            _fid: `${item.dataid}|${item.slug}`,
        }));
        sources.push({ name: `线路${idx + 1}`, episodes });
    });
    return sources;
}

async function detail(params, context) {
    try {
        const videoId = String(params.videoId || params.vodId || params.id || "").trim();
        if (!videoId) return { list: [] };
        let slug = videoId;
        const playMatch = slug.match(/\/play\/([A-Za-z0-9_-]+)/);
        if (playMatch) slug = playMatch[1];
        const url = `${SITE_HOST}/play/${slug}`;
        logInfo(`[detail] videoId=${videoId}, url=${url}`);

        const html = await fetchHtmlCached(url, 600, "detail");
        const meta = parseMeta(html);
        const kwParts = String(meta.keywords || "").split(",").map((s) => s.trim());

        let title = kwParts.length > 1 ? kwParts[1] : "";
        if (!title) {
            const h1Match = html.match(/<h1\b[^>]*class="[^"]*text-xl[^"]*"[^>]*>([\s\S]*?)<\/h1>/i);
            if (h1Match) title = cleanText(h1Match[1]);
        }
        if (!title && meta["og:title"]) {
            title = meta["og:title"].replace(/\s*[-–]\s*第\s*\d+\s*集.*$/i, "").trim();
        }
        if (!title) {
            logInfo(`[detail] 未解析到标题，可能页面不存在: ${slug}`);
            return { list: [] };
        }

        const info = {};
        const infoRe = /<div\b[^>]*class="[^"]*col-span-1[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<div\b[^>]*class="[^"]*col-span-2[^"]*"[^>]*>([\s\S]*?)<\/div>/gi;
        let im;
        while ((im = infoRe.exec(html))) {
            const label = cleanText(im[1]);
            const value = cleanText(im[2]);
            if (label && value && !info[label]) info[label] = value;
        }

        const sources = parseEpisodesFromHtml(html);
        const totalEpisodes = sources.reduce((sum, s) => sum + (s.episodes ? s.episodes.length : 0), 0);
        if (!sources.length) {
            logInfo(`[detail] 未解析到线路/剧集: ${slug}`);
        }

        let year = kwParts.length > 2 && /^\d{4}$/.test(kwParts[2]) ? kwParts[2] : "";
        if (!year && info["上映"]) {
            const ym = info["上映"].match(/(\d{4})/);
            if (ym) year = ym[1];
        }

        let score = "";
        const scoreMatch = html.match(/ri-star-fill[\s\S]{0,120}?<\/svg>\s*([0-9]+(?:\.[0-9]+)?)/i);
        if (scoreMatch) score = scoreMatch[1];

        const cleanSources = sources.map((src) => ({
            name: src.name,
            episodes: (src.episodes || []).map((ep) => ({ name: ep.name, playId: ep.playId })),
        }));

        const vod = {
            vod_id: slug,
            vod_name: title,
            vod_pic: normalizePic(meta["og:image"] || ""),
            type_name: info["类型"] || "",
            vod_year: year,
            vod_area: info["地区"] || "",
            vod_actor: info["主演"] || "",
            vod_director: info["导演"] || "",
            vod_content: meta.description || "",
            vod_remarks: totalEpisodes > 1 ? `共${totalEpisodes}集` : (info["片长"] || ""),
            vod_douban_score: score,
            vod_play_sources: cleanSources,
        };
        logInfo(`[detail] slug=${slug}, title=${title}, 线路=${cleanSources.length}, 剧集=${totalEpisodes}`);
        return { list: [vod] };
    } catch (e) {
        logError(`[detail] 失败: ${e.message}`);
        return { list: [] };
    }
}

function safeJson(value) {
    try {
        return JSON.stringify(value);
    } catch (_) {
        return String(value);
    }
}

function normalizeKeyword(raw) {
    let kw = String(raw == null ? "" : raw).trim();
    // 兼容宿主传入已被 URL 编码的关键词（如 %E7%88%B1 或双重编码），避免二次编码导致搜不到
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
        const url = `${SITE_HOST}/search?q=${encodeURIComponent(keyword)}`;
        logInfo(`[search] keyword=${keyword}, page=${page}, url=${url}`);

        const html = await fetchHtmlCached(url, 120, "search");
        const startIdx = html.indexOf("搜索结果");
        const scope = startIdx >= 0 ? html.slice(startIdx) : html;
        const list = parseCards(scope);

        let total = list.length;
        const totalMatch = cleanText(html).match(/找到\s*(\d+)\s*个结果/);
        if (totalMatch) total = parseInt(totalMatch[1], 10);
        const pagecount = list.length ? 1 : 0;
        logInfo(`[search] 返回列表=${list.length}, total=${total}`);
        return { page, pagecount, total, list };
    } catch (e) {
        logError(`[search] 失败: ${e.message}`);
        return { page: 1, pagecount: 0, total: 0, list: [] };
    }
}

function parsePlayId(raw) {
    let text = String(raw || "").trim();
    if (!text) return { dataid: "", slug: "" };
    if (text.includes("|||")) text = text.split("|||")[0];
    if (text.startsWith("http")) {
        const m = text.match(/\/play\/([A-Za-z0-9_-]+)/);
        return { dataid: "", slug: m ? m[1] : "" };
    }
    if (text.includes("|")) {
        const parts = text.split("|");
        return { dataid: parts[0].replace(/[^0-9]/g, ""), slug: parts.slice(1).join("|").replace(/^\/play\//, "") };
    }
    if (text.includes("@")) {
        const parts = text.split("@");
        return { dataid: parts[0].replace(/[^0-9]/g, ""), slug: parts[1].replace(/^\/play\//, "") };
    }
    if (text.includes("/play/")) {
        const m = text.match(/\/play\/([A-Za-z0-9_-]+)/);
        return { dataid: "", slug: m ? m[1] : "" };
    }
    if (/^\d+$/.test(text)) return { dataid: text, slug: "" };
    return { dataid: "", slug: text.replace(/^\/+/, "") };
}

function buildPlayKey(userlink) {
    if (!userlink || userlink === "0") return "0";
    const keyBuf = Buffer.from(PLAY_KEY_SEED, "utf8");
    const src = Buffer.from(String(userlink), "utf8");
    const out = Buffer.alloc(src.length);
    for (let i = 0; i < src.length; i++) {
        out[i] = src[i] ^ keyBuf[i % keyBuf.length];
    }
    return out.toString("base64");
}

function buildSign(dataid, slug, t) {
    return crypto
        .createHmac("sha256", String(slug))
        .update(`${dataid}:${t}:${slug}`)
        .digest("hex")
        .slice(0, 32);
}

function extractUserlink(html) {
    const m = html.match(/userlink\s*:\s*'([^']*)'/)
        || html.match(/userlink\s*:\s*"([^"]*)"/)
        || html.match(/window\.myuserlink\s*=\s*['"]([^'"]*)['"]/);
    return m ? decodeHtml(m[1]) : "0";
}

async function play(params, context) {
    const flag = params.flag || "play";
    const header = {
        "User-Agent": UA,
        "Referer": `${SITE_HOST}/`,
        "Origin": SITE_HOST,
    };
    try {
        let { dataid, slug } = parsePlayId(params.playId);
        logInfo(`[play] playId=${params.playId}, dataid=${dataid}, slug=${slug}, from=${(context && context.from) || "web"}`);
        if (!slug) throw new Error("缺少播放页 slug");

        const pageUrl = `${SITE_HOST}/play/${slug}`;
        const html = await fetchText(pageUrl, { headers: { Referer: `${SITE_HOST}/` } });
        if (!dataid) {
            const sources = parseEpisodesFromHtml(html);
            let matched = null;
            for (const src of sources) {
                for (const ep of src.episodes || []) {
                    if (ep.playId && ep.playId.endsWith(`|${slug}`)) {
                        matched = ep;
                        break;
                    }
                }
                if (matched) break;
            }
            if (!matched && sources.length && sources[0].episodes && sources[0].episodes.length) {
                matched = sources[0].episodes[0];
            }
            if (matched && matched.playId) {
                dataid = matched.playId.split("|")[0];
            }
        }
        if (!dataid) throw new Error("缺少 dataid");

        let userlink = extractUserlink(html);
        if (!userlink || userlink === "0") {
            try {
                const homeHtml = await fetchText(`${SITE_HOST}/`, { headers: { Referer: `${SITE_HOST}/` } });
                const homeUserlink = extractUserlink(homeHtml);
                if (homeUserlink && homeUserlink !== "0") userlink = homeUserlink;
            } catch (_) {}
        }
        logInfo(`[play] 获取页面 token 成功, userlinkLength=${userlink.length}`);

        const t = String(Date.now());
        const s = buildSign(dataid, slug, t);
        const k = buildPlayKey(userlink);
        const apiUrl = `${SITE_HOST}/video/play?p=${encodeURIComponent(dataid)}&v=${encodeURIComponent(slug)}&q=1080&s=${s}&t=${t}&k=${encodeURIComponent(k)}`;
        logInfo(`[play] 请求播放接口: p=${dataid}, v=${slug}, t=${t}, s=${s}`);

        const res = await OmniBox.request(apiUrl, {
            method: "GET",
            headers: defaultHeaders({
                Referer: pageUrl,
                Accept: "application/json, text/plain, */*",
            }),
        });
        const body = res && res.body != null ? String(res.body) : "";
        if (!res || res.statusCode !== 200) {
            throw new Error(`播放接口 HTTP ${res ? res.statusCode : "unknown"}: ${body.slice(0, 160)}`);
        }
        let data;
        try {
            data = JSON.parse(body || "{}");
        } catch (_) {
            throw new Error(`播放接口返回非 JSON: ${body.slice(0, 160)}`);
        }
        if (data.code !== 200 || !data.data) {
            throw new Error(data.message || "获取播放地址失败");
        }

        const qualityList = Array.isArray(data.data.quality_urls) ? data.data.quality_urls : [];
        const urls = [];
        qualityList.forEach((item, idx) => {
            if (!item || !item.url) return;
            let playUrl = String(item.url).trim();
            if (playUrl.startsWith("//")) playUrl = `https:${playUrl}`;
            if (playUrl.startsWith("/")) playUrl = `${SITE_HOST}${playUrl}`;
            if (!/^https?:\/\//i.test(playUrl)) return;
            const qualityName = [item.title, item.description].filter(Boolean).join(" ").trim();
            urls.push({
                name: qualityName || `线路${idx + 1}`,
                url: playUrl,
            });
        });

        if (!urls.length) {
            throw new Error("播放接口未返回可用地址（该资源可能需要会员或已失效）");
        }
        logInfo(`[play] 解析成功: 清晰度=${urls.length}, 首个=${urls[0].name}`);
        return { urls, flag, header, parse: 0 };
    } catch (e) {
        logError(`[play] 失败: ${e.message}`);
        return { urls: [], flag, header, parse: 0 };
    }
}

module.exports = { home, category, detail, search, play };
runner.run(module.exports);
