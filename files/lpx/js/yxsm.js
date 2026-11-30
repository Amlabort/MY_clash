/*
 * 英雄杀 兑换中心 自动兑换（红码 + 绿码）(Loon 脚本)
 *
 * 接口：POST https://comm.ams.game.qq.com/ide/
 *
 * ===== 绿码（汉字数字，如 叁柒壹壹捌）两步流程（已实测打通）=====
 *   步骤1 验证：iChartId=400311, sIdeToken=HENlSz
 *        exchangeCode=<码>, area, plat, code=""
 *        成功返回 ret=0（此时不消耗码）
 *
 *   步骤2 领取：iChartId=400312, sIdeToken=g2oYfN
 *        exchangeCode=<码>, area, plat, code="", type=<礼包编号>
 *        成功返回 ret=0 "领取成功"，jData.data = "packageId|道具名"
 *        ★ 关键：400312 必须重新带上 exchangeCode/area/plat，只传 type 会报 190001
 *
 * ===== 绿码礼包 type 对应（实测）=====
 *   1=慕容  2=西施  3=?  4=头像框  6=?  7=褒姒
 *   （页面 lottery1..lottery7，跳过 lottery5；type=2 已确认是西施）
 *
 * ===== 红码（16/18位字母数字）=====
 *   iChartId=126529, sIdeToken=g8CrJx
 *   参数 sCdkey=<码>, sVerifyCode=<验证码>（红码需要图形验证码）
 *
 * ===== 返回码 =====
 *   0       成功 / 验证通过
 *   200001  口令码不存在
 *   200003  请勿重复领取（该码已用）
 *   100002  活动已结束
 *   100008  验证码错误
 *   190001  系统繁忙 / 参数缺失
 *   110001  请求过于频繁
 *
 * ===== 票据限制 =====
 *   msdkEncodeParam 几小时过期，需从「游戏内打开兑换页」重新获取。
 */

/* ---------------- 配置 ---------------- */
const DEFAULTS = {
  ideUrl: "https://comm.ams.game.qq.com/ide/",
  appid: "100738178",
  // 绿码两步流程
  chartVerify: "400311",
  tokenVerify: "HENlSz",
  chartClaim: "400312",
  tokenClaim: "g2oYfN",
  // 红码流程（成语式，不需要验证码、不需要选礼包）
  chartCode: "126588",
  tokenCode: "ekaXH7",
  // 旧的 CDK 流程（16/18位字母数字，需要图形验证码，保留备用）
  chartRed: "126529",
  tokenRed: "g8CrJx",
  // ===== 角色信息 =====
  // 不写死！脚本会在你打开兑换页时自动捕获当前角色并存到本地，之后复用。
  // 这里的空值仅作占位；如需强制指定可填写。
  area: "",
  plat: "",
  roleId: "",
  roleName: "",
  // ===== 绿码礼包类型 type =====
  // 界面从左到右共 6 个选项，对应的 type 值：
  //   7 = 慕容      6 = 任桓之     3 = 小师妹
  //   4 = 头像框    2 = 西施       1 = 褒姒
  // 依据：页面 pop15 容器 DOM 顺序为 lottery7,6,4,3,2,1（lottery5 已注释不显示），
  //       flex 布局下 DOM 顺序即界面从左到右的顺序。
  // 已实测：type=2 → 返回 "4664209|短视频彩蛋礼包+西施碎片*3"，确认西施=2。
  //
  // 支持配置多个（用 | 分隔），按优先级依次尝试：
  //   一个绿码只能兑换一个礼包，脚本会用第一个成功的类型。
  //   例如 "7|2" 表示先试慕容，失败再试西施。
  giftType: "7",
  // 待兑换的码，用 | 分隔（手动指定；留空则只用万箭助手自动拉取）
  codes: "",
  // ===== 万箭助手（微信小程序）取码接口 =====
  // token 不写死！在微信里打开一次「万箭助手」小程序，脚本会自动捕获 JWT 并保存。
  // 也可在此填一个备用 token（捕获不到时使用）。
  wanjianToken: "",
  wanjianRedUrl:
    "https://hkapi.iuno.site/api/v1/redeem-code-entries/page?page=1&pageSize=20&type=red",
  wanjianGreenUrl:
    "https://hkapi.iuno.site/api/v1/redeem-code-entries/page?page=1&pageSize=20&type=green",
  // 是否自动从万箭助手拉取新码
  fetchCodes: true,
  // 只处理最近几天的码（万箭助手列表含历史码，取近 3 天即可）
  recentDays: 3,
  // 最多兑换多少个码（0 = 不限制，全试）
  maxCodes: 0,
  // 兑换间隔（毫秒），红码较快、绿码两步稍长
  interval: 2500,
  // 调试开关：true 时会记录每个被拦截的请求（含无关请求），平时保持 false
  verbose: false,
};

const STORE_KEY = "yxsm_ticket_v3";
const ROLE_KEY = "yxsm_role";
const isRequest = typeof $request !== "undefined";

/* ---------------- 礼包类型常量（必须在 buildConfig 之前定义） ---------------- */
/** Argument 声明顺序 */
const ARG_ORDER = ["gift", "retry", "days", "maxcodes"];

/** 礼包名称 → type（按界面从左到右） */
const GIFT_BY_NAME = {
  "慕容": "7",
  "任桓之": "6",
  "小师妹": "3",
  "头像框": "4",
  "西施": "2",
  "褒姒": "1",
};

/** type → 礼包名称 */
const GIFT_NAME_BY_TYPE = {
  "7": "慕容",
  "6": "任桓之",
  "3": "小师妹",
  "4": "头像框",
  "2": "西施",
  "1": "褒姒",
};

/** 界面显示顺序 */
const GIFT_ORDER = ["慕容", "任桓之", "小师妹", "头像框", "西施", "褒姒"];

const C = buildConfig();

