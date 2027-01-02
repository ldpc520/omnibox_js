// @name 两个BT影视(bttwo)
// @description 两个BT影视(www.bttwo.life)采集源: 电影/电视剧/动漫/综艺分类浏览+在线播放。播放地址绑定服务器出口IP, 已按规范§4.1套proxy-play反代。站点搜索后端长期返回空, 搜索走脚本内置全站片库索引(193页/5765条, 缓存12h); 站点搜索修复后自动优先走站点
// @version 1.1.0
// @lang zh-cn
// @type js
// @indexs: 1
// @push 0
// @downloadURL https://raw.githubusercontent.com/ldpc520/omnibox_js/main/影视/bttwo.js
const OmniBox = require("omnibox_sdk");
const runner = require("spider_runner");

// ==================== 常量 ====================
const SITE_HOST = (process.env.BTTWO_HOST || "https://www.bttwo.life").replace(/\/+$/, "");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const UA_HEADERS = { "User-Agent": UA, "Referer": SITE_HOST + "/" };
const SIGN_XOR_KEY = "nbmovie2024secretkey"; // 播放签名 k 参数的 XOR 密钥(与 4kvms 同套 nbmovie 方案)
const CACHE_PREFIX = "bttwo_";
// 生产实测(2027-01-02, 实例8.138.169.14:10006): /video/play 返回的 m3u8 绑定调用方出口 IP,
// 客户端直拉 404(播放链接不存在或已过期); 经 /api/spider-source/proxy-play 反代则 m3u8 200、分片 206。
const PROXY_PATH = "/api/spider-source/proxy-play";
const PROXY_BASE = (process.env.BTTWO_PROXY_BASE || "").replace(/\/+$/, ""); // 兜底 base
const DIRECT_PLAY = process.env.BTTWO_DIRECT_PLAY === "1"; // 回滚开关: 1=直连不反代

// ==================== 全站片库索引(本地搜索) 配置 ====================
// 站点自带搜索(/search 与 /api/search)对所有关键词恒返回 0 条(后端故障, 2027-01-02 多组片名实测)。
// 兜底方案: 抓 /filter 全量列表页(193 页 / 5765 条)建本地索引; 分块写缓存, 可断点续抓;
// 抓完后 12 小时内搜索为纯内存匹配。站点搜索若恢复, search() 优先走站点。
const INDEX_VERSION = "v1";
const INDEX_META_KEY = "idx_" + INDEX_VERSION + "_meta";
const INDEX_CHUNK_PREFIX = "idx_" + INDEX_VERSION + "_c";
const INDEX_CHUNK_PAGES = 10;             // 每块 10 页(300 条)
const INDEX_TTL_SECONDS = 43200;          // 索引有效期 12 小时
function numEnv(name, def) {
    const v = parseInt(process.env[name], 10);
    return isFinite(v) && v >= 0 ? v : def;
}
const INDEX_CONCURRENCY = Math.max(1, numEnv("BTTWO_IDX_CONC", 2)); // 抓取并发(站点有频率限制, 保守取值)
const INDEX_REQUEST_GAP_MS = numEnv("BTTWO_IDX_GAP", 180);          // 单个并发通道的请求间隔(限速)
const INDEX_FOREGROUND_BUDGET_MS = numEnv("BTTWO_IDX_BUDGET", 60000); // 单次 search 最多花在补抓索引上的时间
const INDEX_BLOCK_MS = 60000;             // 命中限流(429/403/503)后的冷却时间

