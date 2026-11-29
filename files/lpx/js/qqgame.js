/*
 * QQ游戏中心 每日一键领取 (Loon 脚本)
 *
 * 接口：POST https://ssr.gamecenter.qq.com/kuikly-msr/v1/cgi-bin/welfare-new/exchange-all-gifts
 *   ?from_kuikly=true&g_tk=<g_tk>
 *
 * 工作方式：
 *  1. http-request 模式：打开 QQ 游戏中心礼包页时，抓取 Cookie（含 p_skey）并保存。
 *  2. cron 模式：从 Cookie 的 p_skey 现算 g_tk，调用一键领取，解析每个礼包的结果。
 *
 * 关键点：
 *  - g_tk 由 p_skey 哈希得出，会随登录态变化，不能写死，必须每次现算。
 *  - 返回是 JSON：顶层 code=0 表示请求成功；每个 gift 的 retCode 表示该礼包结果。
 *       retCode 0        -> 领取成功
 *       retCode 200015   -> 未完成任务
 *       retCode 12717011 -> 注册渠道不满足
 */

/* ---------------- 可配置项 ---------------- */
const DEFAULTS = {
  exchangeUrl: "https://ssr.gamecenter.qq.com/kuikly-msr/v1/cgi-bin/welfare-new/exchange-all-gifts",
  appid: "100738178",
  // 请求体（原样来自抓包；appid 若与上面不一致会被自动改写）
  body: '{"areaInfo":{"plat_id":0,"partition":1,"new_role_id":"","area":2,"role_id":"1"},"appid":"100738178","source":0,"miniGameInfo":{"roleName":"","zoneName":"","zoneId":"","hasZoneSvr":false,"roleId":""},"gameType":1}',
  referer: "[kuikly]QQGameCenterActionSheetWelfareTakeAllGiftDialog",
  // 两次请求之间的间隔（毫秒）
  interval: 800,
};

const STORE_KEY = "qqgame_headers";
const isRequest = typeof $request !== "undefined";

/* ---------------- 参数与配置 ---------------- */
const C = buildConfig();

function buildConfig() {
  const raw = typeof $argument !== "undefined" ? $argument : null;
  let parsed = {};
  if (raw && typeof raw === "object") {
    parsed = raw;
  } else if (typeof raw === "string" && raw.length > 0) {
    raw.split("&").forEach((pair) => {
      const i = pair.indexOf("=");
      if (i > 0) parsed[pair.slice(0, i)] = pair.slice(i + 1);
    });
  }
  const pick = (name, aliases) => {
    const keys = (aliases || []).concat([name]);
    for (let i = 0; i < keys.length; i++) {
      const v = parsed[keys[i]];
      if (v !== undefined && v !== null && String(v).length > 0) return String(v);
    }
    return DEFAULTS[name];
  };
  const appid = pick("appid", ["qq-appid"]);
  let body = pick("body", ["qq-body"]);
  // 若配置了不同 appid，同步替换请求体里的 appid
  try {
    const obj = JSON.parse(body);
    if (appid && obj.appid !== appid) {
      obj.appid = appid;
      body = JSON.stringify(obj);
    }
  } catch (e) {
    // 保留原样，发送时再兜底
  }
  return {
    exchangeUrl: pick("exchangeUrl", ["qq-exchange-url"]),
    appid: appid,
    body: body,
    referer: pick("referer", ["qq-referer"]),
    interval: parseInt(pick("interval", ["qq-interval"]), 10) || DEFAULTS.interval,
    _argType: typeof raw,
    _argKeys: Object.keys(parsed).join(",") || "(空)",
  };
}

/* ---------------- QQ g_tk 计算 ---------------- */
/**
 * QQ 的 g_tk 算法：对 skey 做 5381 哈希。
 *   hash = 5381
 *   hash += (hash << 5) + charCode   (每字符)
 *   g_tk = hash & 0x7FFFFFFF
 */
function calcGtk(skey) {
  if (!skey) return 0;
  let hash = 5381;
  for (let i = 0; i < skey.length; i++) {
    hash += (hash << 5) + skey.charCodeAt(i);
    // 防止溢出丢失精度：每步都收敛到 31 位
    hash = hash & 0x7fffffff;
  }
  return hash & 0x7fffffff;
}

/* ---------------- Cookie 工具 ---------------- */
function parseCookie(str) {
  const out = {};
  if (!str) return out;
  String(str)
    .split(";")
    .forEach((pair) => {
      const i = pair.indexOf("=");
      if (i > 0) {
        const k = pair.slice(0, i).trim();
        const v = pair.slice(i + 1).trim();
        if (k) out[k] = v;
      }
    });
  return out;
}

