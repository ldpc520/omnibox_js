// @name 厂长资源
// @description 4kcz.com 厂长资源影视采集源：首页、分类筛选、搜索、详情、播放直链解析（WordPress 自定义主题）
// @version 1.0.2
// @downloadURL https://github.com/ldpc520/omnibox_js/raw/main/影视/4kcz.js
// @indexs: 1
// @push 0

/**
 * 厂长资源 (www.4kcz.com) OmniBox 爬虫脚本
 * 站点类型：WordPress 自定义主题（非 MacCMS）
 * 实测日期：2027-01-01
 *
 * 关键路径：
 *   首页 /                       卡片列表
 *   分类 /{slug}、/{slug}/page/N  25 条/页，末页号在 .pagenavi_txt
 *   搜索 /nimasile?q=&f=_all&p=N  20 条/页，总数在「搜索结果：N 条」
 *   详情 /movie/{id}.html         .moviedteail_list / .paly_list_btn
 *   播放 /v_play/{playId}.html    iframe -> py.php -> 真实直链（OBS 签名 mp4/m3u8）
 *
 * 播放地址按规范 §4.1 实测：本机 okhttp/3.15 无 Referer 直拉 m3u8/mp4 与首段 206/200，
 * 未绑定服务器 IP，因此不套 /api/spider-source/proxy-play。
 */

const OmniBox = require("omnibox_sdk");
const runner = require("spider_runner");

const SITE_HOST = (process.env.FOURKCZ_HOST || "https://www.4kcz.com").replace(/\/+$/, "");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BASE_HEADERS = {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9",
    "Referer": SITE_HOST + "/"
};
const TAG = "[4kcz]";

const CATEGORIES = [
    { type_id: "dbtop250", type_name: "豆瓣Top250" },
    { type_id: "zuixindianying", type_name: "最新电影" },
    { type_id: "dongmanjuchangban", type_name: "剧场版" },
    { type_id: "gcj", type_name: "国产剧" },
    { type_id: "meijutt", type_name: "美剧" },
    { type_id: "hanjutv", type_name: "韩剧" },
    { type_id: "fanju", type_name: "番剧" },
    { type_id: "movie_bt", type_name: "影片BT" },
    { type_id: "gaofenyingshi", type_name: "高分影视" },
    { type_id: "huayudianying", type_name: "华语电影" },
    { type_id: "oumeidianying", type_name: "欧美电影" },
    { type_id: "hanguodianying", type_name: "韩国电影" },
    { type_id: "ribendianying", type_name: "日本电影" },
    { type_id: "yindudianying", type_name: "印度电影" },
    { type_id: "eluosidianying", type_name: "俄罗斯电影" },
    { type_id: "jianadadianying", type_name: "加拿大电影" },
    { type_id: "movie_bt_series/rj", type_name: "日剧" },
    { type_id: "movie_bt_series/hwj", type_name: "海外剧" }
];

const CAT_NAME = Object.fromEntries(CATEGORIES.map(c => [c.type_id, c.type_name]));
const memoryCache = new Map();

function log(level, message) {
    try {
        if (OmniBox && typeof OmniBox.log === "function") OmniBox.log(level, `${TAG} ${message}`);
    } catch (e) { /* ignore */ }
}

async function cacheGet(key) {
    try {
        if (OmniBox && typeof OmniBox.getCache === "function") {
            const raw = await OmniBox.getCache(key);
            return raw ? JSON.parse(raw) : null;
        }
    } catch (e) { /* fall back to memory */ }
    const hit = memoryCache.get(key);
    if (!hit || hit.expire < Date.now()) return null;
    return hit.value;
}

async function cacheSet(key, value, ttlSec) {
    let raw;
    try { raw = JSON.stringify(value); } catch (e) { return; }
    try {
        if (OmniBox && typeof OmniBox.setCache === "function") {
            await OmniBox.setCache(key, raw, ttlSec);
        }
    } catch (e) { /* fall back to memory */ }
    memoryCache.set(key, { value, expire: Date.now() + ttlSec * 1000 });
}

/**
 * WAF 绕过：雷池按 TLS 指纹(JA3)拦截（2027-01-01 生产实测：默认 Node/Go 指纹 403，
 * Chrome 密码套件 + ALPN http/1.1 → 200），故直接用 https 核心模块伪装 Chrome 指纹，
 * 不走 OmniBox.request。失败时回退 OmniBox.request 兜底。
 */
const tlsHttps = require("https");
const tlsHttp = require("http");
const CHROME_CIPHERS = "TLS_AES_128_GCM_SHA256:TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305";