// 分类筛选选项(2027-01-02 从 /filter 页面提取, 与站点 id 对应)
const FILTER_OPTIONS = {
    areas: [
        { n: "全部地区", v: "" }, { n: "美国", v: "5" }, { n: "法国", v: "6" }, { n: "中国", v: "7" },
        { n: "日本", v: "11" }, { n: "韩国", v: "12" }, { n: "中国香港", v: "14" }, { n: "俄罗斯", v: "16" },
        { n: "波兰", v: "17" }, { n: "德国", v: "18" }, { n: "意大利", v: "19" }, { n: "中国台湾", v: "21" },
        { n: "澳大利亚", v: "22" }, { n: "西班牙", v: "24" }, { n: "英国", v: "30" }, { n: "加拿大", v: "32" },
        { n: "泰国", v: "33" }, { n: "印度", v: "34" }, { n: "丹麦", v: "41" }, { n: "中国大陆", v: "52" },
        { n: "马来西亚", v: "65" }, { n: "菲律宾", v: "74" }, { n: "其他", v: "78" }, { n: "瑞典", v: "79" },
        { n: "挪威", v: "80" }, { n: "阿根廷", v: "81" }, { n: "冰岛", v: "82" }, { n: "墨西哥", v: "85" },
        { n: "比利时", v: "86" }, { n: "匈牙利", v: "87" }, { n: "新西兰", v: "90" }, { n: "巴西", v: "91" },
        { n: "奥地利", v: "95" }, { n: "捷克", v: "96" }
    ],
    types: [
        { n: "全部类型", v: "" }, { n: "剧情", v: "1" }, { n: "悬疑", v: "2" }, { n: "恐怖", v: "3" },
        { n: "惊悚", v: "4" }, { n: "喜剧", v: "5" }, { n: "爱情", v: "6" }, { n: "犯罪", v: "9" },
        { n: "动作", v: "10" }, { n: "动画", v: "11" }, { n: "奇幻", v: "12" }, { n: "音乐", v: "13" },
        { n: "科幻", v: "14" }, { n: "历史", v: "15" }, { n: "战争", v: "16" }, { n: "冒险", v: "18" },
        { n: "家庭", v: "19" }, { n: "纪录", v: "20" }, { n: "西部", v: "23" }, { n: "古装", v: "27" },
        { n: "传记", v: "28" }, { n: "同性", v: "29" }, { n: "运动", v: "30" }, { n: "武侠", v: "31" },
        { n: "歌舞", v: "32" }, { n: "灾难", v: "34" }, { n: "纪录片", v: "33" }, { n: "短片", v: "35" }
    ],
    years: [
        { n: "全部年份", v: "" }, { n: "2026", v: "1" }, { n: "2025", v: "3" }, { n: "2024", v: "4" },
        { n: "2023", v: "56" }, { n: "2022", v: "13" }, { n: "2021", v: "2" }, { n: "2020", v: "6" },
        { n: "2019", v: "8" }, { n: "2018", v: "9" }, { n: "2017", v: "12" }, { n: "2016", v: "11" },
        { n: "2015", v: "14" }, { n: "2014", v: "15" }, { n: "2013", v: "22" }, { n: "2012", v: "10" },
        { n: "2011", v: "17" }, { n: "2010", v: "25" }, { n: "2009", v: "20" }, { n: "2008", v: "23" }
    ]
};

// ==================== 缓存 ====================
const localCache = new Map();
async function getCache(key) {
    try {
        const v = await OmniBox.getCache(CACHE_PREFIX + key);
        if (v != null && v !== "") return v;
    } catch (e) { /* 实例无缓存接口时降级内存缓存 */ }
    const lv = localCache.get(key);
    if (lv && lv.expire > Date.now()) return lv.value;
    localCache.delete(key);
    return null;
}
async function setCache(key, value, ttlSeconds) {
    localCache.set(key, { value, expire: Date.now() + ttlSeconds * 1000 });
    try {
        await OmniBox.setCache(CACHE_PREFIX + key, value, ttlSeconds);
    } catch (e) { /* 忽略, 内存缓存兜底 */ }
}

// ==================== 网络请求 ====================
/**
 * GET 请求取文本。OmniBox.request 不自动跟随 3xx, 手动按 Location 跳转(最多 4 跳)。
 */
async function fetchText(url, opts) {
    const headers = Object.assign({}, UA_HEADERS, (opts && opts.headers) || {});
    let current = url;
    for (let hop = 0; hop < 4; hop++) {
        let res;
        try {
            res = await OmniBox.request(current, { method: "GET", headers, timeout: 20000 });
        } catch (e) {
            OmniBox.log("[bttwo] 请求异常 " + current + " : " + (e && e.message));
            throw new Error("request failed: " + current);
        }
        let status = 0;
        let respHeaders = {};
        let body = "";
        if (typeof res === "string") {
            body = res;
            status = 200;
        } else {
            status = res.status || res.statusCode || 200;
            respHeaders = res.headers || {};
            body = typeof res.body === "string" ? res.body : (typeof res.data === "string" ? res.data : "");
        }
        if ([301, 302, 303, 307, 308].indexOf(status) >= 0) {
            const loc = respHeaders["location"] || respHeaders["Location"] || (respHeaders.get && respHeaders.get("location"));
            if (!loc) throw new Error("redirect without Location: " + current);
            current = resolveUrl(current, loc);
            continue;
        }
        if (status !== 200) throw new Error("HTTP " + status + " : " + current);
        if (!body) throw new Error("empty body: " + current);
        return body;
    }
    throw new Error("too many redirects: " + url);
}

function resolveUrl(base, ref) {
    try {
        return new URL(ref, base).href;
    } catch (e) {
        return ref;
    }
}

// ==================== HTML 解析工具 ====================
function htmlDecode(s) {
    return String(s || "")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, "\"")
        .replace(/&#39;/g, "'")
        .replace(/&nbsp;/g, " ")
        .trim();
}

/**
 * 站点封面走百度图片代理包装(gimg0.baidu.com/gimg/...&src=真实地址), 解出真实直链;
 * 非包装地址原样返回。
 */