/**
 * 从 Cookie 里挑出可用的 skey。
 *
 * 重要实测结论：
 *  - 游戏中心 API 用的是 Cookie 里的 p_skey（形如 p_uin=o123;p_skey=xxx;uin=123）
 *  - m.qpic.cn 等图片服务用的是 media_p_skey，它是域隔离的，拿去调业务 API 会 403，
 *    必须排除，否则会覆盖掉真正有效的 p_skey。
 *  - 优先级：p_skey > skey > r_skey（排除一切 media_ 前缀的）
 */
function pickSkey(jar) {
  const cands = ["p_skey", "skey", "r_skey", "p_skey_new", "v_skey"];
  for (let i = 0; i < cands.length; i++) {
    if (jar[cands[i]]) return { value: jar[cands[i]], from: cands[i] };
  }
  return null;
}

/** 判断某个 Cookie 键是否是“域隔离、不能用于业务API”的 skey */
function isMediaSkey(key) {
  const k = String(key).toLowerCase();
  return k.indexOf("media_") === 0 || k.indexOf("img_") === 0 || k.indexOf("photo_") === 0;
}

/** 从 Cookie 里取 uin（兼容 media_p_uin 等） */
function pickUin(jar) {
  return jar.uin || jar.p_uin || jar.luin || jar.media_p_uin || "";
}

/** 把 URL 缩短，去掉查询串，日志更清爽 */
function shortUrl(url) {
  if (!url) return "(无URL)";
  const s = String(url);
  const q = s.indexOf("?");
  const base = q > 0 ? s.slice(0, q) : s;
  // 只保留 host + path
  const m = base.match(/^https?:\/\/([^\/]+)(\/.*)?$/);
  if (!m) return base.slice(0, 80);
  return m[1] + (m[2] ? m[2] : "");
}

/** 把时间戳格式化成“几小时前” */
function ageText(ts) {
  if (!ts) return "未知";
  const ms = Date.now() - ts;
  if (ms < 0) return "刚刚";
  const min = Math.floor(ms / 60000);
  if (min < 60) return min + " 分钟前";
  const hr = Math.floor(min / 60);
  if (hr < 24) return hr + " 小时前（" + min + "分钟）";
  const day = Math.floor(hr / 24);
  return day + " 天前（" + hr + "小时）";
}

/* ---------------- 1. 抓取 Cookie ---------------- */
function captureCookie() {
  const headers = $request.headers || {};
  // 跳过脚本自己发出的请求
  const isSelf = Object.keys(headers).some((k) => k.toLowerCase() === "x-qiandao-script");
  if (isSelf) return false;

  let cookie = "";
  let ua = "";
  Object.keys(headers).forEach((k) => {
    const lk = k.toLowerCase();
    if (lk === "cookie") cookie = headers[k];
    if (lk === "user-agent") ua = headers[k];
  });

  const url = ($request && $request.url) || "";

  // 没有 Cookie 的请求：打印一行摘要，便于排查“为什么没抓到”
  if (!cookie) {
    console.log("[QQ] 捕获: 无Cookie | " + shortUrl(url));
    return false;
  }

  const jar = parseCookie(cookie);
  const skey = pickSkey(jar);
  const uin = pickUin(jar);

  if (!skey) {
    // 有 Cookie 但没有可用 skey：把 Cookie 键名打出来，便于判断该页面带的是什么凭据
    const keys = Object.keys(jar);
    const mediaKeys = keys.filter(isMediaSkey);
    console.log(
      "[QQ] 捕获: 无可用skey | " + shortUrl(url) +
      "\n      Cookie键: " + (keys.join(",") || "(空)") +
      (mediaKeys.length
        ? "\n      注意: " + mediaKeys.join(",") + " 是图片服务专用（域隔离），不能用于游戏中心，已忽略"
        : "")
    );
    return false;
  }

  if (!uin) {
    console.log("[QQ] 捕获: 有skey但无uin | " + shortUrl(url));
    return false;
  }

  // 读旧凭证，判断 skey 是否变了
  const old = loadCred();
  const oldSkey = old ? (function () {
    const j = parseCookie(old.cookie);
    const s = pickSkey(j);
    return s ? s.value : "";
  })() : "";
  const isNew = !oldSkey || oldSkey !== skey.value;
  const isSame = !isNew && old && old.uin === uin;

  // 即使 skey 没变，也把凭证完整打印出来（便于随时查看当前凭证）
  console.log(
    "[QQ] 捕获到凭证" + (isNew ? "（新）" : "（未变化）") + "\n" +
    "      URL     : " + shortUrl(url) + "\n" +
    "      uin     : " + uin + "\n" +
    "      skey来源: " + skey.from + "\n" +
    "      skey    : " + skey.value + "\n" +
    "      g_tk    : " + calcGtk(skey.value) + "\n" +
    "      Cookie  : " + cookie + "\n" +
    "      UA      : " + (ua || "(无)")
  );

  if (isSame) {
    return true; // 已经是最新的，不重复写存储
  }

  const keep = {
    cookie: cookie,
    ua: ua,
    savedAt: Date.now(),
    skeyFrom: skey.from,
    uin: uin,
  };
  $persistentStore.write(JSON.stringify(keep), STORE_KEY);
  const check = $persistentStore.read(STORE_KEY);

  console.log("[QQ] 凭证写入" + (check ? "成功" : "失败"));
  return !!check;
}

