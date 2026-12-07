/* ============================================================
   专注 · 每日专注时间记录
   纯本地、零依赖；数据存 localStorage（zhuanzhu.data.v1）
   规则出处：决策记录.docx [2026-12-07]
   - 记录方式：实时计时 + 手动补录（计时器为里程碑②）
   - 记录字段：日期、时长/起止、任务名、标签（必填）；
     专注度 1–5、复盘备注（可选）
   - 预设标签：工作 / 学习 / 阅读 / 创作 / 运动，带色点
   - 默认每日目标 120 分钟（设置界面为里程碑⑦）
   代码结构约定（同 shalou）：「渲染」标记之前为纯逻辑，
   可被 test-logic.cjs 截取到 vm 沙箱里自检。
   ============================================================ */
"use strict";

var STORE_KEY = "zhuanzhu.data.v1";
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
var editing = null;          // 正在编辑的记录 id（null = 新增）
var timeMode = "range";      // 表单时间输入方式：range = 起止时间 / direct = 直接填时长
var formTag = null;          // 表单当前选中标签
var formRating = 0;          // 表单当前专注度（0 = 未打分）
var deleteArmed = false;     // 删除按钮两段确认状态
var deleteTimer = null;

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

function tagColor(name) {
  for (var i = 0; i < state.tags.length; i++) {
    if (state.tags[i].name === name) return state.tags[i].color;
  }
  return "#9ca3af"; // 标签已被删除时的兜底灰
}

/* ================= 渲染 ================= */

function render() {
  renderToday();
  renderDay();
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

function openModal(id) {
  editing = id || null;
  var r = editing ? findRecord(editing) : null;
  if (editing && !r) editing = null;

  $("modalTitle").textContent = r ? "编辑记录" : "补录专注";
  $("fDate").value = r ? r.date : viewDate;
  $("fDate").max = todayStr();
  $("fStart").value = r && r.start ? r.start : "";
  $("fEnd").value = r && r.end ? r.end : "";
  $("fMinutes").value = r && !r.start ? String(r.minutes) : "";
  setTimeMode(r && !r.start ? "direct" : "range");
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
  (r ? $("fTask") : $("fStart")).focus();
}

function closeModal() {
  $("modal").hidden = true;
  editing = null;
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

bind();
render();