function decodePicUrl(src) {
    let url = htmlDecode(src);
    const idx = url.indexOf("gimg0.baidu.com/gimg");
    if (idx >= 0) {
        const m = url.match(/src=(.+)$/);
        if (m) url = m[1];
    }
    if (url && !/^https?:\/\//.test(url) && /^[\w.-]+\.[a-z]{2,}\//i.test(url)) url = "https://" + url;
    return url;
}

// 卡片质量徽标文案匹配(4k/1080p/HD 等)
function isQualityBadge(text) {
    return /^[0-9]{3,4}[kKpP]?$|^(4k|2k|1080p|720p|HD|蓝光|正片|抢先|预告)$/i.test(text);
}

/**
 * 通用卡片解析: 匹配 <div class="relative group movie-card" data-vod-id="xxx"> 块。
 * 每个块含海报区(竖图+徽标)与悬停区(横图+简介), 两个 h3。
 */
function parseCards(html) {
    const list = [];
    const seen = new Set();
    const blocks = html.split('class="relative group movie-card');
    for (let i = 1; i < blocks.length; i++) {
        const block = blocks[i].slice(0, 6000);
        const idM = block.match(/data-vod-id="([a-z0-9]+)"/);
        if (!idM) continue;
        const vodId = idM[1];
        if (seen.has(vodId)) continue;
        // 标题: 取第一个 h3; 兜底取 img alt
        let name = "";
        const h3M = block.match(/<h3[^>]*>\s*([^<]+?)\s*<\/h3>/);
        if (h3M) name = htmlDecode(h3M[1]);
        // 海报: 取第一个 data-src
        const imgM = block.match(/<img[^>]+data-src="([^"]+)"/);
        const pic = imgM ? decodePicUrl(imgM[1]) : "";
        if (!name) {
            const altM = block.match(/alt="([^"]+)"/);
            name = altM ? htmlDecode(altM[1]) : "";
        }
        if (!vodId || !name) continue;
        seen.add(vodId);
        // 徽标(画质)与评分/年份
        let remarks = "";
        let score = "";
        let year = "";
        const spanRe = /<span class="absolute top-2[^"]*"[^>]*>([\s\S]*?)<\/span>/g;
        let sm;
        while ((sm = spanRe.exec(block)) !== null) {
            const txt = htmlDecode(sm[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " "));
            if (!txt) continue;
            if (/^\d+(\.\d+)?$/.test(txt) && txt.length <= 4) score = txt;
            else if (isQualityBadge(txt)) remarks = txt.toUpperCase();
            else if (/^\d{4}$/.test(txt)) year = txt;
        }
        const yearM = block.match(/>\s*(20\d{2})\s*</);
        if (!year && yearM) year = yearM[1];
        const remarkParts = [];
        if (remarks) remarkParts.push(remarks);
        if (year) remarkParts.push(year);
        list.push({
            vod_id: vodId,
            vod_name: name,
            vod_pic: pic,
            vod_remarks: remarkParts.join(" · "),
            vod_year: year,
            vod_douban_score: score
        });
    }
    return list;
}

function parseHomePage(html) {
    // 按区块切分: 今天热播/最近更新/最新上架/近期热播剧/vip影片/本季跟播新番
    const sectionNames = ["今天热播", "最近更新", "最新上架", "近期热播剧", "本季跟播新番", "vip影片"];
    const positions = [];
    for (const name of sectionNames) {
        const idx = html.indexOf(">" + name + "<");
        if (idx >= 0) positions.push({ name, idx });
    }
    positions.sort((a, b) => a.idx - b.idx);
    const cards = [];
    for (let i = 0; i < positions.length; i++) {
        const end = i + 1 < positions.length ? positions[i + 1].idx : html.length;
        const seg = html.slice(positions[i].idx, end);
        cards.push.apply(cards, parseCards(seg));
    }
    return cards;
}

function parseFilterPage(html) {
    return parseCards(html);
}

/**
 * 解析分页信息: "第 1 页 / 共 126 页，共 3771 个结果"
 */
function parsePageInfo(html) {
    const m = html.match(/第\s*(\d+)\s*页\s*\/\s*共\s*(\d+)\s*页[，,]\s*共\s*(\d+)\s*个结果/);
    if (m) {
        return { page: parseInt(m[1], 10), pagecount: parseInt(m[2], 10), total: parseInt(m[3], 10) };
    }
    return null;
}

// ==================== 全站片库索引(本地搜索) ====================
// 紧凑条目: [slug, name, pic, year, score, remarks]
let idxMemMeta = null;
const idxMemChunks = new Map();
let idxBuilding = null; // 同一进程内并发搜索共用一次抓取

function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function compactCards(cards) {
    const out = [];
    for (let i = 0; i < cards.length; i++) {
        const c = cards[i];
        out.push([c.vod_id, c.vod_name, c.vod_pic || "", c.vod_year || "", c.vod_douban_score || "", c.vod_remarks || ""]);
    }
    return out;
}

async function idxLoadMeta() {
    let raw = null;
    try { raw = await getCache(INDEX_META_KEY); } catch (e) { /* 忽略 */ }
    if (!raw && idxMemMeta) return idxMemMeta;
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
}

async function idxSaveMeta(meta) {
    idxMemMeta = meta;
    try { await setCache(INDEX_META_KEY, JSON.stringify(meta), INDEX_TTL_SECONDS + 3600); } catch (e) { /* 忽略 */ }
}