function handleCapture() {
  captureCookie();
  $done({});
}

/* ---------------- 2. 定时领取 ---------------- */
function loadCred() {
  const raw = $persistentStore.read(STORE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

/** 解析返回 JSON，汇总每个礼包的结果与获得的道具 */
function summarize(json) {
  const lines = [];
  const gotList = [];
  let okCount = 0;
  let failCount = 0;

  if (!json || typeof json !== "object") {
    return { ok: false, msg: "响应不是 JSON", lines: [], gotList: [], okCount: 0, failCount: 0 };
  }
  if (json.code !== 0 && json.code !== undefined) {
    return {
      ok: false,
      msg: "接口返回 code=" + json.code + " " + (json.message || json.msg || ""),
      lines: [],
      gotList: [],
      okCount: 0,
      failCount: 0,
    };
  }

  const gifts = (json.data && json.data.gifts) || [];
  gifts.forEach((item) => {
    const gift = item.gift || {};
    const name = gift.name || "(未命名)";
    const retCode = item.retCode;
    const prompt = item.promptMsg || "";

    // 提取该礼包包含的道具：
    //  - 普通礼包：props 就是该礼包内容
    //  - 周签到礼包（isSign）：只有当 retCode===0（本次真的领到）时，
    //    才把 weekItems 里 got 的项视为本次获得；否则只提示进度
    let props = [];

    if (gift.isSign && Array.isArray(gift.weekItems) && gift.weekItems.length) {
      if (retCode === 0) {
        // 本次签到成功，got 的项即为累计已签到的奖励
        props = gift.weekItems
          .filter((w) => w.got)
          .map((w) => w.name + "（第" + w.signDate + "天）");
      } else {
        // 没领成功，只显示进度，不当作获得
        const gotCount = gift.weekItems.filter((w) => w.got).length;
        const next = (gift.nextSignProps || []).map((p) => p.name);
        props = ["本周进度 " + gotCount + "/" + gift.weekItems.length +
          (next.length ? "，下次可领 " + next.join("、") : "")];
      }
    } else {
      props = (gift.props || []).map((p) => p.name).filter(Boolean);
    }

    const propText = props.length ? props.join("、") : "";

    if (retCode === 0) {
      okCount++;
      gotList.push({ name: name, items: props });
      lines.push("  ✅ " + name + (propText ? " -> " + propText : ""));
    } else {
      failCount++;
      lines.push("  ❌ " + name + " -> " + (prompt || "retCode " + retCode) +
        (propText ? "（可领奖励: " + propText + "）" : ""));
    }
  });

  return {
    ok: okCount > 0,
    msg: "成功 " + okCount + " 项，未达成 " + failCount + " 项",
    lines: lines,
    gotList: gotList,
    okCount: okCount,
    failCount: failCount,
  };
}

/**
 * 把响应 data 统一转成字符串。
 * Loon 两种情况都可能出现：response.data 为 Uint8Array（二进制）或 String。
 * 字符串时直接使用（Loon 已按 UTF-8 解码好）；只有 Uint8Array 才需要手动解码。
 */
function toText(data) {
  if (!data) return "";
  if (typeof data === "string") return data;
  if (data.length === undefined) return String(data);

  const bytes = [];
  for (let i = 0; i < data.length; i++) bytes.push(data[i] & 0xff);
  let s = "";
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i];
    try {
      if (b < 0x80) {
        s += String.fromCharCode(b);
        i += 1;
      } else if (b >= 0xc0 && b < 0xe0 && i + 1 < bytes.length) {
        s += String.fromCharCode(((b & 0x1f) << 6) | (bytes[i + 1] & 0x3f));
        i += 2;
      } else if (b >= 0xe0 && b < 0xf0 && i + 2 < bytes.length) {
        s += String.fromCharCode(
          ((b & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f)
        );
        i += 3;
      } else if (b >= 0xf0 && i + 3 < bytes.length) {
        const cp =
          ((b & 0x07) << 18) |
          ((bytes[i + 1] & 0x3f) << 12) |
          ((bytes[i + 2] & 0x3f) << 6) |
          (bytes[i + 3] & 0x3f);
        if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
          s += "\ufffd";
        } else {
          try {
            s += String.fromCodePoint(cp);
          } catch (e) {
            s += "\ufffd";
          }
        }
        i += 4;
      } else {
        i += 1;
      }
    } catch (e) {
      i += 1;
    }
  }
  return s;
}

