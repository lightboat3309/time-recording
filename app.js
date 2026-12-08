/* ============================================================
   专注 · 每日专注时间记录
   纯本地、零依赖；数据存 localStorage（zhuanzhu.data.v1）
   规则出处：决策记录.docx [2026-12-07]
   - 记录方式：实时计时 + 手动补录（计时器为里程碑②）
   - 记录字段：日期、时长/起止、任务名、标签（必填）；
     专注度 1–5、复盘备注（可选）
   - 预设标签：工作 / 学习 / 阅读 / 创作 / 运动，带色点
   - 默认每日目标 120 分钟，点今天卡片「目标」可调整（完整设置在里程碑⑦）
   代码结构约定（同 shalou）：「渲染」标记之前为纯逻辑，
   可被 test-logic.cjs 截取到 vm 沙箱里自检。
   ============================================================ */
"use strict";

var STORE_KEY = "zhuanzhu.data.v1";
var TIMER_KEY = "zhuanzhu.timer.v1";   // 进行中的计时器也持久化，刷新页面不丢
var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
var TIME_RE = /^\d{2}:\d{2}$/;
var MAX_MIN = 1440;          // 单条记录时长上限（分钟）
var TASK_MAX = 60;           // 任务名长度上限
var NOTE_MAX = 300;          // 复盘备注长度上限

var DEFAULT_TAGS = [
  { name: "工作", color: "#4a6fa5" },
  { name: "学习", color: "#5e8c61" },
  { name: "阅读", color: "#c2913d" },
  { name: "创作", color: "#8e7cc3" },
  { name: "运动", color: "#c96f5e" }
];
var DEFAULT_SETTINGS = { dailyGoalMinutes: 120, sound: false, notify: false };

function $(id) { return document.getElementById(id); }

var state = loadState();
var viewDate = todayStr();   // 明细区正在查看的日期
var heatYear = new Date().getFullYear();  // 热力图正在查看的年份
var trendMode = "week";        // 趋势图周期：week / month
var trendAnchor = todayStr();  // 趋势图锚定日期（所在周/月即当前周期）
var timelineExpanded = null;   // 复盘流水展开状态 {ds: true}；首次渲染时展开最近一天
var timelineLimit = 30;        // 复盘流水初始展示天数，「加载更多」每次 +30
var editing = null;          // 正在编辑的记录 id（null = 新增）
var timeMode = "range";      // 表单时间输入方式：range = 起止时间 / direct = 直接填时长
var formTag = null;          // 表单当前选中标签
var formRating = 0;          // 表单当前专注度（0 = 未打分）
var deleteArmed = false;     // 删除按钮两段确认状态
var deleteTimer = null;

// 计时器（里程碑②）：null = 空闲；否则 {mode, running, ended, startedAt, accumulated, wallStart, targetMin}
var timer = loadTimer();
var uiMode = "up";           // 空闲时选择的计时模式
var modalFromTimer = false;  // 当前弹窗是否来自计时复盘（保存后清掉计时器）
var dropArmed = false;       // 放弃计时按钮两段确认状态
var dropResetTimer = null;
var statusFlash = "";        // 计时卡状态行的临时提示
var statusFlashTimer = null;
var tickHandle = null;

/* ================= 时间工具 ================= */

function pad(n) { return String(n).padStart(2, "0"); }