async function idxLoadChunk(n) {
    if (idxMemChunks.has(n)) return idxMemChunks.get(n);
    try {
        const raw = await getCache(INDEX_CHUNK_PREFIX + n);
        if (raw) {
            const arr = JSON.parse(raw);
            idxMemChunks.set(n, arr);
            return arr;
        }
    } catch (e) { /* 忽略 */ }
    return null;
}

async function idxSaveChunk(n, items) {
    idxMemChunks.set(n, items);
    try { await setCache(INDEX_CHUNK_PREFIX + n, JSON.stringify(items), INDEX_TTL_SECONDS + 3600); } catch (e) { /* 忽略 */ }
}

async function idxFetchPage(page) {
    const html = await fetchText(SITE_HOST + "/filter?page=" + page);
    return { info: parsePageInfo(html), items: compactCards(parseFilterPage(html)) };
}

function idxHandleCrawlError(e, meta) {
    const msg = String((e && e.message) || e || "");
    OmniBox.log("[bttwo] [index] 抓取失败: " + msg);
    // 429/403/503 为站点限流或封禁, 长冷却; 其余错短暂冷却
    if (/HTTP (429|403|503)|timeout|request failed/i.test(msg)) meta.blockedUntil = Date.now() + INDEX_BLOCK_MS;
    else meta.blockedUntil = Date.now() + 10000;
}

/**
 * 抓取 [startPage..chunkEnd] 这一块内尚未抓过的页(限定并发 + 限速)。
 * 返回 { pages, results, prefix, err } — prefix 为从起始页起连续成功抓到的页数。
 */
async function idxCrawlChunk(meta, startPage, deadline) {
    const chunkIdx = Math.floor((startPage - 1) / INDEX_CHUNK_PAGES);
    const chunkEnd = Math.min(meta.pc, (chunkIdx + 1) * INDEX_CHUNK_PAGES);
    const pages = [];
    for (let p = startPage; p <= chunkEnd; p++) pages.push(p);
    const results = new Array(pages.length).fill(null);
    let err = null;
    let cursor = 0;
    async function worker() {
        while (true) {
            if (err || Date.now() >= deadline) return;
            const i = cursor++;
            if (i >= pages.length) return;
            try {
                results[i] = await idxFetchPage(pages[i]);
            } catch (e) {
                err = e;
                return;
            }
            await sleep(INDEX_REQUEST_GAP_MS);
        }
    }
    const workers = [];
    for (let w = 0; w < Math.min(INDEX_CONCURRENCY, pages.length); w++) workers.push(worker());
    await Promise.all(workers);
    let prefix = 0;
    while (prefix < pages.length && results[prefix] && results[prefix].items && results[prefix].items.length) prefix++;
    return { pages: pages, results: results, prefix: prefix, err: err };
}

async function idxDoEnsure(budgetMs) {
    const deadline = Date.now() + Math.max(0, budgetMs || 0);
    let meta = await idxLoadMeta();
    const now = Date.now();
    if (meta && meta.done && meta.ts && now - meta.ts < INDEX_TTL_SECONDS * 1000) return meta;
    if (meta && meta.done) meta = null; // 过期重建
    if (!meta) meta = { pc: 0, total: 0, next: 1, done: false, ts: 0, blockedUntil: 0 };
    if (meta.blockedUntil && Date.now() < meta.blockedUntil) return meta;

    // 第一页: 取分页信息并写入第 0 块
    if (!meta.pc) {
        try {
            const first = await idxFetchPage(1);
            meta.pc = first.info && first.info.pagecount ? first.info.pagecount : 1;
            meta.total = first.info ? first.info.total : first.items.length;
            if (!first.items.length) {
                // 页面结构异常或空列表: 放弃本次, 短冷却
                meta.blockedUntil = Date.now() + 10000;
                await idxSaveMeta(meta);
                return meta;
            }
            await idxSaveChunk(0, first.items);
            meta.next = 2;
            if (meta.pc <= 1) { meta.done = true; meta.ts = Date.now(); }
            await idxSaveMeta(meta);
        } catch (e) {
            idxHandleCrawlError(e, meta);
            await idxSaveMeta(meta);
            return meta;
        }
    }

    while (!meta.done) {
        if (Date.now() >= deadline) break;
        if (meta.blockedUntil && Date.now() < meta.blockedUntil) break;
        const chunkIdx = Math.floor((meta.next - 1) / INDEX_CHUNK_PAGES);
        const r = await idxCrawlChunk(meta, meta.next, deadline);
        if (r.prefix > 0) {
            let chunkItems = await idxLoadChunk(chunkIdx);
            if (!chunkItems || meta.next === chunkIdx * INDEX_CHUNK_PAGES + 1) chunkItems = [];
            for (let i = 0; i < r.prefix; i++) chunkItems.push.apply(chunkItems, r.results[i].items);
            await idxSaveChunk(chunkIdx, chunkItems);
            meta.next = r.pages[0] + r.prefix;
            if (meta.next > meta.pc) { meta.done = true; meta.ts = Date.now(); }
            await idxSaveMeta(meta);
        }
        if (r.err) {
            idxHandleCrawlError(r.err, meta);
            await idxSaveMeta(meta);
            break;
        }
        if (r.prefix < r.pages.length) break; // 预算耗尽或页数据异常, 下次续抓
    }
    return meta;
}

