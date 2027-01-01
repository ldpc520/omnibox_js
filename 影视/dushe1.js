// @name 毒舌电影
// @description 毒舌电影(dushe1.app)影视源：支持首页、分类筛选、搜索、详情、播放解析
// @version 1.0.1
// @downloadURL https://github.com/Silent1566/OmniBox-Spider/raw/refs/heads/main/影视/采集/dushe1.js
// @indexs: 1

const crypto = require("crypto");
const OmniBox = require("omnibox_sdk");
const runner = require("spider_runner");

const SITE_HOST = (process.env.DUSHE1_HOST || "https://www.dushe1.app").replace(/\/+$/, "");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SEARCH_PAGE_SIZE = 18;
const SHOW_PAGE_SIZE = 18;
const MAX_DETAIL_SOURCES = 8;

const CLASS_LIST = [
    { type_id: "1", type_name: "电影" },
    { type_id: "2", type_name: "连续剧" },
    { type_id: "3", type_name: "动漫" },
    { type_id: "4", type_name: "综艺纪录" },
    { type_id: "6", type_name: "短剧" },
];

const CLASS_NAME = {
    "1": "电影",
    "2": "连续剧",
    "3": "动漫",
    "4": "综艺纪录",
    "6": "短剧",
};

const memCache = new Map();

function logInfo(message) {
    try {
        OmniBox.log("info", `[dushe1] ${message}`);
    } catch (_) {}
}

function logError(message) {
    try {
        OmniBox.log("error", `[dushe1] ${message}`);
    } catch (_) {}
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

function decodeEntities(text) {
    return String(text == null ? "" : text)
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
            try { return String.fromCodePoint(parseInt(hex, 16)); } catch (_) { return ""; }
        })
        .replace(/&#(\d+);/g, (_, dec) => {
            try { return String.fromCodePoint(parseInt(dec, 10)); } catch (_) { return ""; }
        })
        .trim();
}

function stripTags(text) {
    return decodeEntities(String(text || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " "));
}

function normalizePic(url) {
    let pic = String(url || "").trim();
    if (!pic) return "";
    if (/logo_placeholder|logo_horizontal|noneCoverImg/i.test(pic)) return "";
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
 * 抓取 HTML，带 UA/Referer 并手动跟随 3xx；站点对默认 curl UA 直接返回 403。
 */
async function fetchHtml(url, options = {}) {
    const ttl = options.ttl || 0;
    const tag = options.tag || "html";
    const force = !!options.force;
    const cacheKey = `dushe1:${tag}:${hashKey(url)}`;
    const useCache = ttl > 0 && !force && process.env.DUSHE1_CACHE !== "0";

    if (useCache) {
        const fromMem = cacheGetMem(cacheKey);
        if (fromMem !== null && fromMem !== undefined) return fromMem;
        const fromSdk = await cacheGetSdk(cacheKey);
        if (fromSdk !== null && fromSdk !== undefined) {
            memCache.set(cacheKey, { value: fromSdk, expireAt: Date.now() + ttl * 1000 });
            return fromSdk;
        }
    }

    let currentUrl = url;
    let cookieHeader = "";
    let res = null;
    for (let hop = 0; hop <= 4; hop++) {
        const headers = {
            "User-Agent": UA,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9",
            "Referer": `${SITE_HOST}/`,
        };
        if (cookieHeader) headers.Cookie = cookieHeader;
        res = await OmniBox.request(currentUrl, { method: "GET", headers });
        cookieHeader = collectCookie(cookieHeader, res);
        const status = res ? Number(res.statusCode) : 0;
        const location = res && res.headers ? (res.headers.location || res.headers.Location || "") : "";
        if (status >= 300 && status < 400 && location) {
            currentUrl = resolveLocation(location, currentUrl);
            continue;
        }
        break;
    }
    const body = res && res.body != null ? String(res.body) : "";
    if (!res || res.statusCode !== 200) {
        throw new Error(`HTTP ${res ? res.statusCode : "unknown"}: ${body.slice(0, 120)}`);
    }
    if (useCache) {
        memCache.set(cacheKey, { value: body, expireAt: Date.now() + ttl * 1000 });
        await cacheSetSdk(cacheKey, body, ttl);
    }
    return body;
}

function extractPic(block) {
    const re = /data-original="([^"]+)"/g;
    let m;
    while ((m = re.exec(block))) {
        const pic = normalizePic(decodeEntities(m[1]));
        if (pic) return pic;
    }
    return "";
}