function tlsGet(url, headers, timeoutMs = 25000) {
    return new Promise((resolve, reject) => {
        let u;
        try { u = new URL(url); } catch (e) { return reject(new Error("非法 URL: " + url)); }
        const mod = u.protocol === "http:" ? tlsHttp : tlsHttps;
        const req = mod.get(u.toString(), {
            headers,
            servername: u.hostname,
            ciphers: CHROME_CIPHERS,
            minVersion: "TLSv1.2",
            ALPNProtocols: ["http/1.1"],
        }, (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => resolve({
                statusCode: res.statusCode,
                headers: res.headers || {},
                body: Buffer.concat(chunks).toString("utf8"),
            }));
        });
        req.on("error", (e) => reject(new Error(String(e.message || e) + " [" + url.slice(0, 80) + "]")));
        req.setTimeout(timeoutMs, () => req.destroy(new Error("请求超时 " + timeoutMs + "ms: " + url)));
    });
}

async function omniGet(url, headers) {
    const res = await OmniBox.request(url, { method: "GET", headers });
    return { statusCode: Number(res.statusCode || 0), headers: res.headers || {}, body: res.body || "" };
}

/** 手动跟随 3xx，最多 4 跳；优先 Chrome 指纹直连，失败回退 OmniBox.request */
async function fetchText(url, extraHeaders = {}, maxRedirect = 4) {
    const headers = Object.assign({}, BASE_HEADERS, extraHeaders);
    let current = url;
    for (let hop = 0; hop <= maxRedirect; hop++) {
        let res;
        try {
            res = await tlsGet(current, headers);
        } catch (e) {
            log("warn", `[net] 指纹直连失败回退 SDK: ${e.message}`);
            res = await omniGet(current, headers);
        }
        const code = Number(res.statusCode || 0);
        if ([301, 302, 303, 307, 308].includes(code) && res.headers && res.headers.location && hop < maxRedirect) {
            const loc = res.headers.location;
            current = /^https?:\/\//i.test(loc) ? loc : new URL(loc, current).toString();
            continue;
        }
        if (code < 200 || code >= 300) throw new Error(`HTTP ${code} for ${current}`);
        const body = res.body || "";
        if (!body || /Access Forbidden|访问已被拦截/.test(body.slice(0, 2000))) {
            throw new Error(`空响应或被 WAF 拦截 (HTTP ${code}) for ${current}`);
        }
        return body;
    }
    throw new Error("重定向次数过多: " + url);
}

async function fetchCached(key, url, ttlSec, extraHeaders = {}) {
    const hit = await cacheGet(key);
    if (hit) return hit;
    const html = await fetchText(url, extraHeaders);
    await cacheSet(key, html, ttlSec);
    return html;
}

function decodeEntities(text) {
    return String(text || "")
        .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
        .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#039;|&apos;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&nbsp;/g, " ")
        .trim();
}