/**
 * 确保索引可用: 未建/过期/未抓完时按预算续抓; 同进程并发调用共用一次抓取。
 */
async function ensureIndex(budgetMs) {
    if (idxBuilding) {
        const budget = Math.max(0, budgetMs || 0);
        let waited = null;
        try {
            waited = await Promise.race([
                idxBuilding.catch(function () { return null; }),
                sleep(budget).then(function () { return null; })
            ]);
        } catch (e) { /* 忽略 */ }
        if (waited) return waited;
        const meta = await idxLoadMeta();
        return meta || { pc: 0, total: 0, next: 1, done: false, ts: 0, blockedUntil: 0 };
    }
    idxBuilding = idxDoEnsure(budgetMs);
    try {
        return await idxBuilding;
    } finally {
        idxBuilding = null;
    }
}

async function idxLoadAll(meta) {
    const lastPage = (meta && meta.next ? meta.next : 1) - 1;
    if (lastPage < 1) return [];
    const chunkCount = Math.ceil(lastPage / INDEX_CHUNK_PAGES);
    const all = [];
    for (let n = 0; n < chunkCount; n++) {
        const c = await idxLoadChunk(n);
        if (c && c.length) all.push.apply(all, c);
    }
    return all;
}

/**
 * 标题匹配: 关键词按空白分词, 所有词都需出现在片名中(忽略大小写);
 * 排序: 完全相等 > 前缀匹配 > 包含匹配, 同级保留原始顺序。
 */
function idxSearch(items, keyword) {
    const kw = String(keyword || "").toLowerCase().trim();
    const tokens = kw.split(/\s+/).filter(Boolean);
    if (!tokens.length) return [];
    const scored = [];
    const seen = new Set();
    for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (!it || !it[1]) continue;
        if (seen.has(it[0])) continue;
        seen.add(it[0]);
        const low = String(it[1]).toLowerCase();
        let ok = true;
        for (let t = 0; t < tokens.length; t++) {
            if (low.indexOf(tokens[t]) < 0) { ok = false; break; }
        }
        if (!ok) continue;
        let rank = 2;
        if (low === kw) rank = 0;
        else if (low.indexOf(kw) === 0) rank = 1;
        scored.push({ rank: rank, it: it });
    }
    scored.sort(function (a, b) { return a.rank - b.rank; });
    return scored.map(function (x) { return x.it; });
}

// ==================== 播放签名(与 4kvms 同套 nbmovie WASM 方案, 纯 JS 复现) ====================
/**
 * k = base64( userlink 原始字符串逐字符 XOR "nbmovie2024secretkey" )
 */
function buildPlayKey(userlink) {
    const src = String(userlink || "");
    let out = "";
    for (let i = 0; i < src.length; i++) {
        out += String.fromCharCode(src.charCodeAt(i) ^ SIGN_XOR_KEY.charCodeAt(i % SIGN_XOR_KEY.length));
    }
    return Buffer.from(out, "binary").toString("base64");
}

/**
 * s = HMAC-SHA256(key=slug, msg="{dataid}:{t}:{slug}").hex 前 32 位
 */
async function buildPlayUrl(dataid, slug, quality, userlink) {
    const crypto = require("crypto");
    const t = String(Date.now());
    const s = crypto.createHmac("sha256", slug).update(dataid + ":" + t + ":" + slug).digest("hex").slice(0, 32);
    const k = buildPlayKey(userlink);
    return SITE_HOST + "/video/play?p=" + encodeURIComponent(dataid) + "&v=" + encodeURIComponent(slug) +
        "&q=" + encodeURIComponent(quality) + "&s=" + s + "&t=" + t + "&k=" + encodeURIComponent(k);
}

// ==================== 详情页解析 ====================
function extractSlug(videoId) {
    let s = String(videoId || "").trim();
    const m = s.match(/\/play\/([a-z0-9]+)/);
    if (m) s = m[1];
    return s.replace(/^\/+/, "").replace(/\/+$/, "");
}