function extractCardTitle(block) {
    let m = block.match(/<div class="carousel-item-title"[^>]*>([\s\S]*?)<\/div>/i);
    if (m) return decodeEntities(stripTags(m[1]));
    m = block.match(/<div class="title"[^>]*>([\s\S]*?)<\/div>/i);
    if (m) return decodeEntities(stripTags(m[1]));
    const titles = [];
    const tre = /<div class="v-item-title"([^>]*)>([\s\S]*?)<\/div>/gi;
    while ((m = tre.exec(block))) {
        if (/display:\s*none/i.test(m[1])) continue;
        const title = decodeEntities(stripTags(m[2]));
        if (title) titles.push(title);
    }
    return titles[0] || "";
}

function extractCardRemarks(block) {
    let m = block.match(/<div class="v-item-bottom"[^>]*>([\s\S]*?)<\/div>/i);
    if (m) {
        const text = stripTags(m[1]);
        if (text && text !== "undefined") return text;
    }
    m = block.match(/<div class="carousel-item-tags"[^>]*>([\s\S]*?)<\/div>/i);
    if (m) return stripTags(m[1]).replace(/\s*\/\s*/g, "/").trim();
    m = block.match(/<div class="v-item-top-left"[^>]*>([\s\S]*?)<\/div>/i);
    if (m) return stripTags(m[1]);
    return "";
}

/**
 * 通用卡片解析：首页轮播、频道 v-item、搜索 search-result-item 共用 /detail/{id}.html 链接
 */
function parseCards(html, limit = 60) {
    const list = [];
    const seen = new Set();
    const re = /<a[^>]+href="\/detail\/(\d+)\.html"[^>]*class="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(html))) {
        const id = m[1];
        if (!id || seen.has(id)) continue;
        const block = m[3];
        const name = extractCardTitle(block);
        if (!name) continue;
        seen.add(id);
        const item = {
            vod_id: id,
            vod_name: name,
            vod_pic: extractPic(block),
            vod_remarks: extractCardRemarks(block),
        };
        list.push(item);
        if (list.length >= limit) break;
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

/**
 * 搜索接口需要 t 参数（首页/各页动态生成的时效令牌），从首页热词链接中提取并缓存。
 */
async function getSearchToken(force = false) {
    const html = await fetchHtml(`${SITE_HOST}/`, { ttl: 300, tag: "home-token", force });
    const m = html.match(/\/search\?k=[^"&]*&amp;t=([^"&]+)/i)
        || html.match(/\/search\?k=[^"&]*&t=([^"&]+)/i)
        || html.match(/[?&]t=([A-Za-z0-9%+/=]{12,})/i);
    return m ? decodeURIComponent(m[1]) : "";
}

async function home(params, context) {
    try {
        logInfo(`[home] 开始 from=${(context && context.from) || "web"}`);
        const html = await fetchHtml(`${SITE_HOST}/`, { ttl: 300, tag: "home" });
        const list = parseCards(html, 60);
        logInfo(`[home] 返回分类=${CLASS_LIST.length}, 列表=${list.length}`);
        return { class: CLASS_LIST, list };
    } catch (e) {
        logError(`[home] 失败: ${e.message}`);
        return { class: CLASS_LIST, list: [] };
    }
}

function resolveTypeId(raw) {
    const text = String(raw == null ? "" : raw).trim();
    if (CLASS_NAME[text]) return text;
    for (const item of CLASS_LIST) {
        if (item.type_name === text) return item.type_id;
    }
    if (/^\d+$/.test(text)) return text;
    return "1";
}