/**
 * 解析插件 [Argument] 传入的参数。
 *
 * 兼容两种形式：
 *  1) 官方新语法：script("xxx.js", {${gift}, ${retry}, ${days}, ${maxcodes}})
 *     → $argument 是「按声明顺序的值数组」或用 & 拼成的字符串
 *  2) 旧式键值对：giftType=7&recentDays=3
 */
function buildConfig() {
  const raw = typeof $argument !== "undefined" ? $argument : null;

  // 统一转成「值数组」
  let values = [];
  if (Array.isArray(raw)) {
    values = raw.map((v) => (v === undefined || v === null ? "" : String(v)));
  } else if (raw && typeof raw === "object") {
    // 对象形式：按声明顺序取值
    values = ARG_ORDER.map((k) => {
      const v = raw[k];
      return v === undefined || v === null ? "" : String(v);
    });
    // 也兼容对象里用 giftType 等键名
    if (!values[0] && raw.giftType) values[0] = String(raw.giftType);
    if (!values[2] && raw.recentDays) values[2] = String(raw.recentDays);
    if (!values[3] && raw.maxCodes) values[3] = String(raw.maxCodes);
  } else if (typeof raw === "string" && raw.length > 0) {
    const s = String(raw).trim();
    if (s.indexOf("=") !== -1) {
      // 键值对形式
      const kv = {};
      s.split("&").forEach((p) => {
        const i = p.indexOf("=");
        if (i > 0) kv[p.slice(0, i)] = p.slice(i + 1);
      });
      values = [
        kv.gift || kv.giftType || "",
        kv.retry || "",
        kv.days || kv.recentDays || "",
        kv.maxcodes || kv.maxCodes || "",
      ];
    } else {
      // 逗号分隔：gift,retry,days,maxcodes
      values = s.split(",").map((x) => x.trim());
    }
  }

  // 从值数组里按位置取值
  const at = (i) => (values[i] === undefined ? "" : String(values[i]).trim());

  // ---- 礼包名称 → type ----
  const giftName = at(0);                 // 如 "慕容"
  const retryOn = String(at(1)).toLowerCase(); // 是否开启备选
  const wantRetry = retryOn === "true" || retryOn === "1" || retryOn === "yes";

  // 解析出礼包 type 列表
  let giftTypes;
  if (giftName && GIFT_BY_NAME[giftName]) {
    // 选中了具体礼包
    giftTypes = [GIFT_BY_NAME[giftName]];
    if (wantRetry) {
      // 追加其它礼包作为备选（保持界面顺序：慕容、任桓之、小师妹、头像框、西施、褒姒）
      GIFT_ORDER.forEach((name) => {
        if (name !== giftName) giftTypes.push(GIFT_BY_NAME[name]);
      });
    }
  } else if (/^[0-9|]+$/.test(giftName)) {
    // 兼容直接填 type 数字（如 "7" 或 "7|2"）
    giftTypes = giftName.split("|").map((s) => s.trim()).filter((s) => s);
  } else {
    // 没选或无法识别 → 用默认（慕容）
    giftTypes = String(DEFAULTS.giftType).split("|");
  }

  const daysNum = parseInt(at(2), 10);
  const maxNum = parseInt(at(3), 10);

  return {
    ideUrl: DEFAULTS.ideUrl,
    appid: DEFAULTS.appid,
    chartVerify: DEFAULTS.chartVerify,
    tokenVerify: DEFAULTS.tokenVerify,
    chartClaim: DEFAULTS.chartClaim,
    tokenClaim: DEFAULTS.tokenClaim,
    chartCode: DEFAULTS.chartCode,
    tokenCode: DEFAULTS.tokenCode,
    chartRed: DEFAULTS.chartRed,
    tokenRed: DEFAULTS.tokenRed,
    area: DEFAULTS.area,
    plat: DEFAULTS.plat,
    roleId: DEFAULTS.roleId,
    roleName: DEFAULTS.roleName,
    giftTypes: giftTypes,
    giftName: GIFT_NAME_BY_TYPE[giftTypes[0]] || giftTypes[0],
    codes: DEFAULTS.codes,
    wanjianToken: DEFAULTS.wanjianToken,
    wanjianRedUrl: DEFAULTS.wanjianRedUrl,
    wanjianGreenUrl: DEFAULTS.wanjianGreenUrl,
    fetchCodes: DEFAULTS.fetchCodes,
    recentDays: isNaN(daysNum) ? DEFAULTS.recentDays : daysNum,
    maxCodes: isNaN(maxNum) ? DEFAULTS.maxCodes : maxNum,
    interval: DEFAULTS.interval,
    verbose: DEFAULTS.verbose,
    _argRaw: String(raw),
    _argValues: values.join(" | ") || "(空)",
  };
}

/* ---------------- 工具 ---------------- */
function urlEncode(obj) {
  return Object.keys(obj)
    .map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(obj[k] == null ? "" : obj[k]))
    .join("&");
}

function shortUrl(u) {
  if (!u) return "(无)";
  const s = String(u);
  const q = s.indexOf("?");
  const base = q > 0 ? s.slice(0, q) : s;
  const m = base.match(/^https?:\/\/([^\/]+)(\/.*)?$/);
  return m ? m[1] + (m[2] || "") : base.slice(0, 60);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** 把响应 data 统一转成字节数组（兼容 string / Uint8Array） */
function toBytes(data) {
  if (!data) return [];
  if (typeof data === "string") {
    const b = [];
    for (let i = 0; i < data.length; i++) b.push(data.charCodeAt(i) & 0xff);
    return b;
  }
  if (data.length !== undefined) {
    const b = [];
    for (let i = 0; i < data.length; i++) b.push(data[i] & 0xff);
    return b;
  }
  return [];
}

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
      if (b < 0x80) { s += String.fromCharCode(b); i += 1; }
      else if (b >= 0xc0 && b < 0xe0 && i + 1 < bytes.length) {
        s += String.fromCharCode(((b & 0x1f) << 6) | (bytes[i + 1] & 0x3f)); i += 2;
      } else if (b >= 0xe0 && b < 0xf0 && i + 2 < bytes.length) {
        s += String.fromCharCode(((b & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f)); i += 3;
      } else if (b >= 0xf0 && i + 3 < bytes.length) {
        const cp = ((b & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f);
        s += cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? "\ufffd" : String.fromCodePoint(cp);
        i += 4;
      } else i += 1;
    } catch (e) { i += 1; }
  }
  return s;
}