function parseDetailPage(html, slug) {
    const detail = {
        vod_id: slug,
        vod_name: "",
        vod_pic: "",
        vod_year: "",
        vod_area: "",
        vod_actor: "",
        vod_director: "",
        vod_content: "",
        vod_remarks: "",
        vod_douban_score: "",
        type_name: "",
        type_id: "",
        vod_play_sources: []
    };
    const ogTitle = html.match(/property="og:title"[^>]*content="([^"]+)"/);
    const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
    if (ogTitle) detail.vod_name = htmlDecode(ogTitle[1]).replace(/\s*-\s*第\d+集\s*$/, "").replace(/\s*-\s*两个BT影视\s*$/, "");
    if (!detail.vod_name && h1) detail.vod_name = htmlDecode(h1[1]);
    const ogImg = html.match(/property="og:image"[^>]*content="([^"]+)"/);
    if (ogImg) detail.vod_pic = decodePicUrl(ogImg[1]);

    // 信息表格: <div class="col-span-1 text-gray-500">导演</div><div class="col-span-2 ...">值</div>
    const labelMap = {};
    const labelRe = /class="col-span-1 text-gray-500">([^<]+)<\/div>\s*<div class="col-span-2[^"]*">([^<]+)<\/div>/g;
    let lm;
    while ((lm = labelRe.exec(html)) !== null) {
        labelMap[htmlDecode(lm[1])] = htmlDecode(lm[2]);
    }
    detail.vod_director = labelMap["导演"] || "";
    detail.vod_actor = labelMap["主演"] || "";
    detail.vod_area = labelMap["地区"] || "";
    detail.type_name = labelMap["类型"] || "";
    if (labelMap["上映"]) {
        const ym = labelMap["上映"].match(/(20\d{2}|19\d{2})/);
        if (ym) detail.vod_year = ym[1];
    }
    if (labelMap["年份"]) detail.vod_year = labelMap["年份"];

    // 评分
    const scoreM = html.match(/class="text-xl font-bold text-primary-500 mb-1">([\d.]+)</);
    if (scoreM) detail.vod_douban_score = scoreM[1];

    // 简介(优先剧情简介区块, 兜底 meta description)
    const descM = html.match(/剧情简介\s*<\/h3>\s*<p[^>]*>([\s\S]*?)<\/p>/);
    if (descM) {
        detail.vod_content = htmlDecode(descM[1]);
    } else {
        const metaM = html.match(/<meta name="description" content="([^"]+)"/);
        if (metaM) detail.vod_content = htmlDecode(metaM[1]);
    }

    // 选集: href="/play/{slug}" ... handleEpisodeClick(..., '{dataid}', {line}, {ep})
    const epRe = /href="\/play\/([a-z0-9]+)"[\s\S]{0,600}?handleEpisodeClick\(\$el\.getAttribute\('href'\),\s*'(\d+)',\s*(\d+),\s*(\d+)\)/g;
    const lines = {};
    const seenEp = new Set();
    let em;
    while ((em = epRe.exec(html)) !== null) {
        const epSlug = em[1];
        const dataid = em[2];
        const line = em[3];
        const ep = em[4];
        const key = line + "-" + ep;
        if (seenEp.has(key)) continue;
        seenEp.add(key);
        if (!lines[line]) lines[line] = [];
        lines[line].push({ ep: parseInt(ep, 10), playId: dataid + "|" + epSlug });
    }
    const formatEpisodes = function (eps) {
        eps.sort(function (a, b) { return a.ep - b.ep; });
        const isSeries = eps.length > 1;
        return eps.map(function (e) {
            return { name: isSeries ? "第" + e.ep + "集" : "正片", playId: e.playId };
        });
    };
    const lineKeys = Object.keys(lines).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
    if (lineKeys.length === 1) {
        const eps = formatEpisodes(lines[lineKeys[0]]);
        detail.vod_play_sources.push({ name: "默认线路", episodes: eps });
        if (eps.length > 1) detail.vod_remarks = "共" + eps.length + "集";
    } else if (lineKeys.length > 1) {
        lineKeys.forEach(function (lk, i) {
            detail.vod_play_sources.push({ name: "线路" + (i + 1), episodes: formatEpisodes(lines[lk]) });
        });
        const first = lines[lineKeys[0]];
        if (first.length > 1) detail.vod_remarks = "共" + first.length + "集";
    }
    return detail;
}

// ==================== 五个方法 ====================
async function home(params, context) {
    try {
        OmniBox.log("[bttwo] [home] 入参=" + JSON.stringify(params || {}) + " from=" + (context && context.from));
        const cacheKey = "home";
        let payload = await getCache(cacheKey);
        if (!payload) {
            const html = await fetchText(SITE_HOST + "/");
            const cards = parseHomePage(html);
            payload = JSON.stringify({ cards: cards });
            await setCache(cacheKey, payload, 300);
        }
        const data = JSON.parse(payload);
        return {
            class: [
                { type_id: "1", type_name: "电影" },
                { type_id: "2", type_name: "电视剧" },
                { type_id: "3", type_name: "动漫" },
                { type_id: "4", type_name: "综艺" }
            ],
            filters: {
                "1": buildFilters(),
                "2": buildFilters(),
                "3": buildFilters(),
                "4": buildFilters()
            },
            list: data.cards.slice(0, 60)
        };
    } catch (e) {
        OmniBox.log("[bttwo] [home] 失败: " + (e && e.message));
        return { class: [], filters: {}, list: [] };
    }
}

function buildFilters() {
    return [
        { key: "areas", name: "地区", value: FILTER_OPTIONS.areas },
        { key: "types", name: "类型", value: FILTER_OPTIONS.types },
        { key: "years", name: "年份", value: FILTER_OPTIONS.years }
    ];
}