async function category(params, context) {
    try {
        const typeId = resolveTypeId(params.categoryId || params.typeId || params.type_id);
        const page = Math.max(1, parseInt(params.page || 1, 10) || 1);
        const url = `${SITE_HOST}/show/${typeId}-----3-${page}.html`;
        logInfo(`[category] typeId=${typeId}, type=${CLASS_NAME[typeId] || ""}, page=${page}`);
        const html = await fetchHtml(url, { ttl: 300, tag: "category" });
        const list = parseCards(html, SHOW_PAGE_SIZE);
        const hasNext = /class="page-item-next"/i.test(html);
        const pagecount = hasNext ? Math.max(page + 1, 20) : page;
        const total = page === 1 && !hasNext ? list.length : pagecount * SHOW_PAGE_SIZE;
        logInfo(`[category] 返回列表=${list.length}, hasNext=${hasNext}, pagecount=${pagecount}`);
        return { page, pagecount, total, list };
    } catch (e) {
        logError(`[category] 失败: ${e.message}`);
        return { page: 1, pagecount: 0, total: 0, list: [] };
    }
}

function parseSearchResults(html, keyword) {
    const list = [];
    const seen = new Set();
    const re = /<a[^>]+href="\/detail\/(\d+)\.html"[^>]*class="search-result-item"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(html))) {
        const id = m[1];
        if (!id || seen.has(id)) continue;
        const block = m[2];
        const name = extractCardTitle(block);
        if (!name) continue;
        seen.add(id);
        const typeMatch = block.match(/<div class="search-result-item-header"[^>]*>\s*<div>([^<]+)<\/div>/i);
        const tagsMatch = block.match(/<div class="tags"[^>]*>([\s\S]*?)<\/div>/i);
        const tags = tagsMatch ? stripTags(tagsMatch[1]).split("/").map((x) => x.trim()).filter(Boolean) : [];
        const year = tags.find((x) => /^\d{4}$/.test(x)) || "";
        list.push({
            vod_id: id,
            vod_name: name,
            vod_pic: extractPic(block),
            vod_remarks: tags.filter((x) => !/^\d{4}$/.test(x)).slice(0, 2).join(" "),
            vod_year: year,
            type_name: typeMatch ? stripTags(typeMatch[1]) : "",
        });
    }
    const totalMatch = html.match(/找到<span class="highlight-text">\s*(\d+)\s*<\/span>/i);
    const total = totalMatch ? parseInt(totalMatch[1], 10) : list.length;
    const keywordMatch = html.match(/搜索"<span class="highlight-text">([^<]*)<\/span>"/i);
    return { list, total, keyword: keywordMatch ? decodeEntities(keywordMatch[1]) : keyword };
}

async function search(params, context) {
    try {
        let p = params;
        if (typeof p === "string") {
            try { p = JSON.parse(p); } catch (_) { p = { keyword: p }; }
        }
        p = p && typeof p === "object" ? p : {};
        logInfo(`[search] 入参=${JSON.stringify(params)}, from=${(context && context.from) || "web"}`);
        const keyword = normalizeKeyword(p.keyword || p.wd || p.kw || p.q || p.word || p.query || p.key || p.name || p.searchWord || "");
        const page = Math.max(1, parseInt(p.page || 1, 10) || 1);
        if (!keyword) return { page: 1, pagecount: 0, total: 0, list: [] };

        let token = "";
        let html = "";
        let parsed = null;
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                token = await getSearchToken(attempt > 0);
                if (!token) throw new Error("未取到搜索令牌 t");
                const url = `${SITE_HOST}/search?k=${encodeURIComponent(keyword)}&page=${page}&t=${encodeURIComponent(token)}`;
                html = await fetchHtml(url, { ttl: 0, tag: "search" });
                parsed = parseSearchResults(html, keyword);
                if (parsed.list.length > 0) break;
                logInfo(`[search] 第${attempt + 1}次结果为空，尝试刷新令牌`);
            } catch (e) {
                logInfo(`[search] 第${attempt + 1}次请求失败: ${e.message}`);
            }
        }
        if (!parsed) parsed = { list: [], total: 0, keyword };
        const pagecount = parsed.total > 0
            ? Math.ceil(parsed.total / SEARCH_PAGE_SIZE)
            : (parsed.list.length ? page : 0);
        logInfo(`[search] keyword=${parsed.keyword}, page=${page}, 列表=${parsed.list.length}, total=${parsed.total}`);
        return { page, pagecount, total: parsed.total, list: parsed.list };
    } catch (e) {
        logError(`[search] 失败: ${e.message}`);
        return { page: 1, pagecount: 0, total: 0, list: [] };
    }
}