function dstr(d) {
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

function todayStr() { return dstr(new Date()); }

function dayStart(ds) {
  var p = ds.split("-").map(Number);
  return new Date(p[0], p[1] - 1, p[2], 0, 0, 0, 0);
}

function addDays(ds, n) {
  var d = dayStart(ds);
  d.setDate(d.getDate() + n);
  return dstr(d);
}

function weekdayCn(ds) { return "周" + "日一二三四五六"[dayStart(ds).getDay()]; }

function formatDateCn(ds) {
  var d = dayStart(ds);
  return (d.getMonth() + 1) + "月" + d.getDate() + "日（" + weekdayCn(ds) + "）";
}

// "HH:MM" → 当日分钟数
function hm2m(hhmm) {
  var p = hhmm.split(":").map(Number);
  return p[0] * 60 + p[1];
}

// 起止时间 → 分钟数；结束早于开始视为跨到次日；相等返回 0（表单层拒绝）
function minutesBetween(startHHMM, endHHMM) {
  if (!TIME_RE.test(startHHMM || "") || !TIME_RE.test(endHHMM || "")) return NaN;
  var m = hm2m(endHHMM) - hm2m(startHHMM);
  if (m < 0) m += MAX_MIN;
  return m;
}

// 时长 → 中文，如 "2 小时 30 分"（入参为分钟）
function fmtDur(mins) {
  mins = Math.round(mins);
  if (mins <= 0) return "0 分钟";
  if (mins < 60) return mins + " 分钟";
  var h = Math.floor(mins / 60);
  var r = mins % 60;
  return r ? h + " 小时 " + r + " 分" : h + " 小时";
}

// 大数字展示用：150 → [{n:"2",u:"小时"},{n:"30",u:"分"}]
function fmtDurParts(mins) {
  mins = Math.round(mins);
  if (mins <= 0) return [{ n: "0", u: "分钟" }];
  if (mins < 60) return [{ n: String(mins), u: "分钟" }];
  var h = Math.floor(mins / 60);
  var r = mins % 60;
  var out = [{ n: String(h), u: "小时" }];
  if (r) out.push({ n: String(r), u: "分" });
  return out;
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}

function hhmm(d) { return pad(d.getHours()) + ":" + pad(d.getMinutes()); }

/* ================= 计时器（纯逻辑） ================= */

// 已专注毫秒数 = 已累计 + 本轮运行时间（基于时间戳，切后台/刷新不影响精度）
function elapsedMs(t, now) {
  if (!t) return 0;
  return t.accumulated + (t.running && t.startedAt ? now - t.startedAt : 0);
}

// 倒计时剩余毫秒数（正计时返回 NaN）
function remainingMs(t, now) {
  if (!t || t.mode !== "down") return NaN;
  return t.targetMin * 60000 - elapsedMs(t, now);
}

// 秒数 → "MM:SS"，超过 1 小时 → "H:MM:SS"
function fmtClock(totalSec) {
  totalSec = Math.max(0, Math.floor(totalSec));
  var h = Math.floor(totalSec / 3600);
  var m = Math.floor((totalSec % 3600) / 60);
  var s = totalSec % 60;
  return h ? h + ":" + pad(m) + ":" + pad(s) : pad(m) + ":" + pad(s);
}

function validTimer(t) {
  if (!t || typeof t !== "object") return false;
  if (t.mode !== "up" && t.mode !== "down") return false;
  if (typeof t.running !== "boolean" || typeof t.ended !== "boolean") return false;
  if (t.running && t.ended) return false;
  if (!(typeof t.accumulated === "number" && isFinite(t.accumulated) && t.accumulated >= 0)) return false;
  if (t.running && !(typeof t.startedAt === "number" && t.startedAt > 0)) return false;
  if (!t.running && t.startedAt !== null && t.startedAt !== undefined) return false;
  if (!(typeof t.wallStart === "number" && t.wallStart > 0)) return false;
  if (t.mode === "down"
    && !(Number.isInteger(t.targetMin) && t.targetMin >= 1 && t.targetMin <= 240)) return false;
  return true;
}

function loadTimer() {
  try {
    var raw = localStorage.getItem(TIMER_KEY);
    if (raw) {
      var t = JSON.parse(raw);
      if (validTimer(t)) return t;
      if (t != null) console.warn("专注：计时器数据非法，已丢弃");
    }
  } catch (e) {
    console.warn("专注：读取计时器数据失败", e);
  }
  return null;
}

function saveTimer() {
  try {
    if (timer) localStorage.setItem(TIMER_KEY, JSON.stringify(timer));
    else localStorage.removeItem(TIMER_KEY);
  } catch (e) {
    console.warn("专注：保存计时器数据失败", e);
  }
}

// 复盘卡片预填信息：日期归属开始那天；起止 = 实际开始钟点 → 开始钟点+净专注时长
// （中途暂停过的话，结束钟点按扣除暂停的「等效连续结束」计算，可在复盘卡片里改）
// 净时长不足 1 分钟返回 null（不值得入账）；超过 24 小时改用 direct 模式只填分钟数
function buildEndInfo(t) {
  if (!t || t.accumulated < 60000) return null;
  var mins = Math.max(1, Math.round(t.accumulated / 60000));
  var s = new Date(t.wallStart);
  if (t.accumulated >= 24 * 3600 * 1000) {
    return { date: dstr(s), direct: true, minutes: mins };
  }
  var e = new Date(t.wallStart + t.accumulated);
  return { date: dstr(s), direct: false, start: hhmm(s), end: hhmm(e), minutes: mins };
}

/* ================= 数据 ================= */

function cloneTag(t) { return { name: t.name, color: t.color }; }

function validTag(t) {
  return !!(t && typeof t.name === "string" && t.name.trim() !== ""
    && t.name.length <= 12
    && typeof t.color === "string" && /^#[0-9a-f]{6}$/i.test(t.color));
}

// 设置合并：缺失或类型不对的键回落默认值
function mergeSettings(s) {
  var out = {};
  for (var k in DEFAULT_SETTINGS) out[k] = DEFAULT_SETTINGS[k];
  if (s && typeof s === "object") {
    for (var k2 in DEFAULT_SETTINGS) {
      if (typeof s[k2] === typeof DEFAULT_SETTINGS[k2]) out[k2] = s[k2];
    }
    if (!(out.dailyGoalMinutes >= 1 && out.dailyGoalMinutes <= MAX_MIN)) {
      out.dailyGoalMinutes = DEFAULT_SETTINGS.dailyGoalMinutes;
    }
  }
  return out;
}

function defaultState() {
  return {
    version: 1,
    records: [],
    tags: DEFAULT_TAGS.map(cloneTag),
    settings: mergeSettings(null)
  };
}

function validRecord(r, tags) {
  var names = (tags || state.tags).map(function (t) { return t.name; });
  if (!r || typeof r !== "object") return false;
  if (typeof r.id !== "string" || !r.id) return false;
  if (!DATE_RE.test(r.date || "")) return false;
  if (typeof r.minutes !== "number" || !Number.isInteger(r.minutes)
    || r.minutes < 1 || r.minutes > MAX_MIN) return false;
  // 起止时间必须成对：都是 "HH:MM"，或都为空
  var hasSE = TIME_RE.test(r.start || "") && TIME_RE.test(r.end || "");
  var noSE = (r.start === null || r.start === undefined)
    && (r.end === null || r.end === undefined);
  if (!hasSE && !noSE) return false;
  if (typeof r.task !== "string" || r.task.trim() === "" || r.task.length > TASK_MAX) return false;
  if (typeof r.tag !== "string" || names.indexOf(r.tag) === -1) return false;
  if (!(r.rating === null || r.rating === undefined
    || (Number.isInteger(r.rating) && r.rating >= 1 && r.rating <= 5))) return false;
  if (!(r.note === null || r.note === undefined
    || (typeof r.note === "string" && r.note.length <= NOTE_MAX))) return false;
  return true;
}

function loadState() {
  try {
    var raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      var d = JSON.parse(raw);
      if (d && d.version === 1 && Array.isArray(d.records)) {
        var tags = (Array.isArray(d.tags) && d.tags.length)
          ? d.tags.filter(validTag) : DEFAULT_TAGS.map(cloneTag);
        if (!tags.length) tags = DEFAULT_TAGS.map(cloneTag);
        return {
          version: 1,
          records: d.records.filter(function (r) { return validRecord(r, tags); }),
          tags: tags,
          settings: mergeSettings(d.settings)
        };
      }
    }
  } catch (e) {
    console.warn("专注：读取本地数据失败", e);
  }
  return defaultState();
}

function saveState() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
  } catch (e) {
    console.warn("专注：保存本地数据失败", e);
  }
}