async function category(params, context) {
    try {
        OmniBox.log("[bttwo] [category] 入参=" + JSON.stringify(params || {}) + " from=" + (context && context.from));
        const p = normalizeParams(params);
        const categoryId = String(p.categoryId || p.typeId || p.type_id || "1");
        const page = Math.max(1, parseInt(p.page, 10) || 1);
        const filters = p.filters || {};
        const qs = ["classify=" + encodeURIComponent(categoryId)];
        if (filters.areas) qs.push("areas=" + encodeURIComponent(filters.areas));
        if (filters.types) qs.push("types=" + encodeURIComponent(filters.types));
        if (filters.years) qs.push("years=" + encodeURIComponent(filters.years));
        qs.push("page=" + page);
        const url = SITE_HOST + "/filter?" + qs.join("&");
        const cacheKey = "cat_" + qs.join("&");
        let payload = await getCache(cacheKey);
        if (!payload) {
            const html = await fetchText(url);
            const list = parseFilterPage(html);
            const info = parsePageInfo(html);
            let pagecount = info ? info.pagecount : page;
            let total = info ? info.total : list.length;
            if (!info) {
                // 无分页文案时: 有"下一页"则至少还有一页
                if (list.length >= 30 && html.indexOf("下一页") >= 0) pagecount = page + 1;
            }
            payload = JSON.stringify({ page: page, pagecount: pagecount, total: total, list: list });
            await setCache(cacheKey, payload, 300);
        }
        const data = JSON.parse(payload);
        return {
            page: data.page,
            pagecount: data.pagecount,
            total: data.total,
            list: data.list.map(function (x) {
                x.type_id = categoryId;
                x.type_name = ({ "1": "电影", "2": "电视剧", "3": "动漫", "4": "综艺" })[categoryId] || "";
                return x;
            })
        };
    } catch (e) {
        OmniBox.log("[bttwo] [category] 失败: " + (e && e.message));
        return { page: 1, pagecount: 1, total: 0, list: [] };
    }
}

/**
 * search 入参容错(规范 §3): params 可能是 JSON 字符串; 关键词字段多兼容; URL 解码最多 2 次。
 * 路径: ① 站点自带搜索(若站点后端修复, 直接返回) → ② 本地全站片库索引(默认, 站点搜索恒空时生效)。
 * 索引首次使用需抓 193 页(约 20~40s, 边抓边返回已抓部分), 抓完缓存 12h, 之后毫秒级。
 * 传 debug:true 时返回 _dbg 调试信息(扫描进度/耗时)。
 */
async function search(params, context) {
    try {
        const p = normalizeParams(params);
        let keyword = "";
        const keys = ["keyword", "wd", "kw", "q", "word", "query", "key", "name", "searchWord"];
        for (const k of keys) {
            if (p[k] != null && String(p[k]).trim() !== "") { keyword = String(p[k]); break; }
        }
        keyword = decodeMaybeUrl(keyword).trim();
        OmniBox.log("[bttwo] [search] 入参=" + JSON.stringify(params || {}) + " 解析关键词=" + keyword + " from=" + (context && context.from));
        if (!keyword) return { page: 1, pagecount: 1, total: 0, list: [] };

        // 路径 1: 站点自带搜索(当前站点后端对任何关键词都返回 0 条, 修复后自动生效)
        try {
            const html = await fetchText(SITE_HOST + "/search?q=" + encodeURIComponent(keyword));
            const cards = parseCards(html);
            if (cards.length > 0) {
                const countM = html.match(/找到\s*<span[^>]*>(\d+)<\/span>\s*个结果/);
                const total = countM ? parseInt(countM[1], 10) : cards.length;
                return { page: 1, pagecount: 1, total: total, list: cards };
            }
        } catch (e) {
            OmniBox.log("[bttwo] [search] 站点搜索异常(继续走本地索引): " + (e && e.message));
        }

        // 路径 2: 本地全站片库索引
        const t0 = Date.now();
        const meta = await ensureIndex(INDEX_FOREGROUND_BUDGET_MS);
        const items = await idxLoadAll(meta);
        const matched = idxSearch(items, keyword);
        const outList = matched.slice(0, 100).map(function (it) {
            return {
                vod_id: it[0],
                vod_name: it[1],
                vod_pic: it[2] || "",
                vod_year: it[3] || "",
                vod_douban_score: it[4] || "",
                vod_remarks: it[5] || ""
            };
        });
        const resp = { page: 1, pagecount: 1, total: matched.length, list: outList };
        if (p.debug) {
            resp._dbg = {
                ms: Date.now() - t0,
                scanned: Math.max(0, (meta.next || 1) - 1),
                pc: meta.pc || 0,
                done: !!meta.done,
                indexed: items.length,
                siteTotal: meta.total || 0,
                blockedUntil: meta.blockedUntil || 0
            };
        }
        return resp;
    } catch (e) {
        OmniBox.log("[bttwo] [search] 失败: " + (e && e.message));
        return { page: 1, pagecount: 1, total: 0, list: [] };
    }
}