function extractVodId(raw) {
    const text = String(raw == null ? "" : raw).trim();
    if (/^\d+$/.test(text)) return text;
    const m = text.match(/\/detail\/(\d+)/) || text.match(/(\d{2,})/);
    return m ? m[1] : "";
}

function parseDetailInfo(html) {
    const info = {};
    const re = /<div class="detail-info-row-side"[^>]*>([^<]+)<\/div>\s*<div class="detail-info-row-main"[^>]*>([\s\S]*?)<\/div>/gi;
    let m;
    while ((m = re.exec(html))) {
        const key = stripTags(m[1]).replace(/[:：]\s*$/, "");
        info[key] = stripTags(m[2]);
    }
    return info;
}

function parseSources(html, vodId) {
    const srcRe = /<a href="#" class="source-item[^"]*">\s*<span class="source-item-label">([^<]+)<\/span>\s*<span class="source-item-sublabel">([^<]*)<\/span>\s*<i class="source-item-num">(\d+)<\/i>\s*<\/a>/gi;
    const sourceNames = [];
    let sm;
    while ((sm = srcRe.exec(html))) {
        sourceNames.push({ name: decodeEntities(sm[1]), sub: decodeEntities(sm[2]), count: parseInt(sm[3], 10) || 0 });
    }
    const blockRe = /<div class="episode-list"[^>]*>([\s\S]*?)<\/div>/gi;
    const blocks = [];
    let bm;
    while ((bm = blockRe.exec(html))) blocks.push(bm[1]);

    const sources = [];
    const limit = Math.min(sourceNames.length, blocks.length, MAX_DETAIL_SOURCES);
    for (let i = 0; i < limit; i++) {
        const meta = sourceNames[i];
        const episodes = [];
        const epRe = /<a\s+href="\/play\/(\d+)-(\d+)-(\d+)\.html"[^>]*>([\s\S]*?)<\/a>/gi;
        let em;
        while ((em = epRe.exec(blocks[i]))) {
            const epName = decodeEntities(stripTags(em[4]));
            if (!epName) continue;
            episodes.push({
                name: epName,
                playId: `${em[1]}|${em[2]}|${em[3]}`,
            });
        }
        if (!episodes.length) continue;
        const label = meta.sub ? `${meta.name}（${meta.sub}）` : meta.name;
        sources.push({ name: decodeEntities(label), episodes });
    }
    return sources;
}

async function detail(params, context) {
    try {
        const videoId = extractVodId(params.videoId ?? params.id ?? params.vodId ?? params.video_id);
        logInfo(`[detail] videoId=${JSON.stringify(params.videoId)}, id=${videoId}`);
        if (!videoId) return { list: [] };

        const html = await fetchHtml(`${SITE_HOST}/detail/${videoId}.html`, { ttl: 600, tag: "detail" });
        let title = "";
        const titleRe = /<div class="detail-title">([\s\S]*?)<\/div>/i;
        const tm = html.match(titleRe);
        if (tm) {
            const strongs = [];
            const sre = /<strong>([\s\S]*?)<\/strong>/gi;
            let sm;
            while ((sm = sre.exec(tm[1]))) strongs.push(decodeEntities(stripTags(sm[1])));
            title = strongs.find((x) => x && !/𝕜|𝕪|𝕤|kekys/i.test(x)) || "";
        }
        if (!title) {
            const ht = html.match(/<title>([^<]*)<\/title>/i);
            if (ht) title = decodeEntities(ht[1].split("-")[0].trim());
        }

        const picMatch = html.match(/<div class="detail-pic"[^>]*>\s*<img[^>]+data-original="([^"]+)"/i);
        const descMatch = html.match(/<div class="detail-desc"[^>]*>([\s\S]*?)<\/div>/i);
        const tagsMatch = html.match(/<div class="detail-tags[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
        const tags = tagsMatch
            ? Array.from(tagsMatch[1].matchAll(/class="detail-tags-item"[^>]*>([^<]+)<\/a>/gi)).map((x) => decodeEntities(x[1]))
            : [];
        const year = tags.find((x) => /^\d{4}$/.test(x)) || "";
        const info = parseDetailInfo(html);
        const sources = parseSources(html, videoId);

        const vod = {
            vod_id: videoId,
            vod_name: title || videoId,
            vod_pic: normalizePic(picMatch ? decodeEntities(picMatch[1]) : ""),
            type_name: "",
            vod_year: year,
            vod_area: tags.find((x) => /中国大陆|中国香港|中国台湾|美国|韩国|日本|英国|法国|泰国/i.test(x)) || "",
            vod_actor: info["演员"] || "",
            vod_director: info["导演"] || "",
            vod_content: descMatch ? stripTags(descMatch[1]) : "",
            vod_remarks: info["备注"] || (sources[0] && sources[0].episodes.length ? `共${sources[0].episodes.length}集` : ""),
            vod_play_sources: sources,
        };
        logInfo(`[detail] id=${videoId}, title=${vod.vod_name}, 线路=${sources.length}, 首线集数=${sources[0] ? sources[0].episodes.length : 0}`);
        return { list: [vod] };
    } catch (e) {
        logError(`[detail] 失败: ${e.message}`);
        return { list: [] };
    }
}