function stripTags(html) {
    return decodeEntities(String(html || "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " "))
        .replace(/[ \t]+/g, " ")
        .replace(/\n\s*\n+/g, "\n")
        .trim();
}

function cleanActor(text) {
    const val = stripTags(text).replace(/^主演[:：]\s*/, "");
    return /^(false|null|undefined|暂无|-+)$/i.test(val) ? "" : val;
}

function pick(list, ...keys) {
    for (const k of keys) {
        if (list[k] !== undefined && list[k] !== null && String(list[k]).trim() !== "") return String(list[k]).trim();
    }
    return "";
}

/** 列表卡片解析（首页与分类页 <li> 结构） */
function parseListCards(html, defaultTypeId = "") {
    const list = [];
    const seen = new Set();
    const blocks = html.match(/<li\b[\s\S]*?<\/li>/gi) || [];
    for (const block of blocks) {
        const hrefMatch = block.match(/href=["'](?:https?:\/\/[^"']*)?\/movie\/(\d+)\.html["']/i)
            || block.match(/href=["']\/movie\/(\d+)\.html["']/i);
        if (!hrefMatch) continue;
        const id = hrefMatch[1];
        if (seen.has(id)) continue;
        seen.add(id);

        const titleMatch = block.match(/<h3[^>]*class=["'][^"']*\bdytit\b[^"']*["'][^>]*>([\s\S]*?)<\/h3>/i);
        let title = titleMatch ? stripTags(titleMatch[1].replace(/<a\b[^>]*>/i, "").replace(/<\/a>/i, "")) : "";
        if (!title) {
            const alt = block.match(/<img[^>]*\balt=["']([^"']+)["']/i);
            title = decodeEntities(alt ? alt[1] : "");
        }
        if (!title) continue;

        const imgMatch = block.match(/<img[^>]*>/i);
        let pic = "";
        if (imgMatch) {
            const orig = imgMatch[0].match(/data-original=["']([^"']+)["']/i);
            const src = imgMatch[0].match(/\bsrc=["']([^"']+)["']/i);
            pic = decodeEntities(orig ? orig[1] : (src ? src[1] : ""));
            if (/blank\.gif/i.test(pic)) pic = "";
        }
        const remarkMatch = block.match(/class=["']jidi["'][^>]*>([\s\S]*?)<\/div>/i);
        const catMatch = block.match(/class=["']furk["'][^>]*>([\s\S]*?)<\/span>/i);
        const scoreMatch = block.match(/class=["']rating["'][^>]*>([\s\S]*?)<\/div>/i);
        const actorMatch = block.match(/class=["']inzhuy["'][^>]*>([\s\S]*?)<\/p>/i);
        const typeName = catMatch ? stripTags(catMatch[1]) : (CAT_NAME[defaultTypeId] || "");

        list.push({
            vod_id: id,
            vod_name: title,
            vod_pic: pic,
            vod_remarks: remarkMatch ? stripTags(remarkMatch[1]) : "",
            vod_douban_score: scoreMatch ? stripTags(scoreMatch[1]) : "",
            vod_actor: actorMatch ? cleanActor(actorMatch[1]) : "",
            type_id: defaultTypeId,
            type_name: typeName
        });
    }
    return list;
}

/** 搜索页卡片解析（.search_list 结构） */
function parseSearchCards(html) {
    const list = [];
    const seen = new Set();
    const blocks = html.match(/<li\b[\s\S]*?<\/li>/gi) || [];
    for (const block of blocks) {
        const hrefMatch = block.match(/href=["'](?:https?:\/\/[^"']*)?\/movie\/(\d+)\.html["']/i);
        if (!hrefMatch) continue;
        const id = hrefMatch[1];
        if (seen.has(id)) continue;
        seen.add(id);
        const titleMatch = block.match(/<h3[^>]*class=["'][^"']*\bdytit\b[^"']*["'][^>]*>([\s\S]*?)<\/h3>/i);
        const imgMatch = block.match(/<img[^>]*>/i);
        const actorMatch = block.match(/class=["']inzhuy["'][^>]*>([\s\S]*?)<\/p>/i);
        const title = titleMatch ? stripTags(titleMatch[1]) : "";
        if (!title) continue;
        let pic = "";
        if (imgMatch) {
            const src = imgMatch[0].match(/\bsrc=["']([^"']+)["']/i);
            pic = src ? decodeEntities(src[1]) : "";
        }
        list.push({
            vod_id: id,
            vod_name: title,
            vod_pic: pic,
            vod_remarks: "",
            vod_actor: actorMatch ? cleanActor(actorMatch[1]) : "",
            type_id: "",
            type_name: ""
        });
    }
    return list;
}

function parseLastPage(html) {
    const section = html.match(/class=["']pagenavi_txt["']([\s\S]*?)<\/div>/i);
    if (!section) return 1;
    const pages = [...section[1].matchAll(/\/page\/(\d+)/g)].map(m => Number(m[1]));
    return pages.length ? Math.max(...pages) : 1;
}

/** 首页 */
async function home(params, context) {
    log("info", `[home] 入参=${JSON.stringify(params || {})} from=${(context || {}).from || ""}`);
    try {
        const html = await fetchCached("4kcz:home", SITE_HOST + "/", 300);
        const list = parseListCards(html).slice(0, 60);
        log("info", `[home] class=${CATEGORIES.length} list=${list.length}`);
        return { class: CATEGORIES, list };
    } catch (e) {
        log("error", `[home] 失败: ${e.message}`);
        return { class: CATEGORIES, list: [] };
    }
}

/** 分类列表 */
async function category(params, context) {
    const p = params || {};
    const categoryId = String(pick(p, "categoryId", "typeId", "type_id") || "movie_bt").replace(/^\/+|\/+$/g, "");
    const page = Math.max(1, parseInt(p.page, 10) || 1);
    log("info", `[category] id=${categoryId} page=${page} from=${(context || {}).from || ""}`);
    try {
        const url = page === 1 ? `${SITE_HOST}/${categoryId}` : `${SITE_HOST}/${categoryId}/page/${page}`;
        const html = await fetchCached(`4kcz:cat:${categoryId}:${page}`, url, 300);
        const pagecount = parseLastPage(html);
        const list = parseListCards(html, categoryId);
        const typeName = CAT_NAME[categoryId] || "";
        for (const item of list) {
            if (!item.type_name) item.type_name = typeName;
        }
        log("info", `[category] pagecount=${pagecount} list=${list.length}`);
        return { page, pagecount, total: pagecount * 25, list };
    } catch (e) {
        log("error", `[category] 失败: ${e.message}`);
        return { page, pagecount: 0, total: 0, list: [] };
    }
}

/** 搜索：按规范 §3 做全量入参容错 */
async function search(params, context) {
    let p = params || {};
    if (typeof p === "string") {
        try { p = JSON.parse(p); } catch (e) { p = {}; }
    }
    const kwKeys = ["keyword", "wd", "kw", "q", "word", "query", "key", "name", "searchWord"];
    let keyword = "";
    for (const k of kwKeys) {
        if (p[k] !== undefined && p[k] !== null && String(p[k]).trim() !== "") {
            keyword = String(p[k]).trim();
            break;
        }
    }
    for (let i = 0; i < 2; i++) {
        if (!/%[0-9a-f]{2}/i.test(keyword)) break;
        try { keyword = decodeURIComponent(keyword); } catch (e) { break; }
    }
    keyword = keyword.trim();
    const page = Math.max(1, parseInt(p.page, 10) || 1);
    log("info", `[search] 入参=${JSON.stringify(p)} keyword=${keyword} from=${(context || {}).from || ""}`);
    if (!keyword) return { page, pagecount: 0, total: 0, list: [] };

    try {
        const url = `${SITE_HOST}/nimasile?q=${encodeURIComponent(keyword)}&f=_all&p=${page}`;
        const html = await fetchCached(`4kcz:search:${keyword}:${page}`, url, 120);
        const totalMatch = html.match(/搜索结果：\s*<span>(\d+)<\/span>/);
        const total = totalMatch ? Number(totalMatch[1]) : 0;
        const list = parseSearchCards(html);
        const pagecount = total > 0 ? Math.ceil(total / 20) : (list.length ? page : 0);
        log("info", `[search] total=${total} pagecount=${pagecount} list=${list.length}`);
        return { page, pagecount, total, list };
    } catch (e) {
        log("error", `[search] 失败: ${e.message}`);
        return { page, pagecount: 0, total: 0, list: [] };
    }
}

/** 详情 */
async function detail(params, context) {
    const raw = String(pick(params || {}, "videoId", "vod_id", "id") || "").trim();
    const m = raw.match(/movie\/(\d+)\.html/i) || raw.match(/^(\d+)$/);
    const id = m ? m[1] : "";
    log("info", `[detail] videoId=${raw} id=${id} from=${(context || {}).from || ""}`);
    if (!id) return { list: [] };
    try {
        const url = `${SITE_HOST}/movie/${id}.html`;
        const html = await fetchCached(`4kcz:detail:${id}`, url, 600);

        const h1 = html.match(/class=["']moviedteail_tt["'][^>]*>\s*<h1>([\s\S]*?)<\/h1>/i);
        const bigTitle = html.match(/class=["'][^"']*\bdy_tit_big\b[^"']*["'][^>]*>([\s\S]*?)<\/h3>/i);
        let vodName = h1 ? stripTags(h1[1]) : "";
        if (!vodName && bigTitle) vodName = stripTags(bigTitle[1].split(/<var/i)[0]);
        if (!vodName) return { list: [] };

        const picMatch = html.match(/class=["'][^"']*\bdyimg\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
        const imgSrc = picMatch ? (picMatch[1].match(/<img[^>]*\bsrc=["']([^"']+)["']/i) || [])[1] : "";
        const fieldBlock = html.match(/class=["']moviedteail_list["'][^>]*>([\s\S]*?)<\/ul>/i);
        const fields = {};
        if (fieldBlock) {
            for (const li of fieldBlock[1].match(/<li\b[^>]*>([\s\S]*?)<\/li>/gi) || []) {
                const text = stripTags(li);
                const idx = text.indexOf("：");
                if (idx > 0) fields[text.slice(0, idx).trim()] = text.slice(idx + 1).trim();
            }
        }
        const introMatch = html.match(/class=["']yp_context["'][^>]*>([\s\S]*?)<\/div>/i);
        const yearMatch = (bigTitle ? bigTitle[1] : "").match(/<span>\s*(\d{4})\s*<\/span>/);
        const scoreMatch = html.match(/class=["']rating["'][^>]*>([\s\S]*?)<\/div>/i);

        const episodes = [];
        const seen = new Set();
        const btnBlock = html.match(/class=["']paly_list_btn["'][^>]*>([\s\S]*?)<\/div>/i)
            || html.match(/class=["']juji_list["'][^>]*>([\s\S]*?)<\/div>/i);
        if (btnBlock) {
            for (const a of btnBlock[1].match(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi) || []) {
                const href = decodeEntities((a.match(/href=["']([^"']+)["']/i) || [])[1] || "");
                const epIdMatch = href.match(/\/v_play\/([^/?#]+?)(?:\.html)?$/i);
                const name = stripTags(a.replace(/^<a\b[^>]*>/i, "").replace(/<\/a>$/i, ""));
                if (!epIdMatch) continue;
                const playId = epIdMatch[1];
                if (seen.has(playId)) continue;
                seen.add(playId);
                episodes.push({ name: name || `第${episodes.length + 1}集`, playId });
            }
        }

        const vodDetail = {
            vod_id: id,
            vod_name: vodName,
            vod_pic: imgSrc ? decodeEntities(imgSrc) : "",
            vod_year: fields["年份"] || (yearMatch ? yearMatch[1] : ""),
            vod_area: fields["地区"] || "",
            vod_actor: cleanActor(fields["主演"] || ""),
            vod_director: fields["导演"] || "",
            vod_content: introMatch ? stripTags(introMatch[1]) : "",
            vod_remarks: "",
            vod_douban_score: scoreMatch ? stripTags(scoreMatch[1]) : "",
            vod_play_sources: episodes.length ? [{ name: "默认", episodes }] : []
        };
        log("info", `[detail] ${vodName} episodes=${episodes.length}`);
        return { list: [vodDetail] };
    } catch (e) {
        log("error", `[detail] 失败: ${e.message}`);
        return { list: [] };
    }
}

/** 播放：detail -> /v_play/{playId}.html -> iframe py.php -> OBS 直链 */
async function play(params, context) {
    const p = params || {};
    const flag = String(p.flag || "play");
    const raw = String(p.playId || "").trim();
    let playId = raw;
    const vp = raw.match(/\/v_play\/([^/?#]+?)(?:\.html)?$/i);
    if (vp) playId = vp[1];
    log("info", `[play] playId=${playId} flag=${flag} from=${(context || {}).from || ""}`);
    const empty = { urls: [], flag, header: {}, parse: 0 };
    if (!playId) return empty;

    try {
        const vpUrl = `${SITE_HOST}/v_play/${playId}.html`;
        const vpHtml = await fetchText(vpUrl);
        const iframeMatch = vpHtml.match(/<iframe\b[^>]*\bclass=["']viframe["'][^>]*\bsrc=["']([^"']+)["']/i)
            || vpHtml.match(/<iframe\b[^>]*\bsrc=["']([^"']+)["']/i);
        if (!iframeMatch) {
            log("warn", `[play] 播放页无 iframe: ${vpUrl}`);
            return empty;
        }
        const iframeUrl = decodeEntities(iframeMatch[1]);
        if (!/^https?:\/\//i.test(iframeUrl)) return empty;

        // py.php 校验浏览器 UA 与 4kcz Referer；签名直链有时效，绝不缓存
        const pyHtml = await fetchText(iframeUrl, { Referer: SITE_HOST + "/" });
        const urlMatch = pyHtml.match(/const\s+mysvg\s*=\s*['"]([^'"]+)['"]/i)
            || pyHtml.match(/art\.url\s*=\s*['"]([^'"]+)['"]/i);
        let playUrl = urlMatch ? decodeEntities(urlMatch[1]) : "";
        if (!/^https?:\/\//i.test(playUrl)) {
            log("warn", "[play] 播放器页未解析出播放直链");
            return empty;
        }
        // 注意：站点片源常见 bytetos.com 且 CDN 文件名为 bgm.mp4，实测为真片源
        // （心诉/我们生活在南京等 mp4 时长与正片一致）；"播放前几秒广告"是站点
        // 播放器插件 artplayerads.js 的前贴广告，与源地址无关，不要过滤。
        // §4.1 实测：OBS 签名直链不绑定服务器 IP，TVBox 直连 206，不套 proxy-play
        log("info", `[play] 直链=${playUrl.slice(0, 120)}`);
        return { urls: [{ name: "默认", url: playUrl }], flag, header: {}, parse: 0 };
    } catch (e) {
        log("error", `[play] 失败: ${e.message}`);
        return empty;
    }
}

module.exports = { home, category, detail, search, play };
runner.run(module.exports);