async function detail(params, context) {
    try {
        OmniBox.log("[bttwo] [detail] 入参=" + JSON.stringify(params || {}) + " from=" + (context && context.from));
        const p = normalizeParams(params);
        const slug = extractSlug(p.videoId || p.vod_id || p.id || "");
        if (!slug) return { list: [] };
        const cacheKey = "detail_" + slug;
        let payload = await getCache(cacheKey);
        if (!payload) {
            const html = await fetchText(SITE_HOST + "/play/" + slug);
            const d = parseDetailPage(html, slug);
            payload = JSON.stringify({ list: d.vod_play_sources.length ? [d] : [] });
            await setCache(cacheKey, payload, 600);
        }
        return JSON.parse(payload);
    } catch (e) {
        OmniBox.log("[bttwo] [detail] 失败: " + (e && e.message));
        return { list: [] };
    }
}

/**
 * 上游 m3u8 绑定 OmniBox 服务器出口 IP(调用 /video/play 的 IP), 直连客户端 404;
 * 改由服务端反代代拉, 反代会把 m3u8 内分片也重写为代理地址(规范 §4.1)。
 */
function toProxyPlayUrl(url, context) {
    const text = String(url || "");
    if (DIRECT_PLAY || !text) return text;
    if (text.indexOf(PROXY_PATH) >= 0) return text; // 防止二次包装
    const base = ((context && context.baseURL) || PROXY_BASE || "").replace(/\/+$/, "");
    return base ? base + PROXY_PATH + "?url=" + encodeURIComponent(text) : text;
}

/**
 * playId = "{dataid}|{选集页slug}"(detail 生成)。
 * userlink 每次页面渲染实时签发、短期有效, 必须实时取, 严禁缓存。
 * 返回的 urls 已改写为 proxy-play 反代地址(见 toProxyPlayUrl)。
 */
async function play(params, context) {
    try {
        OmniBox.log("[bttwo] [play] 入参=" + JSON.stringify(params || {}) + " from=" + (context && context.from));
        const p = normalizeParams(params);
        const playId = String(p.playId || "");
        const parts = playId.split("|");
        if (parts.length !== 2 || !parts[0] || !parts[1]) {
            OmniBox.log("[bttwo] [play] playId 格式非法: " + playId);
            return { urls: [], flag: p.flag || "", header: {}, parse: 0 };
        }
        const dataid = parts[0];
        const slug = parts[1];
        // 实时取 userlink(不缓存)
        const pageHtml = await fetchText(SITE_HOST + "/play/" + slug);
        const ulM = pageHtml.match(/userlink:'([^']+)'/);
        if (!ulM) throw new Error("页面未找到 userlink");
        const userlink = ulM[1];
        const playUrl = await buildPlayUrl(dataid, slug, "1080", userlink);
        const body = await fetchText(playUrl, { headers: { Accept: "application/json", Referer: SITE_HOST + "/play/" + slug } });
        const json = JSON.parse(body);
        if (!json || json.code !== 200 || !json.data || !Array.isArray(json.data.quality_urls)) {
            OmniBox.log("[bttwo] [play] 接口返回异常: " + body.slice(0, 200));
            return { urls: [], flag: p.flag || "", header: {}, parse: 0 };
        }
        // 只取未锁定的 m3u8, 按 bitrate 降序取最高
        const unlocked = json.data.quality_urls
            .filter(function (q) { return q && q.mtype === "m3u8" && !q.locked && /^https?:\/\//.test(String(q.url || "")); })
            .sort(function (a, b) { return (b.bitrate || 0) - (a.bitrate || 0); });
        if (!unlocked.length) {
            OmniBox.log("[bttwo] [play] 无可用清晰度(全部为 VIP 锁定): " + dataid);
            return { urls: [], flag: p.flag || "", header: {}, parse: 0 };
        }
        const best = unlocked[0];
        return {
            urls: [{ name: best.title || best.description || "默认", url: toProxyPlayUrl(String(best.url), context) }],
            flag: p.flag || "",
            header: {},
            parse: 0
        };
    } catch (e) {
        OmniBox.log("[bttwo] [play] 失败: " + (e && e.message));
        return { urls: [], flag: (params && params.flag) || "", header: {}, parse: 0 };
    }
}

// ==================== 入参工具 ====================
function normalizeParams(params) {
    if (params && typeof params === "object") return params;
    if (typeof params === "string") {
        try {
            const obj = JSON.parse(params);
            if (obj && typeof obj === "object") return obj;
        } catch (e) { /* 非 JSON, 按原样返回 */ }
    }
    return {};
}

function decodeMaybeUrl(s) {
    let out = String(s || "");
    for (let i = 0; i < 2; i++) {
        if (!/%[0-9a-fA-F]{2}/.test(out)) break;
        try {
            const dec = decodeURIComponent(out);
            if (dec === out) break;
            out = dec;
        } catch (e) {
            break;
        }
    }
    return out;
}

module.exports = { home, category, search, detail, play };
runner.run(module.exports);