/**
 * 判断码类型。
 *
 * 实测结论：
 *   绿码 = 汉字数字（叁柒壹壹捌 / 叁柒玖壹零），走两步流程（400311 验证 → 400312 选礼包领取）
 *   红码 = 汉字成语（和气生财），走 126588 口令流程，一步到位，不选礼包
 *   CDK  = 纯 16/18 位字母数字，走 126529（需图形验证码，基本不用）
 *
 * ★ 必须包含「零」——万箭助手的绿码里 "叁柒玖壹零"、"柒零捌零贰" 都含零，
 *   漏掉会导致被误判成红码，进而走错流程报"兑换码不存在"。
 *
 * 另外兼容：大写数字（壹贰叁…）、简体数字（一二三…）、以及「〇」。
 */
const GREEN_CHARS = "零〇壹贰叁肆伍陆柒捌玖拾一二三四五六七八九十";

function isGreenCode(s) {
  if (!s) return false;
  for (let i = 0; i < s.length; i++) {
    if (GREEN_CHARS.indexOf(s[i]) === -1) return false;
  }
  return s.length >= 3;
}

function detectType(code) {
  const s = String(code).replace(/\s/g, "");
  // 纯 16/18 位字母数字 → CDK（按红码处理）
  if (/^[0-9a-zA-Z]{16}$/.test(s) || /^[0-9a-zA-Z]{18}$/.test(s)) return "cdk";
  // 全部是中文数字（含「零」）→ 绿码
  if (isGreenCode(s)) return "green";
  // 其余（成语等汉字）→ 红码
  return "red";
}

/* ---------------- 捕获票据 ---------------- */
const WANJIAN_KEY = "yxsm_wanjian_token";

/**
 * 捕获万箭助手的 JWT。
 * 小程序请求头里带 Authorization: Bearer xxx，抓到后存起来。
 * 同时解析 JWT 的 exp，便于提醒用户何时过期。
 */