function doExchange(cred, gtk) {
  return new Promise((resolve) => {
    const url = C.exchangeUrl + "?from_kuikly=true&g_tk=" + gtk;
    const headers = {
      Host: "ssr.gamecenter.qq.com",
      "Accept": "application/json",
      "Content-Type": "application/json",
      "Origin": "https://ssr.gamecenter.qq.com",
      "Cookie": cred.cookie,
      "User-Agent": cred.ua || "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 QQ/9.2.95",
      "Referer": C.referer,
      "Accept-Language": "zh-CN,zh-Hans;q=0.9",
      "X-Qiandao-Script": "1",
    };
    $httpClient.post({ url: url, headers: headers, body: C.body }, (error, response, data) => {
      if (error) {
        resolve({ error: String(error) });
        return;
      }
      const status = response && response.status;
      const text = toText(data);
      let json = null;
      try {
        json = JSON.parse(text);
      } catch (e) {
        json = null;
      }
      resolve({ status: status, json: json, raw: json ? "" : text.slice(0, 160) });
    });
  });
}

/**
 * 判断返回是否意味着“登录态失效”。
 * QQ 过期时常见表现：code 非 0，或提示未登录/请重新登录。
 */
function isCredExpired(res) {
  if (!res) return false;
  // HTTP 层
  if (res.status === 401 || res.status === 403) return true;
  // 非 JSON（常见于跳登录页）
  if (!res.json) {
    const raw = res.raw || "";
    if (/login|登录|未登录/i.test(raw)) return true;
    return false;
  }
  const json = res.json;
  if (json.code !== 0 && json.code !== undefined) {
    const msg = String(json.message || json.msg || "");
    if (/登录|login|token|凭证|skey|失效|expire/i.test(msg)) return true;
    // 部分情况用错误码表达
    if (json.code === -10012 || json.code === 100006 || json.code === 100007) return true;
  }
  return false;
}

async function runCron() {
  const cred = loadCred();
  console.log("[QQ] 启动: appid=" + C.appid + " | 凭证=" + (cred ? "有" : "无") +
    " | 参数类型=" + C._argType + " 键=[" + C._argKeys + "]");
  if (!cred) {
    console.log("[QQ] 未找到 Cookie，请先打开一次 QQ 游戏中心的礼包页面（或 QQ 里任意使用一次游戏中心）");
    $done();
    return;
  }

  const jar = parseCookie(cred.cookie);
  const skey = pickSkey(jar);
  if (!skey) {
    console.log("[QQ] 已保存的 Cookie 里没有 skey，请在 App 内打开一次礼包页重新抓取");
    $done();
    return;
  }

  const gtk = calcGtk(skey.value);
  console.log(
    "[QQ] 凭证时间: " + ageText(cred.savedAt) +
    " | skey来源=" + skey.from +
    " | g_tk=" + gtk +
    " | uin=" + pickUin(jar)
  );

  const r = await doExchange(cred, gtk);
  if (r.error) {
    console.log("[QQ] 请求失败: " + r.error);
    $done();
    return;
  }
  console.log("[QQ] HTTP " + r.status);

  // 登录态失效：给出明确指引
  if (isCredExpired(r)) {
    console.log(
      "[QQ] 登录态已失效（凭证保存于 " + ageText(cred.savedAt) + "）。\n" +
      "[QQ] 处理方式：打开一次 QQ 游戏中心（进入任意游戏礼包页 / 使用一次游戏中心功能），\n" +
      "[QQ]           插件会自动捕获新 Cookie 并续期，之后定时任务即可恢复正常。\n" +
      "[QQ] 原始响应: " + (r.raw || JSON.stringify(r.json).slice(0, 200))
    );
    $done();
    return;
  }

  if (!r.json) {
    console.log("[QQ] 响应非 JSON: " + r.raw);
    $done();
    return;
  }

  const s = summarize(r.json);
  console.log("[QQ] " + s.msg);
  if (s.lines.length) console.log(s.lines.join("\n"));

  // 汇总本次实际获得的道具
  if (s.gotList && s.gotList.length) {
    console.log("[QQ] 本次领取成功明细:");
    s.gotList.forEach((g) => {
      console.log("  " + g.name + "：" + (g.items && g.items.length ? g.items.join("、") : "（无道具明细）"));
    });
  } else {
    console.log("[QQ] 本次没有新领取成功的礼包（均已领过或条件未达成）");
  }
  $done();
}

if (isRequest) {
  handleCapture();
} else {
  runCron();
}
