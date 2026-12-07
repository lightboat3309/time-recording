/* 专注纯逻辑自检：node zhuanzhu/test-logic.cjs
   截取 app.js 的「时间工具 + 数据」部分（不含 DOM），验证核心口径：
   起止→分钟（含跨天）/ 时长格式化 / 记录校验 / 按天筛选排序合计 / 存储往返与脏数据防御 */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const src = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
const cut = src.indexOf("/* ================= 渲染");
if (cut < 0) {
  console.error("FAIL: 在 app.js 里找不到「渲染」分节标记");
  process.exit(1);
}
const pure = src.slice(0, cut);

const store = {};
const sandbox = {
  console,
  localStorage: {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  },
  document: { getElementById: () => null },
};
vm.createContext(sandbox);
vm.runInContext(pure, sandbox, { filename: "app.js(pure)" });

let pass = 0;
let fail = 0;
function ok(cond, msg) {
  if (cond) pass++;
  else { fail++; console.error("FAIL: " + msg); }
}
function eq(a, b, msg) {
  ok(a === b, msg + "（实际 " + JSON.stringify(a) + "，期望 " + JSON.stringify(b) + "）");
}

const {
  minutesBetween, fmtDur, fmtDurParts, addDays, hm2m,
  validRecord, dayRecords, dayTotal, findRecord,
  loadState, saveState,
} = sandbox;

/* ---- 1. 起止时间 → 分钟数 ---- */
eq(minutesBetween("09:00", "11:30"), 150, "09:00–11:30 = 150 分钟");
eq(minutesBetween("23:00", "01:00"), 120, "跨天 23:00–次日01:00 = 120 分钟");
eq(minutesBetween("10:00", "10:00"), 0, "起止相同 = 0（表单层拒绝）");
ok(Number.isNaN(minutesBetween("bad", "10:00")), "非法输入 → NaN");
eq(hm2m("06:05"), 365, "hm2m 补零解析");

/* ---- 2. 时长格式化 ---- */
eq(fmtDur(0), "0 分钟", "fmtDur(0)");
eq(fmtDur(45), "45 分钟", "fmtDur(45)");
eq(fmtDur(120), "2 小时", "fmtDur(120)");
eq(fmtDur(150), "2 小时 30 分", "fmtDur(150)");
{
  const p = fmtDurParts(150);
  eq(p.length, 2, "150 → 大数字 2 段");
  eq(p[0].n + p[0].u, "2小时", "150 第一段");
  eq(p[1].n + p[1].u, "30分", "150 第二段");
  eq(fmtDurParts(0)[0].n + fmtDurParts(0)[0].u, "0分钟", "0 大数字");
  eq(fmtDurParts(45).length, 1, "45 分钟单段");
}

/* ---- 3. 日期工具 ---- */
eq(addDays("2026-12-31", 1), "2027-01-01", "跨年 addDays");
eq(addDays("2026-03-01", -1), "2026-02-28", "平年 3月1日前一天");

/* ---- 4. validRecord 记录校验 ---- */
const tags = sandbox.state.tags;
eq(tags.length, 5, "预设 5 个标签");
const base = {
  id: "a1", date: "2026-12-07", minutes: 90, start: "09:00", end: "10:30",
  task: "写周报", tag: "工作", rating: 4, note: "顺利",
  createdAt: "2026-12-07T01:00:00.000Z",
};
ok(validRecord(base, tags), "完整记录通过");
ok(validRecord(Object.assign({}, base, { rating: null, start: null, end: null, note: "" }), tags),
  "可选字段为空通过");
ok(!validRecord(Object.assign({}, base, { minutes: 0 }), tags), "0 分钟被拒");
ok(!validRecord(Object.assign({}, base, { minutes: 1441 }), tags), "1441 分钟被拒");
ok(!validRecord(Object.assign({}, base, { minutes: 90.5 }), tags), "小数分钟被拒");
ok(!validRecord(Object.assign({}, base, { task: "   " }), tags), "空任务名被拒");
ok(!validRecord(Object.assign({}, base, { tag: "睡觉" }), tags), "未知标签被拒");
ok(!validRecord(Object.assign({}, base, { rating: 6 }), tags), "评分 6 被拒");
ok(!validRecord(Object.assign({}, base, { rating: 0 }), tags), "评分 0 被拒");
ok(!validRecord(Object.assign({}, base, { date: "2026-1-7" }), tags), "错误日期格式被拒");
ok(!validRecord(Object.assign({}, base, { start: "09:00", end: null }), tags), "只有开始时间被拒");
ok(!validRecord(null, tags), "null 被拒");

/* ---- 5. 按天筛选、排序与合计 ---- */
sandbox.state.records = [
  { id: "r1", date: "2026-12-07", minutes: 60, start: "14:00", end: "15:00", task: "午后阅读", tag: "阅读", rating: null, note: "", createdAt: "2026-12-07T06:00:00.000Z" },
  { id: "r2", date: "2026-12-07", minutes: 90, start: "09:00", end: "10:30", task: "写周报", tag: "工作", rating: 4, note: "", createdAt: "2026-12-07T01:00:00.000Z" },
  { id: "r3", date: "2026-12-07", minutes: 30, start: null, end: null, task: "冥想", tag: "运动", rating: null, note: "", createdAt: "2026-12-07T13:00:00.000Z" },
  { id: "r4", date: "2026-12-06", minutes: 120, start: "20:00", end: "22:00", task: "刷题", tag: "学习", rating: 5, note: "", createdAt: "2026-12-06T12:00:00.000Z" },
];
{
  const d7 = dayRecords("2026-12-07");
  eq(d7.length, 3, "12-07 有 3 条");
  eq(d7[0].id, "r2", "09:00 的排最前");
  eq(d7[1].id, "r1", "14:00 的排第二");
  eq(d7[2].id, "r3", "无起止时间的排最后");
  eq(dayTotal("2026-12-07"), 180, "12-07 合计 180 分钟");
  eq(dayTotal("2026-12-05"), 0, "无记录日合计 0");
  eq(findRecord("r4").task, "刷题", "findRecord 命中");
  eq(findRecord("nope"), null, "findRecord 未找到 → null");
}

/* ---- 6. 存储往返 + 脏数据防御 ---- */
saveState();
{
  const back = loadState();
  eq(back.records.length, 4, "saveState/loadState 往返 4 条");
  eq(back.settings.dailyGoalMinutes, 120, "默认每日目标 120 分钟");
  eq(back.tags.length, 5, "标签随数据往返");
  eq(back.records[0].id, "r1", "往返后顺序保持");
}
store[sandbox.STORE_KEY] = '{"version":1,"records":[{"id":"bad"}],"settings":{"dailyGoalMinutes":"很多"}}';
{
  const dirty = loadState();
  eq(dirty.records.length, 0, "非法记录被过滤");
  eq(dirty.settings.dailyGoalMinutes, 120, "非法设置回落默认值");
  eq(dirty.tags.length, 5, "缺失标签回落预设");
}
store[sandbox.STORE_KEY] = "{{{ 不是 JSON";
eq(loadState().records.length, 0, "坏 JSON → 空状态不崩溃");
delete store[sandbox.STORE_KEY];

console.log((fail === 0 ? "PASS" : "FAIL") + "：" + pass + " 项通过，" + fail + " 项失败");
process.exit(fail === 0 ? 0 : 1);