function captureWanjianToken(url, headers) {
  const where = (function () {
    const mm = String(url).match(/^https?:\/\/([^\/?#]+)(\/[^?#]*)?/);
    return mm ? mm[1] + (mm[2] || "") : String(url).slice(0, 50);
  })();

  let auth = "";
  Object.keys(headers).forEach((k) => {
    if (k.toLowerCase() === "authorization") auth = headers[k];
  });
  // 没有 Authorization 的请求很常见（静态资源等），静默跳过
  if (!auth) return false;

  const m = String(auth).match(/Bearer\s+(.+)$/i);
  if (!m) {
    console.log("[兑换] 万箭请求 " + where + " — Authorization 非 Bearer 格式: " + String(auth).slice(0, 40));
    return false;
  }
  const token = m[1].trim();
  if (token.length < 40) {
    console.log("[兑换] 万箭请求 " + where + " — token 过短(" + token.length + ")，忽略");
    return false;
  }

  const old = loadWanjianToken();
  const isNew = !old || old.token !== token;

  // 解析 JWT 过期时间（第 2 段 payload）
  let exp = 0;
  try {
    const parts = token.split(".");
    if (parts.length >= 2) {
      let payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      while (payload.length % 4) payload += "=";
      // JWT payload 是纯 ASCII 的 JSON，直接按 ASCII 解，不能用 utf8 解码
      const json = b64decodeAscii(payload);
      const obj = JSON.parse(json);
      if (obj.exp) exp = obj.exp * 1000;
    }
  } catch (e) {
    log("JWT 解析失败: " + e);
  }

  $persistentStore.write(JSON.stringify({ token: token, exp: exp, savedAt: Date.now() }), WANJIAN_KEY);

  let expText = "未知";
  if (exp) {
    const d = new Date(exp);
    expText = d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }
  console.log(
    "[兑换] 万箭 token " + (isNew ? "已更新" : "已存在（未变化）") +
    " | 有效期至 " + expText +
    " | 长度 " + token.length
  );
  return !!isNew;
}

function pad2(n) {
  return (n < 10 ? "0" : "") + n;
}

function loadWanjianToken() {
  const raw = $persistentStore.read(WANJIAN_KEY);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

/** 取可用的万箭 token（优先本地捕获，其次配置里的兜底） */
function getWanjianToken() {
  const saved = loadWanjianToken();
  if (saved && saved.token) {
    // 检查是否过期
    if (saved.exp && Date.now() > saved.exp) {
      log("万箭 token 已过期（" + new Date(saved.exp).toISOString().slice(0, 10) + "），请重新打开万箭助手");
      return "";
    }
    return saved.token;
  }
  return C.wanjianToken || "";
}

function captureTicket() {
  const url = ($request && $request.url) || "";
  const headers = $request.headers || {};
  let cookie = "";
  Object.keys(headers).forEach((k) => {
    if (k.toLowerCase() === "cookie") cookie = headers[k];
  });

  // 调试开关：为 true 时会记录每个被拦截的请求（噪声很大，仅排查时用）
  const verbose = C.verbose === true;

  const host = (function () {
    const m = url.match(/^https?:\/\/([^\/?#]+)/);
    return m ? m[1] : url.slice(0, 40);
  })();

  // 万箭助手的请求：只抓带 Authorization 的
  if (url.indexOf("iuno.site") !== -1) {
    const got = captureWanjianToken(url, headers);
    if (!got && verbose) {
      log("捕获: " + host + " — 未抓到 token");
    }
    return true;
  }

  // 只处理兑换页入口：必须带 msdkEncodeParam，其余请求一律静默跳过
  if (url.indexOf("msdkEncodeParam") === -1) {
    if (verbose) log("捕获: " + host + " — 无 msdkEncodeParam，跳过");
    return false;
  }

  const qi = url.indexOf("?");
  if (qi < 0) return false;
  const params = {};
  url.slice(qi + 1).split("&").forEach((p) => {
    const i = p.indexOf("=");
    if (i > 0) params[decodeURIComponent(p.slice(0, i))] = decodeURIComponent(p.slice(i + 1));
  });

  const msdk = params.msdkEncodeParam || "";
  if (!msdk) return false;

  const old = loadTicket();
  const isNew = !old || old.msdkEncodeParam !== msdk;

  const keep = {
    msdkEncodeParam: msdk,
    openid: params.openid || "",
    appid: params.appid || C.appid,
    timestamp: params.timestamp || "",
    sig: params.sig || "",
    version: params.version || "",
    algorithm: params.algorithm || "v2",
    encode: params.encode || "2",
    easRefer: params.eas_refer || "",
    platid: params.platid || "",
    cookie: cookie,
    savedAt: Date.now(),
  };
  $persistentStore.write(JSON.stringify(keep), STORE_KEY);

  console.log(
    "[兑换] 票据" + (isNew ? "已更新" : "无变化（同一张）") + "\n" +
    "      openid : " + (keep.openid || "(无)") + "\n" +
    "      票据长度: " + msdk.length + " 字符\n" +
    "      Cookie : " + (cookie ? "有" : "无")
  );
  return !!isNew;
}

function loadTicket() {
  const raw = $persistentStore.read(STORE_KEY);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

/* ---------------- 角色信息（自动获取并缓存） ---------------- */

/**
 * 从心悦的 GetRecentRoleList 接口获取本账号角色，并缓存到本地。
 * 该接口用最后保存的 openid 换取角色（openid 来自兑换页 URL）。
 *
 * 返回 {area, plat, roleId, roleName} 或 null
 */
async function fetchRole(t) {
  // 优先用缓存（同账号，且必须是完整角色）
  const cached = loadRole();
  if (isValidRole(cached) && cached.openid && t.openid && cached.openid === t.openid) {
    log("使用缓存角色: " + cached.roleName + "（" + (cached.zoneName || "区服" + cached.area) + "）");
    return cached;
  }
  // 缓存不完整则丢弃，重新拉取
  if (cached && !isValidRole(cached)) {
    log("缓存角色数据不完整，重新获取");
  }

  if (!t.openid) {
    log("缺少 openid，无法自动获取角色");
    return null;
  }

  // 借用心悦接口：GetRecentRoleList（需要心悦的登录头）
  // 该请求由 qiandao.js 的凭证支撑，这里用同一套 t-* 头
  const roleHeaders = {
    "user-agent":
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 tgclub/6.5.1.27",
    "content-type": "application/proto",
    "accept": "application/proto",
    "t-version": "6.5.1.27",
    "t-mode": "true",
    "t-appid": C.appid,
    "t-openid": t.openid,
    "t-device-type": "ios",
    "t-account-type": "qc",
    "X-Qiandao-Script": "1",
  };
  // 如果之前保存过心悦凭证，带上它的 token
  const xinyueCred = readStore("xinyue_creds_v2") || readStore("gift_headers");
  if (xinyueCred) {
    Object.keys(xinyueCred).forEach((k) => {
      if (/^t-/i.test(k) || /^x-xy/i.test(k)) roleHeaders[k] = xinyueCred[k];
    });
  }

  // 请求体：f2="ios" f4="xinyue" f5=1187 f7=1 f8=1
  const body = [0x12, 0x03, 0x69, 0x6f, 0x73]; // f2 "ios"
  body.push(0x22, 0x06); // f4, len 6
  "xinyue".split("").forEach((c) => body.push(c.charCodeAt(0)));
  body.push(0x28, 0xa3, 0x09); // f5 = 1187
  body.push(0x38, 0x01); // f7 = 1
  body.push(0x40, 0x01); // f8 = 1

  const r = await new Promise((resolve) => {
    $httpClient.post({
      url: "https://bgw.xinyue.qq.com/amp2.RoleSrv/GetRecentRoleList",
      headers: roleHeaders,
      body: new Uint8Array(body),
    }, (error, response, data) => {
      if (error) { resolve({ error: String(error) }); return; }
      resolve({ bytes: toBytes(data) });
    });
  });

  if (r.error || !r.bytes || !r.bytes.length) {
    log("自动获取角色失败: " + (r.error || "无响应"));
    return null;
  }

  const role = parseRoleFromResponse(r.bytes, t.openid);
  if (role) {
    $persistentStore.write(JSON.stringify(role), ROLE_KEY);
    log("已获取并保存角色: " + role.roleName + "（area=" + role.area + "）");
  } else {
    log("响应里没有解析到角色");
  }
  return role;
}

/** 解析 GetRecentRoleList 响应里的角色对象 */
function parseRoleFromResponse(bytes, openid) {
  try {
    const top = pbParse(bytes);
    const f3 = top.filter((x) => x.field === 3 && x.wire === 2)[0];
    if (!f3 || !f3.bytes) return null;
    const rf = pbParse(Array.prototype.slice.call(f3.bytes));
    const pickStr = (n) => {
      const x = rf.filter((y) => y.field === n && y.wire === 2)[0];
      return x && x.bytes ? utf8FromBytes(Array.prototype.slice.call(x.bytes)) : "";
    };
    const pickNum = (n) => {
      const x = rf.filter((y) => y.field === n && y.wire === 0)[0];
      return x ? String(x.value) : "";
    };
    const zoneB64 = pickStr(6);
    const nameB64 = pickStr(8);
    const roleId = pickStr(1) || openid;
    // 注意：角色对象里的 f3 是区服ID(area)，f5 语义不明（实测为1，不可作 plat）。
    // plat 应该来自兑换页入口 URL 的 platid 参数，这里默认 "0"（安卓/iOS 通用）。
    const cachedTicket = loadTicket();
    const platFromEntry = (cachedTicket && cachedTicket.platid) ? cachedTicket.platid : "0";
    return {
      openid: openid || "",
      roleId: roleId,
      roleName: b64decode(nameB64) || "未知角色",
      zoneB64: zoneB64,
      zoneName: b64decode(zoneB64) || zoneB64,
      area: pickNum(3) || "2",
      plat: platFromEntry,
      savedAt: Date.now(),
    };
  } catch (e) {
    return null;
  }
}

function loadRole() {
  const raw = $persistentStore.read(ROLE_KEY);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

/** 判断角色缓存是否完整可用（必须有 roleName，否则是半成品） */
function isValidRole(r) {
  return !!(r && r.roleName && String(r.roleName).length > 0 && r.roleName !== "undefined");
}

/** 极简 protobuf 解析 */
function pbParse(bytes) {
  const out = [];
  let pos = 0;
  const readVarint = () => {
    let r = 0, shift = 0, b;
    do {
      if (pos >= bytes.length) break;
      b = bytes[pos++];
      r += (b & 0x7f) * Math.pow(2, shift);
      shift += 7;
    } while (b & 0x80);
    return r;
  };
  while (pos < bytes.length) {
    const tag = readVarint();
    if (!tag) break;
    const w = tag & 7;
    const f = Math.floor(tag / 8);
    if (w === 0) out.push({ field: f, wire: w, value: readVarint() });
    else if (w === 2) {
      const len = readVarint();
      out.push({ field: f, wire: w, bytes: bytes.slice(pos, pos + len) });
      pos += len;
    } else if (w === 1) { out.push({ field: f, wire: w, bytes: bytes.slice(pos, pos + 8) }); pos += 8; }
    else if (w === 5) { out.push({ field: f, wire: w, bytes: bytes.slice(pos, pos + 4) }); pos += 4; }
    else break;
  }
  return out;
}

/** 字节数组 → UTF-8 文本 */
function decodeText(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] & 0xff;
    if (b < 0x80) { s += String.fromCharCode(b); continue; }
    // 这里只处理 2/3 字节情况（角色名/区服名足够）
    s += "\ufffd";
  }
  return s;
}

/** 字节数组按 UTF-8 解码为可读文本 */
function utf8FromBytes(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i] & 0xff;
    try {
      if (b < 0x80) { out += String.fromCharCode(b); i += 1; }
      else if (b >= 0xc0 && b < 0xe0 && i + 1 < bytes.length) {
        out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[i + 1] & 0x3f));
        i += 2;
      } else if (b >= 0xe0 && b < 0xf0 && i + 2 < bytes.length) {
        out += String.fromCharCode(((b & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f));
        i += 3;
      } else if (b >= 0xf0 && i + 3 < bytes.length) {
        const cp = ((b & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f);
        out += cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? "\ufffd" : String.fromCodePoint(cp);
        i += 4;
      } else i += 1;
    } catch (e) { i += 1; }
  }
  return out;
}

/** base64 → UTF-8 文本（用于角色名/区服名等中文） */
function b64decode(str) {
  return utf8FromBytes(b64ToBytes(str));
}

/** base64 → 直接按 ASCII 转字符串（用于 JWT payload 这类纯 ASCII 内容） */
function b64decodeAscii(str) {
  const bytes = b64ToBytes(str);
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

/** base64 字符串 → 字节数组 */
function b64ToBytes(str) {
  if (!str) return [];
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const clean = String(str).replace(/[^A-Za-z0-9+/]/g, "");
  const bytes = [];
  for (let i = 0; i + 3 < clean.length; i += 4) {
    const n = (chars.indexOf(clean[i]) << 18) | (chars.indexOf(clean[i + 1]) << 12) |
      (chars.indexOf(clean[i + 2]) << 6) | chars.indexOf(clean[i + 3]);
    bytes.push((n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff);
  }
  // 处理末尾剩余（= 填充的情况）
  const rest = clean.length % 4;
  if (rest === 2) {
    const n = (chars.indexOf(clean[clean.length - 2]) << 18) | (chars.indexOf(clean[clean.length - 1]) << 12);
    bytes.push((n >> 16) & 0xff);
  } else if (rest === 3) {
    const n = (chars.indexOf(clean[clean.length - 3]) << 18) | (chars.indexOf(clean[clean.length - 2]) << 12) |
      (chars.indexOf(clean[clean.length - 1]) << 6);
    bytes.push((n >> 16) & 0xff, (n >> 8) & 0xff);
  }
  return bytes;
}

function log(msg) {
  console.log("[兑换] " + msg);
}

function readStore(key) {
  const raw = $persistentStore.read(key);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

/* ---------------- 兑换 ---------------- */
function baseParams(t) {
  return {
    appid: t.appid || C.appid,
    version: t.version || "3.3.321i",
    timestamp: t.timestamp || "",
    sig: t.sig || "",
    encode: t.encode || "2",
    algorithm: t.algorithm || "v2",
    openid: t.openid || "",
    source: "",
    msdkEncodeParam: t.msdkEncodeParam || "",
    e_code: "0",
    g_code: "0",
    eas_url: "http%253A%252F%252Fyxsm.qq.com%252Fcp%252Fa20220401cdk%252Findexv2.html",
    eas_refer: t.easRefer || "http%253A%252F%252Fyxsm.qq.com%252F",
  };
}

function doPost(params) {
  return new Promise((resolve) => {
    const body = urlEncode(params);
    const t = loadTicket() || {};
    const headers = {
      "Host": "comm.ams.game.qq.com",
      "Accept": "application/json, text/plain, */*",
      "Content-Type": "application/x-www-form-urlencoded",
      "Origin": "https://yxsm.qq.com",
      "Referer": "https://yxsm.qq.com/",
      "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MSDK/3.3.321i QQAPPID/" + C.appid,
      "Accept-Language": "zh-CN,zh-Hans;q=0.9",
      "X-Qiandao-Script": "1",
    };
    if (t.cookie) headers["Cookie"] = t.cookie;
    $httpClient.post({ url: C.ideUrl, headers: headers, body: body }, (error, response, data) => {
      if (error) { resolve({ error: String(error) }); return; }
      resolve({ status: response && response.status, text: toText(data) });
    });
  });
}

function parseRet(text) {
  let json = null;
  try { json = JSON.parse(text); } catch (e) {
    return { ok: false, ret: null, msg: "非JSON: " + text.slice(0, 80) };
  }
  const ret = json.ret !== undefined ? json.ret : json.iRet;
  const d = json.jData || {};
  return {
    ok: ret === 0,
    ret: ret,
    msg: d.sMsg || json.sMsg || "",
    data: d.data || "",
    raw: json,
  };
}

/** 绿码：验证(400311) → 领取(400312)，角色信息动态传入 */
async function exchangeGreen(code, role) {
  const t = loadTicket();
  const base = baseParams(t);
  const area = role.area || "2";
  const plat = role.plat || "0";

  // 步骤1：验证
  const vParams = Object.assign({}, base, {
    iChartId: C.chartVerify,
    iSubChartId: C.chartVerify,
    sIdeToken: C.tokenVerify,
    code: "",
    area: area,
    plat: plat,
    exchangeCode: code,
  });
  const vr = await doPost(vParams);
  if (vr.error) {
    log("绿码「" + code + "」验证请求失败: " + vr.error);
    return { code: code, type: "green", ok: false, msg: "验证请求失败: " + vr.error };
  }
  const v = parseRet(vr.text);
  if (!v.ok) {
    return { code: code, type: "green", ok: false, ret: v.ret, msg: "验证失败: " + v.msg };
  }

  // 要尝试的礼包类型列表（已由 buildConfig 解析好）
  const types = (C.giftTypes && C.giftTypes.length) ? C.giftTypes : ["7"];

  log("绿码「" + code + "」验证通过（" + role.roleName + "，" +
    (role.zoneName || "默认区服") + "），准备领取礼包 " +
    types.map((t) => GIFT_NAME_BY_TYPE[t] || ("type" + t)).join("→"));

  // 步骤2：逐个 type 尝试领取，第一个成功即停
  let lastFail = null;
  for (let i = 0; i < types.length; i++) {
    const giftType = types[i];
    const giftName = GIFT_NAME_BY_TYPE[giftType] || ("type" + giftType);
    await sleep(1500);

    const cParams = Object.assign({}, base, {
      iChartId: C.chartClaim,
      iSubChartId: C.chartClaim,
      sIdeToken: C.tokenClaim,
      code: "",
      area: area,
      plat: plat,
      exchangeCode: code,
      type: giftType,
    });
    const cr = await doPost(cParams);
    if (cr.error) {
      lastFail = { ret: null, msg: "领取请求失败: " + cr.error };
      log("绿码「" + code + "」type=" + giftType + "(" + giftName + ") 请求失败: " + cr.error);
      continue;
    }
    const c = parseRet(cr.text);

    // data 形如 "4664209|短视频彩蛋礼包+西施碎片*3"
    let reward = "";
    if (c.data) {
      const parts = String(c.data).split("|");
      reward = parts.length > 1 ? parts[1] : parts[0];
    }

    if (c.ok) {
      log("绿码「" + code + "」用 type=" + giftType + "(" + giftName + ") 领取成功" +
        (reward ? "，获得: " + reward : ""));
      return {
        code: code, type: "green", ok: true, ret: c.ret,
        msg: c.msg, reward: reward, giftUsed: giftType,
      };
    }

    lastFail = { ret: c.ret, msg: c.msg };
    log("绿码「" + code + "」type=" + giftType + "(" + giftName + ") 失败: ret=" +
      c.ret + " " + c.msg + (i < types.length - 1 ? "，尝试下一个" : ""));
  }

  return {
    code: code, type: "green", ok: false,
    ret: lastFail ? lastFail.ret : null,
    msg: (lastFail ? lastFail.msg : "无可尝试的礼包类型"),
  };
}

/**
 * 红码：成语式，走 126588 口令流程，不需要验证码、不需要选礼包。
 *
 * 实测返回差异（关键）：
 *   码不存在        → jData.iFrom=1, jData.sMsg=null, jData.result=null, 外层 sMsg="succ"
 *   码存在但已领过   → jData.iFrom=2, jData.result="10063",
 *                    jData.sMsg="抱歉，您已领取过该兑换码，无法重复领取"
 *   领取成功        → jData.iFrom=2, jData.result 为其它值
 */
async function exchangeRed(code, role) {
  const t = loadTicket();
  const params = Object.assign({}, baseParams(t), {
    iChartId: C.chartCode,
    iSubChartId: C.chartCode,
    sIdeToken: C.tokenCode,
    sContent: code,
    platId: role.plat || "0",
    areaId: role.area || "2",
    roleId: role.roleId || "",
    roleName: role.roleName || "",
  });
  const r = await doPost(params);
  if (r.error) return { code: code, type: "red", ok: false, msg: "请求失败: " + r.error };

  let json = null;
  try { json = JSON.parse(r.text); } catch (e) {
    return { code: code, type: "red", ok: false, msg: "非JSON: " + r.text.slice(0, 80) };
  }
  const d = json.jData || {};
  const iFrom = String(d.iFrom || "");
  const result = d.result === null || d.result === undefined ? "" : String(d.result);
  const innerMsg = d.sMsg || "";
  const outerMsg = json.sMsg || "";

  // 码不存在
  if (iFrom === "1" || (!innerMsg && !result && outerMsg === "succ")) {
    return {
      code: code, type: "red", ok: false, ret: json.ret,
      status: "notfound",
      msg: "兑换码不存在或已失效",
    };
  }

  // 已领过
  if (result === "10063" || innerMsg.indexOf("已领取") !== -1) {
    return {
      code: code, type: "red", ok: false, ret: json.ret,
      status: "used",
      msg: innerMsg || "已领取过该兑换码",
    };
  }

  // 其它：视为成功
  if (json.ret === 0 && iFrom === "2") {
    return {
      code: code, type: "red", ok: true, ret: json.ret,
      status: "success",
      msg: innerMsg || "领取成功",
    };
  }

  return {
    code: code, type: "red", ok: false, ret: json.ret,
    status: "unknown",
    msg: innerMsg || outerMsg || "未识别的响应",
  };
}

/** CDK 码（16/18位字母数字），走 126529，需要图形验证码 */
async function exchangeCdk(code) {
  const t = loadTicket();
  const params = Object.assign({}, baseParams(t), {
    iChartId: C.chartRed,
    iSubChartId: C.chartRed,
    sIdeToken: C.tokenRed,
    sCdkey: code,
    sVerifyCode: "",
  });
  const r = await doPost(params);
  if (r.error) return { code: code, type: "cdk", ok: false, msg: "请求失败: " + r.error };
  const p = parseRet(r.text);
  return { code: code, type: "cdk", ok: p.ok, ret: p.ret, msg: p.msg, reward: p.data };
}

async function exchangeOne(code, role, knownType) {
  const t = loadTicket();
  // 优先用已知类型（来自万箭助手接口的 type 字段），避免靠汉字猜测出错
  const type = knownType || detectType(code);
  if (!t) return { code: code, type: type, ok: false, msg: "缺少票据，请先打开一次兑换页" };
  if (type === "green") return exchangeGreen(code, role);
  if (type === "cdk") return exchangeCdk(code);
  return exchangeRed(code, role);
}

/* ---------------- 万箭助手：拉取最新兑换码 ---------------- */
/**
 * 请求万箭助手的兑换码列表。
 * 返回 [{code, type, id, status}]
 */
function fetchWanjianCodes(type, headersOut) {
  const url = type === "red" ? C.wanjianRedUrl : C.wanjianGreenUrl;
  const token = getWanjianToken();
  if (!token) {
    return Promise.resolve({ error: "万箭助手 token 缺失或已过期，请在微信里打开一次万箭助手小程序" });
  }
  const headers = {
    "Host": "hkapi.iuno.site",
    "content-type": "application/json;charset=UTF-8",
    "X-Player-Protocol": "2",
    "Authorization": "Bearer " + token,
    "Accept": "application/json, text/plain, */*",
    "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.74",
    "Referer": "https://servicewechat.com/wx62829bee829349aa/46/page-frame.html",
    "X-Qiandao-Script": "1",
  };
  if (headersOut) headersOut.push(headers);

  return new Promise((resolve) => {
    // 不显式传 timeout：不同 Loon 版本对单位解释不一致（秒/毫秒），用默认值最稳
    $httpClient.get({ url: url, headers: headers }, (error, response, data) => {
      if (error) { resolve({ error: String(error) }); return; }
      const text = toText(data);
      let json = null;
      try { json = JSON.parse(text); } catch (e) {
        resolve({ error: "非JSON: " + text.slice(0, 80) }); return;
      }
      if (json.code !== 200) {
        resolve({ error: "接口返回 code=" + json.code + " " + (json.msg || "") }); return;
      }
      const items = (json.data && json.data.items) || [];
      const cutoff = Date.now() - C.recentDays * 24 * 3600 * 1000;
      resolve({
        items: items
          .filter((it) => {
            // 按 createdAt 过滤到最近 N 天；没有时间的保留
            if (!it.createdAt) return true;
            const t = Date.parse(it.createdAt);
            return isNaN(t) ? true : t >= cutoff;
          })
          .map((it) => ({
            code: it.code,
            type: it.type || type,
            id: it.id,
            status: it.currentStatus,
            createdAt: it.createdAt || "",
          })),
      });
    });
  });
}

/* ---------------- 主流程 ---------------- */
async function runCron() {
  const t = loadTicket();
  console.log("[兑换] 启动 | 票据=" + (t ? "有（" + Math.floor((Date.now() - t.savedAt) / 60000) + " 分钟前）" : "无"));

  if (!t) {
    console.log("[兑换] 未找到票据，请先在游戏里打开一次兑换中心页面");
    $done();
    return;
  }

  // 0) 获取角色信息（优先缓存，否则自动拉取）
  let role = await fetchRole(t);
  if (!role) {
    console.log("[兑换] 无法获取角色信息，兑换可能失败。");
    console.log("[兑换] 解决办法：打开一次游戏内兑换页（脚本会自动记录角色）");
    // 用空值继续尝试（服务端可能用账号默认角色）
    role = { area: "2", plat: "0", roleId: t.openid || "", roleName: "", zoneName: "" };
  }

  // 待兑换列表：[{code, type}]，type 直接取自万箭助手接口的 type 字段，不做猜测
  let codes = (C.codes || "")
    .split("|")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((c) => ({ code: c, type: detectType(c) }));  // 手动填的才需要判断

  const seen = {};
  codes.forEach((x) => { seen[x.code] = true; });

  // 从万箭助手拉最新码（接口已给出 type）
  if (C.fetchCodes) {
    console.log("[兑换] 从万箭助手拉取兑换码...");
    const red = await fetchWanjianCodes("red");
    if (red.error) console.log("[兑换] 红码拉取失败: " + red.error);
    else {
      console.log("[兑换] 红码 " + red.items.length + " 条: " +
        red.items.slice(0, 5).map((x) => x.code).join(",") + (red.items.length > 5 ? "..." : ""));
      red.items.forEach((it) => {
        if (seen[it.code]) return;
        seen[it.code] = true;
        codes.push({ code: it.code, type: it.type || "red" });
      });
    }

    await sleep(800);

    const green = await fetchWanjianCodes("green");
    if (green.error) console.log("[兑换] 绿码拉取失败: " + green.error);
    else {
      console.log("[兑换] 绿码 " + green.items.length + " 条: " +
        green.items.slice(0, 5).map((x) => x.code).join(",") + (green.items.length > 5 ? "..." : ""));
      green.items.forEach((it) => {
        if (seen[it.code]) return;
        seen[it.code] = true;
        codes.push({ code: it.code, type: it.type || "green" });
      });
    }
  }

  if (codes.length === 0) {
    console.log("[兑换] 没有待兑换的码");
    $done();
    return;
  }

  // 限制数量（maxCodes=0 时不限制，全部试）
  if (C.maxCodes > 0 && codes.length > C.maxCodes) {
    console.log("[兑换] 共 " + codes.length + " 个码，本轮只处理前 " + C.maxCodes + " 个");
    codes = codes.slice(0, C.maxCodes);
  }

  console.log(
    "[兑换] 本轮处理 " + codes.length + " 个码（" +
    codes.filter((x) => x.type === "red").length + " 红 / " +
    codes.filter((x) => x.type === "green").length + " 绿）" +
    " | 绿码礼包: " +
    (C.giftTypes || []).map((t) => (GIFT_NAME_BY_TYPE[t] || ("type" + t)) + "(" + t + ")").join("→") +
    " | 取近 " + C.recentDays + " 天"
  );
  const results = [];
  for (let i = 0; i < codes.length; i++) {
    const item = codes[i];
    let res;
    try {
      // 直接传入接口给的 type，exchangeOne 不再自行判断
      res = await exchangeOne(item.code, role, item.type);
    } catch (e) {
      // 单个码异常不能中断整轮
      console.log("[兑换] " + item.code + " 处理异常: " + (e && e.message ? e.message : e));
      res = { code: item.code, type: item.type, ok: false, msg: "异常: " + e };
    }
    results.push(res);

    // 状态化日志
    let statusText;
    if (res.ok) statusText = "✅ 领取成功";
    else if (res.status === "used") statusText = "⚠️ 已领过";
    else if (res.status === "notfound") statusText = "❌ 码无效";
    else statusText = "❌ 失败";

    console.log(
      "[兑换] " + typeLabel(res.type) + "「" + res.code + "」 -> " + statusText +
      (res.ret !== undefined ? "（ret=" + res.ret + "）" : "") +
      (res.msg ? " " + res.msg : "") +
      (res.reward ? " | 获得: " + res.reward : "")
    );
    if (i < codes.length - 1) await sleep(C.interval);
  }

  const okCount = results.filter((r) => r.ok).length;
  console.log("[兑换] 完成：共 " + results.length + " 个，成功 " + okCount + " 个");
  $done();
}

/** type 值 → 日志显示名 */
function typeLabel(t) {
  if (t === "green") return "绿码";
  if (t === "cdk") return "CDK";
  return "红码";
}

/** 从任意响应文本里提取可能的兑换码（绿码汉字数字 + 红码成语 + CDK） */
function extractCodes(text) {
  const found = [];
  const src = String(text);

  // 1) 汉字数字码（绿码），如 叁柒壹壹捌、叁柒玖壹零（含「零」）
  const numHan = /[零〇壹贰叁肆伍陆柒捌玖拾一二三四五六七八九十]{3,}/g;
  const m1 = src.match(numHan);
  if (m1) m1.forEach((x) => { if (found.indexOf(x) === -1) found.push(x); });

  // 2) 成语式红码：4 个汉字（绿码里含数字汉字，排除掉）
  const idiom = /[\u4e00-\u9fff]{4}/g;
  const m2 = src.match(idiom);
  if (m2) {
    const skip = [
      "游戏中心", "兑换中心", "英雄杀", "腾讯游戏", "活动规则", "领取成功",
      "口令码不", "兑换码不", "请勿重复", "系统繁忙", "今日领取", "已领取过",
      "无法重复", "敬请期待", "谢谢参与", "活动已结",
    ];
    m2.forEach((x) => {
      if (skip.indexOf(x) !== -1) return;
      if (found.indexOf(x) !== -1) return;
      // 纯汉字数字的已经在第 1 步收录，跳过
      if (isGreenCode(x)) return;
      found.push(x);
    });
  }

  // 3) 16/18 位字母数字（CDK 型）
  const m3 = src.match(/[0-9a-zA-Z]{16,18}/g);
  if (m3) m3.forEach((x) => { if (found.indexOf(x) === -1) found.push(x); });

  return found.slice(0, 20);
}

function doGet(url) {
  return new Promise((resolve) => {
    $httpClient.get({
      url: url,
      headers: { "User-Agent": "Mozilla/5.0 (iPhone)", "Referer": "https://yxsm.qq.com/", "X-Qiandao-Script": "1" },
    }, (error, response, data) => {
      if (error) { resolve({ error: String(error) }); return; }
      resolve({ status: response && response.status, text: toText(data) });
    });
  });
}

/* ---------------- 入口 ---------------- */
if (isRequest) {
  try {
    captureTicket();
  } catch (e) {
    console.log("[兑换] 捕获票据异常: " + (e && e.message ? e.message : e));
  }
  $done({});
} else {
  // 兜底：任何未捕获异常都要输出日志并正常结束，避免 Loon 只显示 Script done
  runCron().catch((e) => {
    console.log("[兑换] 运行异常: " + (e && e.message ? e.message : e));
    try { $done(); } catch (e2) {}
  });
}