/**
 * 上游 m3u8 常先 302 到另一个 IP/端口（如 21301 -> 11301），而 m3u8 内 ts 分片是相对路径。
 * 若直接把 302 前地址交给播放器，部分 TVBox 会把相对分片解析到错误节点（返回 "OK" 空内容），
 * 因此在 play() 内先解出最终地址再返回。
 */
async function resolveFinalUrl(src) {
    try {
        let current = src;
        for (let i = 0; i < 2; i++) {
            const res = await OmniBox.request(current, {
                method: "GET",
                headers: { "User-Agent": UA, "Range": "bytes=0-0", "Referer": `${SITE_HOST}/` },
            });
            const status = res ? Number(res.statusCode) : 0;
            const loc = res && res.headers ? (res.headers.location || res.headers.Location || "") : "";
            if (status >= 300 && status < 400 && loc) {
                current = resolveLocation(loc, current);
                continue;
            }
            break;
        }
        return current;
    } catch (_) {
        return src;
    }
}

function parsePlayId(raw) {
    const text = String(raw == null ? "" : raw).trim();
    const urlMatch = text.match(/\/play\/(\d+)-(\d+)-(\d+)\.html/);
    if (urlMatch) return { vodId: urlMatch[1], sid: urlMatch[2], eid: urlMatch[3] };
    const parts = text.split("|");
    if (parts.length >= 3 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1]) && /^\d+$/.test(parts[2])) {
        return { vodId: parts[0], sid: parts[1], eid: parts[2] };
    }
    const nums = text.match(/\d+/g) || [];
    if (nums.length >= 3) return { vodId: nums[0], sid: nums[1], eid: nums[2] };
    return { vodId: "", sid: "", eid: "" };
}

async function play(params, context) {
    const flag = params.flag || "play";
    // 上游已实测 TVBox 不带 Referer 直连 m3u8/ts 均 200（无 IP 绑定），故 header 留空，
    // 避免网页播放器对带 302 跳转的上游地址重复套 proxy-play。
    const header = {};
    try {
        const { vodId, sid, eid } = parsePlayId(params.playId);
        logInfo(`[play] playId=${JSON.stringify(params.playId)}, from=${(context && context.from) || "web"}`);
        if (!vodId || !sid || !eid) throw new Error("playId 格式应为 vodId|sid|eid");

        // 播放地址带时效 sign/timestamp，实时获取不缓存
        const url = `${SITE_HOST}/play/${vodId}-${sid}-${eid}.html`;
        const html = await fetchHtml(url, { ttl: 0, tag: "play" });
        const idx = html.indexOf("playSource = {");
        if (idx < 0) throw new Error("播放页未找到 playSource");
        const srcMatch = html.slice(idx, idx + 500).match(/src:\s*"([^"]*)"/);
        const src = srcMatch ? decodeEntities(srcMatch[1].trim()) : "";
        if (!src || !/^https?:\/\//i.test(src)) throw new Error("该线路未返回可用播放地址，请切换线路");
        const finalUrl = await resolveFinalUrl(src);

        logInfo(`[play] 解析成功: ${finalUrl.slice(0, 120)}`);
        return { urls: [{ name: "默认线路", url: finalUrl }], flag, header, parse: 0 };
    } catch (e) {
        logError(`[play] 失败: ${e.message}`);
        return { urls: [], flag, header, parse: 0 };
    }
}

module.exports = { home, category, detail, search, play };
runner.run(module.exports);