function uid() {
  return (typeof crypto !== "undefined" && crypto.randomUUID)
    ? crypto.randomUUID()
    : "r" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

function findRecord(id) {
  for (var i = 0; i < state.records.length; i++) {
    if (state.records[i].id === id) return state.records[i];
  }
  return null;
}

// 排序：有起止时间的按开始时间；无起止的排后面、按创建时间
function cmpRecord(a, b) {
  var as = TIME_RE.test(a.start || "") ? hm2m(a.start) : null;
  var bs = TIME_RE.test(b.start || "") ? hm2m(b.start) : null;
  if (as !== null && bs !== null && as !== bs) return as - bs;
  if (as !== null && bs === null) return -1;
  if (as === null && bs !== null) return 1;
  var ac = String(a.createdAt || ""), bc = String(b.createdAt || "");
  return ac < bc ? -1 : (ac > bc ? 1 : 0);
}

function dayRecords(ds) {
  var out = state.records.filter(function (r) { return r.date === ds; });
  out.sort(cmpRecord);
  return out;
}

function dayTotal(ds) {
  return state.records.reduce(function (s, r) {
    return r.date === ds ? s + r.minutes : s;
  }, 0);
}

// 有记录的日期，倒序（复盘流水时间线用）
function recordDays(records) {
  var recs = records || state.records;
  var set = {};
  for (var i = 0; i < recs.length; i++) set[recs[i].date] = true;
  var days = Object.keys(set);
  days.sort();
  days.reverse();
  return days;
}

// 今日实时合计：已入账记录 + 进行中/待复盘计时器的净时长（决策记录 §3.3「实时计算当日完成百分比」）
function effectiveTodayTotal() {
  var total = dayTotal(todayStr());
  if (timer) total += Math.floor(elapsedMs(timer, Date.now()) / 60000);
  return total;
}

// 当前连续达标天数：今天达标从今天起算；今天还没达标不算断，从昨天往回数
function currentStreak(totalFn, goal, todayDs) {
  if (!(goal > 0)) return 0;
  var ds = todayDs;
  if (totalFn(ds) < goal) ds = addDays(ds, -1);
  var n = 0;
  while (n < 36500 && totalFn(ds) >= goal) {
    n++;
    ds = addDays(ds, -1);
  }
  return n;
}

// 周一=0 … 周日=6（热力图按周排列用）
function mondayIndex(ds) { return (dayStart(ds).getDay() + 6) % 7; }

// 某年每日总时长：{"2026-12-08": 150, ...}
function yearDayTotals(year, records) {
  var recs = records || state.records;
  var pre = String(year) + "-";
  var out = {};
  for (var i = 0; i < recs.length; i++) {
    var r = recs[i];
    if (String(r.date).indexOf(pre) === 0) out[r.date] = (out[r.date] || 0) + r.minutes;
  }
  return out;
}

// 热力图色阶 0–4：0 无记录；1–3 按占每日目标比例分三档；4 达标
function heatLevel(total, goal) {
  if (!(total > 0)) return 0;
  if (!(goal > 0)) return 4;
  var r = total / goal;
  if (r < 0.25) return 1;
  if (r < 0.5) return 2;
  if (r < 1) return 3;
  return 4;
}

// 年度小结：总分钟数 + 达标天数
function yearStats(totals, goal) {
  var total = 0, daysMet = 0;
  for (var ds in totals) {
    total += totals[ds];
    if (goal > 0 && totals[ds] >= goal) daysMet++;
  }
  return { total: total, daysMet: daysMet };
}

/* ---- 周期统计（里程碑⑤：柱状图 + 环形图） ---- */

// ds 所在周的周一
function weekStart(ds) { return addDays(ds, -mondayIndex(ds)); }

// 周期内全部日期：week = 周一起 7 天；month = 当月 1 日到月末
function rangeDays(mode, anchorDs) {
  var out = [];
  if (mode === "week") {
    var s = weekStart(anchorDs);
    for (var i = 0; i < 7; i++) out.push(addDays(s, i));
    return out;
  }
  var d = dayStart(anchorDs);
  var last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  for (var day = 1; day <= last; day++) {
    out.push(dstr(new Date(d.getFullYear(), d.getMonth(), day)));
  }
  return out;
}

// 周期切换：整周 ±7 天；整月先归到 1 号再挪月，避免 31 号溢出
function shiftAnchor(mode, anchorDs, n) {
  if (mode === "week") return addDays(anchorDs, n * 7);
  var d = dayStart(anchorDs);
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  return dstr(d);
}

// 每日分钟数序列（与 days 对齐）
function bucketTotals(days) {
  var totals = {};
  for (var i = 0; i < state.records.length; i++) {
    var r = state.records[i];
    totals[r.date] = (totals[r.date] || 0) + r.minutes;
  }
  return days.map(function (ds) { return { ds: ds, minutes: totals[ds] || 0 }; });
}

// 周期内标签占比：[{tag, minutes, pct}] 按分钟数降序
function tagTotals(days) {
  var set = {};
  for (var i = 0; i < days.length; i++) set[days[i]] = true;
  var map = {};
  for (var j = 0; j < state.records.length; j++) {
    var r = state.records[j];
    if (set[r.date]) map[r.tag] = (map[r.tag] || 0) + r.minutes;
  }
  var out = [];
  for (var t in map) out.push({ tag: t, minutes: map[t] });
  out.sort(function (a, b) { return b.minutes - a.minutes; });
  var whole = out.reduce(function (s, x) { return s + x.minutes; }, 0);
  for (var k = 0; k < out.length; k++) {
    out[k].pct = whole > 0 ? Math.round(out[k].minutes / whole * 100) : 0;
  }
  return out;
}

// 周期标题：月 →「2026 年 12 月」；周 →「12月1日 – 7日」，跨年补年份
function periodLabel(mode, days) {
  var a = dayStart(days[0]);
  var b = dayStart(days[days.length - 1]);
  if (mode === "month") return a.getFullYear() + " 年 " + (a.getMonth() + 1) + " 月";
  var left = (a.getFullYear() !== b.getFullYear() ? a.getFullYear() + "年" : "")
    + (a.getMonth() + 1) + "月" + a.getDate() + "日";
  var right = (b.getMonth() + 1) + "月" + b.getDate() + "日";
  return left + " – " + right;
}

// 环形图中心用：≥60 分钟显示小时（1 位小数，整小时不带 .0），否则分钟
function fmtHoursCn(mins) {
  if (mins >= 60) {
    var h = Math.round(mins / 6) / 10;
    return (Number.isInteger(h) ? h.toFixed(0) : h.toFixed(1)) + " 小时";
  }
  return mins + " 分钟";
}

function tagColor(name) {
  for (var i = 0; i < state.tags.length; i++) {
    if (state.tags[i].name === name) return state.tags[i].color;
  }
  return "#9ca3af"; // 标签已被删除时的兜底灰
}

/* ================= 渲染 ================= */

function render() {
  renderTimer();
  renderToday();
  renderDay();
  renderHeat();
  renderTrend();
  renderTimeline();
}

function renderToday() {
  var ds = todayStr();
  $("todayLabel").textContent = "今天 · " + formatDateCn(ds);
  var total = dayTotal(ds);
  $("todayBig").innerHTML = fmtDurParts(total).map(function (p) {
    return '<span class="num">' + p.n + '</span><span class="unit">' + p.u + '</span>';
  }).join("");
  var n = dayRecords(ds).length;
  $("todaySub").textContent = n ? "共 " + n + " 条专注记录" : "今天还没有记录";
  renderProgress();
}

// 目标进度条 + Streak（今天部分含进行中计时器的实时时长）
function renderProgress() {
  var goal = state.settings.dailyGoalMinutes;
  var today = todayStr();
  var liveTotal = effectiveTodayTotal();
  var pct = goal > 0 ? Math.round(liveTotal / goal * 100) : 0;
  var done = pct >= 100;

  $("goalFill").style.width = Math.min(100, pct) + "%";
  $("goalFill").classList.toggle("done", done);
  $("goalBar").setAttribute("aria-valuenow", String(Math.min(100, pct)));
  $("goalText").textContent = fmtDur(goal);

  var st = $("goalState");
  if (done) {
    st.textContent = "已达标 ✓ · 完成 " + pct + "%";
    st.classList.add("done");
  } else {
    st.textContent = "已完成 " + pct + "% · 还差 " + fmtDur(goal - liveTotal);
    st.classList.remove("done");
  }

  var streak = currentStreak(function (ds) {
    return ds === today ? liveTotal : dayTotal(ds);
  }, goal, today);
  $("streakText").innerHTML = streak > 0
    ? "连续达标 <b>" + streak + "</b> 天"
    : "达标后开启连续打卡";
}

function saveGoalFromInput() {
  var input = $("goalInput");
  var n = parseInt(input.value, 10);
  if (isNaN(n) || n < 5 || n > MAX_MIN) {
    input.classList.add("bad");
    input.focus();
    return;
  }
  input.classList.remove("bad");
  state.settings.dailyGoalMinutes = n;
  saveState();
  $("goalEditor").hidden = true;
  renderProgress();
  renderHeat();      // 色阶按目标比例计算，目标变了热力图同步刷新
  renderTrend();     // 目标参考线与达标柱颜色同步刷新
  renderTimeline();  // 每日「✓ 达标」标记同步刷新
}

function renderDay() {
  var today = todayStr();
  $("dateBig").textContent = (viewDate === today ? "今天 · " : "") + formatDateCn(viewDate);
  $("todayBtn").hidden = viewDate === today;
  $("nextDay").disabled = viewDate >= today;

  var recs = dayRecords(viewDate);
  var list = $("recordList");
  if (!recs.length) {
    list.innerHTML = '<div class="empty"><div>'
      + (viewDate === today ? "今天还没有专注记录" : "这一天还没有专注记录")
      + '</div><div class="empty-s">点击右上角「＋ 补录」手动添加</div></div>';
    return;
  }
  var total = recs.reduce(function (s, r) { return s + r.minutes; }, 0);
  list.innerHTML = recs.map(recRowHtml).join("")
    + '<div class="daysum">共 ' + recs.length + ' 条 · ' + esc(fmtDur(total)) + '</div>';
}

function recRowHtml(r) {
  var meta = [];
  meta.push('<span>' + esc(r.tag) + '</span>');
  if (r.start && r.end) meta.push('<span>' + esc(r.start) + '–' + esc(r.end) + '</span>');
  meta.push('<span>' + esc(fmtDur(r.minutes)) + '</span>');

  var rate = "";
  if (r.rating) {
    rate = '<span class="rec-rate" title="专注度 ' + r.rating + ' / 5">';
    for (var i = 1; i <= 5; i++) rate += '<i class="rr' + (i <= r.rating ? ' on' : '') + '"></i>';
    rate += '</span>';
  }

  return '<div class="rec" data-id="' + esc(r.id) + '" role="button" tabindex="0" title="点击编辑">'
    + '<i class="rec-dot" style="background:' + esc(tagColor(r.tag)) + '"></i>'
    + '<div class="rec-main">'
    + '<div class="rec-task">' + esc(r.task) + '</div>'
    + '<div class="rec-meta">' + meta.join('<span class="sep">·</span>') + rate + '</div>'
    + (r.note ? '<div class="rec-note">' + esc(r.note) + '</div>' : "")
    + '</div>'
    + '<span class="rec-chev">›</span>'
    + '</div>';
}

/* ================= 年度热力图（渲染） ================= */

function renderHeat() {
  var year = heatYear;
  var curYear = new Date().getFullYear();
  $("yearLabel").textContent = year + " 年";
  $("nextYear").disabled = year >= curYear;

  var goal = state.settings.dailyGoalMinutes;
  var totals = yearDayTotals(year);
  var stats = yearStats(totals, goal);
  $("heatSum").textContent = "共 " + fmtDur(stats.total) + " · 达标 " + stats.daysMet + " 天";

  // 从 1 月 1 日所在周的周一开始，逐周铺格子到 12 月 31 日所在周结束
  var today = todayStr();
  var dec31 = new Date(year, 11, 31);
  var cursor = new Date(year, 0, 1);
  cursor.setDate(cursor.getDate() - mondayIndex(dstr(cursor)));

  var cells = [];
  var months = [];
  var col = 0;
  var lastLabeled = -1;
  while (true) {
    var colMonth = -1;
    for (var dow = 0; dow < 7; dow++) {
      var ds = dstr(cursor);
      var inYear = cursor.getFullYear() === year;
      var cls = "hc";
      var attrs = "";
      if (inYear && colMonth === -1) colMonth = cursor.getMonth() + 1;
      if (!inYear) {
        cls += " out";                       // 补齐周对齐的跨年空格
      } else if (ds > today) {
        cls += " future";                    // 今年还没到的日子
      } else {
        var m = totals[ds] || 0;
        cls += " lv" + heatLevel(m, goal);
        var md = (cursor.getMonth() + 1) + "月" + cursor.getDate() + "日";
        attrs = ' data-ds="' + ds + '" title="'
          + esc(md + " · " + (m > 0 ? fmtDur(m) : "无专注记录")) + '"';
      }
      cells.push('<i class="' + cls + '"' + attrs + "></i>");
      cursor.setDate(cursor.getDate() + 1);
    }
    // 每列取第一个属于本年度的月份做顶部标签（13px = 11px 格 + 2px 间距）
    if (colMonth !== -1 && colMonth !== lastLabeled) {
      months.push('<span style="left:' + (col * 13) + 'px">' + colMonth + "月</span>");
      lastLabeled = colMonth;
    }
    col++;
    if (cursor.getTime() > dec31.getTime()) break;
  }
  $("heatGrid").innerHTML = cells.join("");
  $("heatMonths").innerHTML = months.join("");
}

/* ================= 趋势与占比（渲染） ================= */

function renderTrend() {
  var days = rangeDays(trendMode, trendAnchor);
  var today = todayStr();
  $("trendLabel").textContent = periodLabel(trendMode, days);
  $("trendNext").disabled = days[days.length - 1] >= today;

  var segBtns = $("trendModeSeg").querySelectorAll(".seg-btn");
  for (var i = 0; i < segBtns.length; i++) {
    segBtns[i].classList.toggle("on", segBtns[i].dataset.mode === trendMode);
  }

  var goal = state.settings.dailyGoalMinutes;
  var buckets = bucketTotals(days);
  var scaleMax = goal > 0 ? goal : 60;
  for (var b = 0; b < buckets.length; b++) {
    if (buckets[b].minutes > scaleMax) scaleMax = buckets[b].minutes;
  }

  // 目标参考线（虚线）
  var gl = $("trendGoalLine");
  gl.hidden = !(goal > 0);
  if (goal > 0) gl.style.bottom = (goal / scaleMax * 100).toFixed(2) + "%";

  // 柱状图 + 底部日期标签
  var bars = [];
  var labels = [];
  var weekCn = ["一", "二", "三", "四", "五", "六", "日"];
  for (var k = 0; k < buckets.length; k++) {
    var bk = buckets[k];
    var future = bk.ds > today;
    var hPct = future ? 0 : Math.min(100, bk.minutes / scaleMax * 100);
    if (!future && bk.minutes > 0 && hPct < 2) hPct = 2;   // 有值至少露一小截
    var attrs = "";
    if (!future) {
      var d = dayStart(bk.ds);
      attrs = ' data-ds="' + bk.ds + '" title="'
        + esc((d.getMonth() + 1) + "月" + d.getDate() + "日 · "
          + (bk.minutes > 0 ? fmtDur(bk.minutes) : "无记录")) + '"';
    }
    var met = goal > 0 && !future && bk.minutes >= goal;
    bars.push('<div class="bar-col' + (future ? " future" : "") + '"' + attrs + ">"
      + (future ? "" : '<i class="bar' + (met ? " met" : "") + '" style="height:' + hPct.toFixed(2) + '%"></i>')
      + "</div>");
    var lbl = trendMode === "week" ? weekCn[k] : String(dayStart(bk.ds).getDate());
    labels.push('<span class="' + (bk.ds === today ? "today" : (future ? "future" : "")) + '">' + lbl + "</span>");
  }
  $("trendBars").innerHTML = bars.join("");
  $("trendLabels").innerHTML = labels.join("");

  // 环形图：r=15.915 → 周长恰为 100，dasharray 直接用百分比
  var segs = tagTotals(days);
  var whole = segs.reduce(function (s, x) { return s + x.minutes; }, 0);
  var svg = '<svg class="donut" viewBox="0 0 42 42" aria-hidden="true">'
    + '<circle class="donut-bg" cx="21" cy="21" r="15.915"/>';
  var cum = 0;
  for (var s2 = 0; s2 < segs.length; s2++) {
    var p = whole > 0 ? segs[s2].minutes / whole * 100 : 0;
    if (p <= 0) continue;
    svg += '<circle cx="21" cy="21" r="15.915" fill="none" stroke="'
      + esc(tagColor(segs[s2].tag)) + '" stroke-width="5" stroke-dasharray="'
      + p.toFixed(3) + " " + (100 - p).toFixed(3) + '" stroke-dashoffset="'
      + (25 - cum).toFixed(3) + '"/>';
    cum += p;
  }
  svg += "</svg>";
  $("donutWrap").innerHTML = svg
    + '<div class="donut-center">'
    + '<span class="dnum">' + esc(whole > 0 ? fmtHoursCn(whole) : "0 分钟") + "</span>"
    + '<span class="dsub">' + (whole > 0 ? "总投入" : "暂无数据") + "</span>"
    + "</div>";
  $("donutLegend").innerHTML = segs.map(function (x) {
    return '<div class="legend-row"><i class="dot" style="background:' + esc(tagColor(x.tag)) + '"></i>'
      + '<span class="lname">' + esc(x.tag) + "</span>"
      + '<span class="lpct">' + esc(fmtDur(x.minutes)) + " · " + x.pct + "%</span></div>";
  }).join("");
}

/* ================= 复盘流水时间线（渲染） ================= */

function renderTimeline() {
  var days = recordDays();
  var goal = state.settings.dailyGoalMinutes;
  var today = todayStr();

  // 首次渲染：默认展开最近有记录的一天
  if (timelineExpanded === null) {
    timelineExpanded = {};
    if (days[0]) timelineExpanded[days[0]] = true;
  }

  var list = $("tlList");
  if (!days.length) {
    list.innerHTML = '<div class="empty"><div>还没有复盘流水</div>'
      + '<div class="empty-s">计时或补录的专注会按天沉淀在这里</div></div>';
    return;
  }

  var visible = days.slice(0, timelineLimit);
  var html = visible.map(function (ds) {
    var recs = dayRecords(ds);
    var total = recs.reduce(function (s, r) { return s + r.minutes; }, 0);
    var open = !!timelineExpanded[ds];
    var d = dayStart(ds);
    var head = '<button type="button" class="tl-head" data-ds="' + esc(ds) + '" aria-expanded="' + open + '">'
      + '<span class="tl-chev' + (open ? " open" : "") + '" aria-hidden="true">▶</span>'
      + '<span class="tl-date">' + (d.getMonth() + 1) + "月" + d.getDate() + "日（" + weekdayCn(ds) + "）</span>"
      + (ds === today ? '<span class="tl-badge">今天</span>' : "")
      + (goal > 0 && total >= goal ? '<span class="tl-met">✓ 达标</span>' : "")
      + '<span class="tl-sum">' + recs.length + " 条 · " + esc(fmtDur(total)) + "</span>"
      + "</button>";
    var body = open ? '<div class="tl-body">' + recs.map(tlRecHtml).join("") + "</div>" : "";
    return '<div class="tl-day">' + head + body + "</div>";
  }).join("");

  if (days.length > visible.length) {
    html += '<button type="button" class="tl-more" id="tlMore">加载更多（还有 '
      + (days.length - visible.length) + " 天）</button>";
  }
  list.innerHTML = html;
}

function tlRecHtml(r) {
  var meta = ['<span>' + esc(r.tag) + "</span>", "<span>" + esc(fmtDur(r.minutes)) + "</span>"];
  var rate = "";
  if (r.rating) {
    rate = '<span class="rec-rate" title="专注度 ' + r.rating + ' / 5">';
    for (var i = 1; i <= 5; i++) rate += '<i class="rr' + (i <= r.rating ? " on" : "") + '"></i>';
    rate += "</span><span>" + r.rating + " / 5</span>";
  }
  return '<div class="tl-rec" data-id="' + esc(r.id) + '" role="button" tabindex="0" title="点击编辑">'
    + '<div class="tl-rec-top">'
    + '<i class="rec-dot" style="background:' + esc(tagColor(r.tag)) + '"></i>'
    + '<span class="tl-task">' + esc(r.task) + "</span>"
    + '<span class="tl-time">' + esc(r.start && r.end ? r.start + "–" + r.end : "") + "</span>"
    + "</div>"
    + '<div class="rec-meta">' + meta.join('<span class="sep">·</span>') + rate + "</div>"
    + (r.note ? '<div class="tl-note">' + esc(r.note) + "</div>" : "")
    + "</div>";
}

function renderFormTags() {
  $("fTags").innerHTML = state.tags.map(function (t) {
    return '<button type="button" class="tag-chip' + (t.name === formTag ? ' on' : '')
      + '" data-tag="' + esc(t.name) + '" aria-pressed="' + (t.name === formTag) + '">'
      + '<i class="dot" style="background:' + esc(t.color) + '"></i>' + esc(t.name) + '</button>';
  }).join("");
}

function renderFormRating() {
  var dots = $("fRating").querySelectorAll(".rate-dot");
  for (var i = 0; i < dots.length; i++) {
    var v = Number(dots[i].dataset.v);
    dots[i].classList.toggle("on", formRating > 0 && v <= formRating);
  }
  $("rateText").textContent = formRating ? formRating + " / 5" : "";
}

/* ================= 计时器（渲染与控制） ================= */

function downMinutes() {
  var n = parseInt($("downMin").value, 10);
  if (isNaN(n)) n = 25;
  return Math.min(240, Math.max(1, n));
}

function syncChips() {
  var cur = String(downMinutes());
  var chips = $("downSet").querySelectorAll(".chip");
  for (var i = 0; i < chips.length; i++) {
    chips[i].classList.toggle("on", chips[i].dataset.min === cur);
  }
}

function flashStatus(msg) {
  statusFlash = msg;
  renderTimer();
  if (statusFlashTimer) clearTimeout(statusFlashTimer);
  statusFlashTimer = setTimeout(function () {
    statusFlash = "";
    statusFlashTimer = null;
    renderTimer();
  }, 2800);
}

function renderTimer() {
  var now = Date.now();
  var curMode = timer ? timer.mode : uiMode;

  var segBtns = $("timerModeSeg").querySelectorAll(".seg-btn");
  for (var i = 0; i < segBtns.length; i++) {
    segBtns[i].classList.toggle("on", segBtns[i].dataset.mode === curMode);
    segBtns[i].disabled = !!timer;
  }
  $("downSet").hidden = curMode !== "down" || !!timer;
  if (curMode === "down" && !timer) syncChips();

  // 大时钟：倒计时进行中显示剩余（向上取整）；其余显示已专注（向下取整）
  var clock;
  if (!timer) clock = fmtClock(curMode === "down" ? downMinutes() * 60 : 0);
  else if (timer.ended) clock = fmtClock(timer.accumulated / 1000);
  else if (timer.mode === "down") clock = fmtClock(Math.ceil(Math.max(0, remainingMs(timer, now)) / 1000));
  else clock = fmtClock(elapsedMs(timer, now) / 1000);
  $("timerClock").textContent = clock;

  // 状态行
  var st;
  if (statusFlash) st = statusFlash;
  else if (!timer) st = curMode === "up"
    ? "正计时 · 自由记录连续专注时长"
    : downMinutes() + " 分钟倒计时 · 结束时自动弹出复盘卡片";
  else if (timer.ended) st = timer.mode === "down" && timer.accumulated >= timer.targetMin * 60000
    ? "时间到 · 复盘并入账本次专注"
    : "已结束 · 复盘并入账本次专注";
  else if (timer.running) st = "专注中 · 开始于 " + hhmm(new Date(timer.wallStart));
  else st = "已暂停 · 可继续或提前结束";
  $("timerStatus").textContent = st;

  // 控制按钮
  var dropHtml = '<button type="button" class="linkish-drop' + (dropArmed ? ' armed' : '')
    + '" data-act="drop">' + (dropArmed ? "确认放弃？" : (timer && timer.ended ? "放弃" : "放弃计时")) + "</button>";
  var ctl;
  if (!timer) ctl = '<button type="button" class="primary big" data-act="start">开始专注</button>';
  else if (timer.ended) ctl = '<button type="button" class="primary big" data-act="review">复盘入账</button>' + dropHtml;
  else if (timer.running) ctl = '<button type="button" class="ghost big" data-act="pause">暂停</button>'
    + '<button type="button" class="primary big" data-act="finish">结束并保存</button>' + dropHtml;
  else ctl = '<button type="button" class="primary big" data-act="resume">继续</button>'
    + '<button type="button" class="ghost big" data-act="finish">结束并保存</button>' + dropHtml;
  // 仅在状态变化时重绘按钮，避免计时 tick 打断键盘焦点
  if ($("timerCtl").innerHTML !== ctl) $("timerCtl").innerHTML = ctl;

  // 倒计时进度条
  var showBar = !!timer && timer.mode === "down";
  $("timerBar").hidden = !showBar;
  if (showBar) {
    var pct = Math.min(100, elapsedMs(timer, now) / (timer.targetMin * 60000) * 100);
    $("timerBarFill").style.width = pct.toFixed(2) + "%";
  }

  // 计时中实时刷新今日目标进度
  renderProgress();
}

function startTimer() {
  var now = Date.now();
  timer = {
    mode: uiMode,
    running: true,
    ended: false,
    startedAt: now,
    accumulated: 0,
    wallStart: now,
    targetMin: uiMode === "down" ? downMinutes() : null
  };
  saveTimer();
  ensureTick();
  renderTimer();
}

function pauseTimer() {
  if (!timer || !timer.running) return;
  var now = Date.now();
  timer.accumulated += now - timer.startedAt;
  timer.startedAt = null;
  timer.running = false;
  saveTimer();
  stopTick();
  renderTimer();
}

function resumeTimer() {
  if (!timer || timer.running || timer.ended) return;
  timer.startedAt = Date.now();
  timer.running = true;
  saveTimer();
  ensureTick();
  renderTimer();
}

// 提前结束：停表并弹出复盘卡片；不足 1 分钟直接放弃并提示
function finishTimer() {
  if (!timer || timer.ended) return;
  if (timer.running) {
    timer.accumulated += Date.now() - timer.startedAt;
    timer.startedAt = null;
    timer.running = false;
  }
  if (timer.accumulated < 60000) {
    timer = null;
    saveTimer();
    stopTick();
    flashStatus("本次专注不足 1 分钟，未记录");
    return;
  }
  timer.ended = true;
  saveTimer();
  stopTick();
  renderTimer();
  openModal(null, buildEndInfo(timer));
}

// 倒计时归零：净时长按目标值封顶（切后台导致晚发现也不多算），openReview 控制是否自动弹窗
function completeTimer(openReview) {
  if (!timer || timer.mode !== "down" || !timer.running) return;
  timer.accumulated = timer.targetMin * 60000;
  timer.startedAt = null;
  timer.running = false;
  timer.ended = true;
  saveTimer();
  stopTick();
  renderTimer();
  if (openReview) openModal(null, buildEndInfo(timer));
}

function openReview() {
  if (timer && timer.ended) openModal(null, buildEndInfo(timer));
}

function onDropTimer(btn) {
  if (!dropArmed) {
    dropArmed = true;
    btn.classList.add("armed");
    btn.textContent = "确认放弃？";
    dropResetTimer = setTimeout(function () {
      dropArmed = false;
      dropResetTimer = null;
      renderTimer();
    }, 3000);
    return;
  }
  if (dropResetTimer) { clearTimeout(dropResetTimer); dropResetTimer = null; }
  dropArmed = false;
  timer = null;
  saveTimer();
  stopTick();
  renderTimer();
}

function tick() {
  if (!timer || !timer.running) { stopTick(); return; }
  if (timer.mode === "down" && remainingMs(timer, Date.now()) <= 0) {
    completeTimer(true);
    return;
  }
  renderTimer();
}

function ensureTick() {
  if (timer && timer.running && !tickHandle) tickHandle = setInterval(tick, 250);
}

function stopTick() {
  if (tickHandle) { clearInterval(tickHandle); tickHandle = null; }
}

/* ================= 表单与弹窗 ================= */

function setTimeMode(mode) {
  timeMode = mode;
  var btns = $("timeModeSeg").querySelectorAll(".seg-btn");
  for (var i = 0; i < btns.length; i++) {
    btns[i].classList.toggle("on", btns[i].dataset.mode === mode);
  }
  $("rangeInputs").hidden = mode !== "range";
  $("directInputs").hidden = mode !== "direct";
  if (mode === "range") updateRangeHint();
  else $("timeHint").hidden = true;
}

function updateRangeHint() {
  var hint = $("timeHint");
  var s = $("fStart").value, e = $("fEnd").value;
  if (timeMode !== "range" || !TIME_RE.test(s) || !TIME_RE.test(e)) {
    hint.hidden = true;
    return;
  }
  var m = minutesBetween(s, e);
  hint.hidden = false;
  if (m === 0) {
    hint.className = "hint warn";
    hint.textContent = "结束时间不能等于开始时间";
  } else if (hm2m(e) < hm2m(s)) {
    hint.className = "hint";
    hint.textContent = "跨天：次日 " + e + " 结束 · 共 " + fmtDur(m);
  } else {
    hint.className = "hint";
    hint.textContent = "共 " + fmtDur(m);
  }
}

function resetDeleteArmed() {
  deleteArmed = false;
  if (deleteTimer) { clearTimeout(deleteTimer); deleteTimer = null; }
  var del = $("fDelete");
  del.classList.remove("armed");
  del.textContent = "删除";
}

function openModal(id, pre) {
  editing = id || null;
  var r = editing ? findRecord(editing) : null;
  if (editing && !r) editing = null;
  modalFromTimer = !editing && Boolean(pre);

  $("modalTitle").textContent = r ? "编辑记录" : (pre ? "专注复盘" : "补录专注");
  $("fDate").value = r ? r.date : (pre ? pre.date : viewDate);
  $("fDate").max = todayStr();
  $("fStart").value = r ? (r.start || "") : (pre && !pre.direct ? pre.start : "");
  $("fEnd").value = r ? (r.end || "") : (pre && !pre.direct ? pre.end : "");
  $("fMinutes").value = r ? (r.start ? "" : String(r.minutes)) : (pre && pre.direct ? String(pre.minutes) : "");
  setTimeMode(r ? (r.start ? "range" : "direct") : (pre && pre.direct ? "direct" : "range"));
  $("fTask").value = r ? r.task : "";
  formTag = r ? r.tag : (state.tags.length ? state.tags[0].name : null);
  renderFormTags();
  formRating = r && r.rating ? r.rating : 0;
  renderFormRating();
  $("fNote").value = r && r.note ? r.note : "";
  $("fErr").hidden = true;
  $("fDelete").hidden = !r;
  resetDeleteArmed();

  $("modal").hidden = false;
  (r || pre ? $("fTask") : $("fStart")).focus();
}

function closeModal() {
  $("modal").hidden = true;
  editing = null;
  modalFromTimer = false;
  resetDeleteArmed();
}

function onSubmit(e) {
  e.preventDefault();
  var err = $("fErr");
  function fail(msg) {
    err.textContent = msg;
    err.hidden = false;
  }
  err.hidden = true;

  var ds = $("fDate").value;
  if (!DATE_RE.test(ds)) return fail("请选择日期");
  if (ds > todayStr()) return fail("日期不能晚于今天");

  var minutes = 0, start = null, end = null;
  if (timeMode === "range") {
    start = $("fStart").value;
    end = $("fEnd").value;
    if (!TIME_RE.test(start) || !TIME_RE.test(end)) return fail("请填写开始和结束时间");
    minutes = minutesBetween(start, end);
    if (minutes <= 0) return fail("结束时间不能等于开始时间");
  } else {
    var n = parseInt($("fMinutes").value, 10);
    if (isNaN(n)) return fail("请填写专注时长");
    if (n < 1 || n > MAX_MIN) return fail("时长需在 1–" + MAX_MIN + " 分钟之间");
    minutes = n;
  }

  var task = $("fTask").value.trim();
  if (!task) return fail("请填写任务名称");
  if (!formTag) return fail("请选择分类标签");
  var note = $("fNote").value.trim().slice(0, NOTE_MAX);
  var nowIso = new Date().toISOString();

  if (editing) {
    var r = findRecord(editing);
    if (!r) return fail("这条记录已不存在");
    r.date = ds; r.minutes = minutes; r.start = start; r.end = end;
    r.task = task; r.tag = formTag;
    r.rating = formRating || null; r.note = note;
    r.updatedAt = nowIso;
  } else {
    state.records.push({
      id: uid(), date: ds, minutes: minutes, start: start, end: end,
      task: task, tag: formTag, rating: formRating || null, note: note,
      createdAt: nowIso, updatedAt: nowIso
    });
  }
  saveState();
  if (modalFromTimer) {           // 复盘入账成功：清掉计时器
    timer = null;
    saveTimer();
    dropArmed = false;
  }
  viewDate = ds;                   // 明细区跳到刚保存的日期，给出可见反馈
  if (timelineExpanded) timelineExpanded[ds] = true;  // 复盘流水展开这一天
  closeModal();
  render();
}

function onDelete() {
  if (!editing) return;
  var del = $("fDelete");
  if (!deleteArmed) {
    deleteArmed = true;
    del.classList.add("armed");
    del.textContent = "确认删除？";
    deleteTimer = setTimeout(function () {
      del.classList.remove("armed");
      del.textContent = "删除";
      deleteArmed = false;
      deleteTimer = null;
    }, 3000);
    return;
  }
  var id = editing;
  state.records = state.records.filter(function (r) { return r.id !== id; });
  saveState();
  closeModal();
  render();
}

/* ================= 事件 ================= */

function bind() {
  // 计时器
  $("timerModeSeg").addEventListener("click", function (e) {
    if (timer) return;
    var b = e.target.closest(".seg-btn");
    if (!b) return;
    uiMode = b.dataset.mode;
    renderTimer();
  });
  $("downSet").addEventListener("click", function (e) {
    var c = e.target.closest(".chip");
    if (!c) return;
    $("downMin").value = c.dataset.min;
    syncChips();
    renderTimer();
  });
  $("downMin").addEventListener("input", function () {
    syncChips();
    renderTimer();
  });
  $("timerCtl").addEventListener("click", function (e) {
    var b = e.target.closest("button[data-act]");
    if (!b) return;
    var act = b.dataset.act;
    if (act === "start") startTimer();
    else if (act === "pause") pauseTimer();
    else if (act === "resume") resumeTimer();
    else if (act === "finish") finishTimer();
    else if (act === "review") openReview();
    else if (act === "drop") onDropTimer(b);
  });

  $("prevDay").addEventListener("click", function () {
    viewDate = addDays(viewDate, -1);
    renderDay();
  });
  $("nextDay").addEventListener("click", function () {
    if (viewDate < todayStr()) {
      viewDate = addDays(viewDate, 1);
      renderDay();
    }
  });
  $("todayBtn").addEventListener("click", function () {
    viewDate = todayStr();
    renderDay();
  });
  $("addBtn").addEventListener("click", function () { openModal(null); });

  // 每日目标轻量编辑（完整设置面板在里程碑⑦）
  $("goalEdit").addEventListener("click", function () {
    var ed = $("goalEditor");
    if (ed.hidden) {
      $("goalInput").value = String(state.settings.dailyGoalMinutes);
      $("goalInput").classList.remove("bad");
      ed.hidden = false;
      $("goalInput").focus();
      $("goalInput").select();
    } else {
      ed.hidden = true;
    }
  });
  $("goalSave").addEventListener("click", saveGoalFromInput);
  $("goalCancel").addEventListener("click", function () { $("goalEditor").hidden = true; });
  $("goalInput").addEventListener("keydown", function (e) {
    if (e.key === "Enter") { e.preventDefault(); saveGoalFromInput(); }
    else if (e.key === "Escape") { $("goalEditor").hidden = true; }
  });

  // 年度热力图
  $("prevYear").addEventListener("click", function () {
    heatYear--;
    renderHeat();
  });
  $("nextYear").addEventListener("click", function () {
    if (heatYear < new Date().getFullYear()) {
      heatYear++;
      renderHeat();
    }
  });
  $("heatGrid").addEventListener("click", function (e) {
    var c = e.target.closest("i[data-ds]");
    if (!c) return;
    viewDate = c.dataset.ds;
    renderDay();
    document.querySelector(".daysec").scrollIntoView({ behavior: "smooth", block: "start" });
  });

  // 趋势与占比
  $("trendPrev").addEventListener("click", function () {
    trendAnchor = shiftAnchor(trendMode, trendAnchor, -1);
    renderTrend();
  });
  $("trendNext").addEventListener("click", function () {
    var days = rangeDays(trendMode, trendAnchor);
    if (days[days.length - 1] < todayStr()) {
      trendAnchor = shiftAnchor(trendMode, trendAnchor, 1);
      renderTrend();
    }
  });
  $("trendModeSeg").addEventListener("click", function (e) {
    var b = e.target.closest(".seg-btn");
    if (!b || b.dataset.mode === trendMode) return;
    trendMode = b.dataset.mode;
    renderTrend();
  });
  $("trendBars").addEventListener("click", function (e) {
    var col = e.target.closest(".bar-col[data-ds]");
    if (!col) return;
    viewDate = col.dataset.ds;
    renderDay();
    document.querySelector(".daysec").scrollIntoView({ behavior: "smooth", block: "start" });
  });

  // 复盘流水时间线
  $("tlList").addEventListener("click", function (e) {
    if (e.target.closest("#tlMore")) {
      timelineLimit += 30;
      renderTimeline();
      return;
    }
    var head = e.target.closest(".tl-head");
    if (head) {
      var ds = head.dataset.ds;
      if (timelineExpanded && timelineExpanded[ds]) delete timelineExpanded[ds];
      else if (timelineExpanded) timelineExpanded[ds] = true;
      renderTimeline();
      return;
    }
    var rec = e.target.closest(".tl-rec");
    if (rec) openModal(rec.dataset.id);
  });
  $("tlList").addEventListener("keydown", function (e) {
    if (e.key !== "Enter" && e.key !== " ") return;
    var rec = e.target.closest(".tl-rec");
    if (rec) { e.preventDefault(); openModal(rec.dataset.id); }
  });

  var list = $("recordList");
  list.addEventListener("click", function (e) {
    var el = e.target.closest(".rec");
    if (el) openModal(el.dataset.id);
  });
  list.addEventListener("keydown", function (e) {
    if (e.key !== "Enter" && e.key !== " ") return;
    var el = e.target.closest(".rec");
    if (el) { e.preventDefault(); openModal(el.dataset.id); }
  });

  $("timeModeSeg").addEventListener("click", function (e) {
    var b = e.target.closest(".seg-btn");
    if (b) setTimeMode(b.dataset.mode);
  });
  $("fStart").addEventListener("input", updateRangeHint);
  $("fEnd").addEventListener("input", updateRangeHint);

  $("fTags").addEventListener("click", function (e) {
    var chip = e.target.closest(".tag-chip");
    if (!chip) return;
    formTag = chip.dataset.tag;
    renderFormTags();
  });
  $("fRating").addEventListener("click", function (e) {
    var d = e.target.closest(".rate-dot");
    if (!d) return;
    var v = Number(d.dataset.v);
    formRating = (formRating === v) ? 0 : v;  // 再点一次取消打分
    renderFormRating();
  });

  $("recForm").addEventListener("submit", onSubmit);
  $("fCancel").addEventListener("click", closeModal);
  $("fDelete").addEventListener("click", onDelete);
  $("modal").addEventListener("click", function (e) {
    if (e.target === $("modal")) closeModal();
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && !$("modal").hidden) closeModal();
  });
}

/* ================= 启动 ================= */

// 刷新/重开页面时恢复计时器：
// - 倒计时在关闭期间已走完 → 直接置为「已结束」，不弹窗打扰，点「复盘入账」补录
// - 仍在运行 → 基于时间戳继续走，精度不受影响
if (timer) {
  if (timer.running && timer.mode === "down" && remainingMs(timer, Date.now()) <= 0) {
    completeTimer(false);
  } else if (timer.running) {
    ensureTick();
  }
}

bind();
render();
