/* 专注纯逻辑自检：node zhuanzhu/test-logic.cjs
   截取 app.js 的「时间工具 + 计时器 + 数据」部分（不含 DOM），验证核心口径：
   起止→分钟（含跨天）/ 时长格式化 / 记录校验 / 按天筛选排序合计 / 存储往返与脏数据防御
   / 计时器走时与校验 / 计时器持久化 / 复盘卡片预填 buildEndInfo
   / 连续达标 Streak / 今日实时合计 / 热力图色阶与按年聚合
   / 周期日期与聚合（柱状图、环形图口径）/ 复盘流水日期倒序
   / CSV 转义 / 导入合并（id 去重、标签并集） */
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

/* ---- 7. 计时器：走时 / 剩余 / 时钟格式化（里程碑②） ---- */
const { elapsedMs, remainingMs, fmtClock, validTimer, loadTimer, saveTimer, buildEndInfo } = sandbox;
{
  eq(fmtClock(0), "00:00", "fmtClock(0)");
  eq(fmtClock(65), "01:05", "fmtClock 补零");
  eq(fmtClock(1500), "25:00", "fmtClock(25 分钟)");
  eq(fmtClock(3661), "1:01:01", "fmtClock 超 1 小时");

  const tRun = { mode: "up", running: true, ended: false, startedAt: 100000, accumulated: 50000, wallStart: 50000, targetMin: null };
  eq(elapsedMs(tRun, 130000), 80000, "运行中 = 累计 + 本轮");
  eq(elapsedMs({ mode: "up", running: false, ended: false, startedAt: null, accumulated: 50000, wallStart: 1, targetMin: null }, 999999),
    50000, "暂停中只算已累计");
  eq(remainingMs({ mode: "down", running: true, ended: false, startedAt: 100000, accumulated: 0, wallStart: 100000, targetMin: 25 }, 160000),
    25 * 60000 - 60000, "倒计时剩余 = 目标 - 已走");
  ok(Number.isNaN(remainingMs(tRun, 130000)), "正计时没有剩余值");

  ok(validTimer(tRun), "合法正计时通过");
  ok(validTimer({ mode: "down", running: false, ended: true, startedAt: null, accumulated: 1500000, wallStart: 1, targetMin: 25 }),
    "合法倒计时（已结束）通过");
  ok(!validTimer(null), "计时器 null 被拒");
  ok(!validTimer({ mode: "up", running: true, ended: true, startedAt: 1, accumulated: 0, wallStart: 1 }), "running+ended 同真被拒");
  ok(!validTimer({ mode: "up", running: true, ended: false, startedAt: null, accumulated: 0, wallStart: 1 }), "运行中缺 startedAt 被拒");
  ok(!validTimer({ mode: "down", running: false, ended: true, startedAt: null, accumulated: 0, wallStart: 1, targetMin: 241 }), "targetMin 超上限被拒");
  ok(!validTimer({ mode: "侧", running: false, ended: false, startedAt: null, accumulated: 0, wallStart: 1 }), "未知模式被拒");
  ok(!validTimer({ mode: "up", running: false, ended: false, startedAt: null, accumulated: NaN, wallStart: 1 }), "accumulated NaN 被拒");
}

/* ---- 8. 计时器持久化往返 ---- */
{
  sandbox.timer = { mode: "down", running: true, ended: false, startedAt: 5000, accumulated: 60000, wallStart: 1000, targetMin: 25 };
  saveTimer();
  const back = loadTimer();
  eq(back && back.targetMin, 25, "saveTimer/loadTimer 往返");
  store[sandbox.TIMER_KEY] = "{{{ 坏数据";
  eq(loadTimer(), null, "坏 JSON → null 不崩溃");
  store[sandbox.TIMER_KEY] = '{"mode":"nope","running":false,"ended":false,"startedAt":null,"accumulated":0,"wallStart":1}';
  eq(loadTimer(), null, "非法模式 → null");
  delete store[sandbox.TIMER_KEY];
}

/* ---- 9. 复盘卡片预填 buildEndInfo ---- */
{
  const wall = new Date(2026, 11, 7, 9, 0, 0).getTime();
  const info = buildEndInfo({ mode: "up", running: false, ended: true, startedAt: null, accumulated: 25 * 60000, wallStart: wall, targetMin: null });
  eq(info.date, "2026-12-07", "复盘日期 = 开始那天");
  eq(info.start, "09:00", "复盘开始钟点");
  eq(info.end, "09:25", "复盘结束钟点 = 开始 + 净时长");
  eq(info.direct, false, "常规走起止模式");
  eq(minutesBetween(info.start, info.end), 25, "起止反推 25 分钟一致");

  const wall2 = new Date(2026, 11, 7, 23, 50, 0).getTime();
  const info2 = buildEndInfo({ mode: "up", running: false, ended: true, startedAt: null, accumulated: 20 * 60000, wallStart: wall2, targetMin: null });
  eq(info2.date, "2026-12-07", "跨午夜仍归属开始日");
  eq(info2.start, "23:50", "跨午夜开始钟点");
  eq(info2.end, "00:10", "跨午夜结束钟点");
  eq(minutesBetween(info2.start, info2.end), 20, "跨午夜起止反推 20 分钟");

  eq(buildEndInfo({ mode: "up", running: false, ended: true, startedAt: null, accumulated: 59999, wallStart: wall, targetMin: null }),
    null, "不足 1 分钟不入账");

  const info3 = buildEndInfo({ mode: "up", running: false, ended: true, startedAt: null, accumulated: 25 * 3600 * 1000, wallStart: wall, targetMin: null });
  eq(info3.direct, true, "超 24 小时改用直接填时长");
  eq(info3.minutes, 1500, "25 小时 = 1500 分钟");
  eq(info3.date, "2026-12-07", "超长会话仍归属开始日");
}

/* ---- 10. 每日目标 Streak 与实时合计（里程碑③） ---- */
const { currentStreak, effectiveTodayTotal, todayStr } = sandbox;
{
  const totals = {
    "2026-12-08": 150, "2026-12-07": 120, "2026-12-06": 200,
    "2026-12-05": 60, "2026-12-04": 130,
  };
  const fn = (ds) => totals[ds] || 0;
  eq(currentStreak(fn, 120, "2026-12-08"), 3, "今天达标 → 8/7/6 连续 3 天（5 日断档）");
  eq(currentStreak(fn, 120, "2026-12-06"), 1, "站在 6 日看：6 日达标、5 日断 → 1 天");
  eq(currentStreak(fn, 120, "2026-12-05"), 1, "今天未达标不算断 → 从昨天(4 日)起算 1 天");
  eq(currentStreak(fn, 120, "2026-12-03"), 0, "今昨都未达标 → 0");
  eq(currentStreak(fn, 150, "2026-12-08"), 1, "目标提到 150 → 只有今天达标");
  eq(currentStreak(fn, 0, "2026-12-08"), 0, "目标为 0 → 0，不死循环");
  eq(currentStreak((ds) => (ds >= "2026-12-01" ? 200 : 0), 120, "2026-12-08"), 8, "月初起全达标 → 8 天");
  const exact = { "2026-12-08": 120 };
  eq(currentStreak((ds) => exact[ds] || 0, 120, "2026-12-08"), 1, "恰好等于目标算达标");
}
{
  // 实时合计 = 已入账 + 待复盘计时器净时长
  const today = todayStr();
  sandbox.state.records = [{ id: "t1", date: today, minutes: 30 }];
  sandbox.timer = { mode: "up", running: false, ended: true, startedAt: null, accumulated: 25 * 60000, wallStart: Date.now() - 1500000, targetMin: null };
  eq(effectiveTodayTotal(), 55, "已入账 30 + 待复盘 25 = 55 分钟");
  sandbox.timer = { mode: "up", running: true, ended: false, startedAt: Date.now() - 10 * 60000, accumulated: 0, wallStart: Date.now() - 10 * 60000, targetMin: null };
  eq(effectiveTodayTotal(), 40, "已入账 30 + 运行中 10 = 40 分钟");
  sandbox.timer = null;
  eq(effectiveTodayTotal(), 30, "无计时器 → 只算已入账");
  sandbox.state.records = [];
}

/* ---- 11. 年度热力图：色阶 / 按年聚合 / 年度小结（里程碑④） ---- */
const { heatLevel, yearDayTotals, yearStats, mondayIndex } = sandbox;
{
  eq(mondayIndex("2024-01-01"), 0, "2024-01-01 是周一 → 0");
  eq(mondayIndex("2024-01-07"), 6, "2024-01-07 是周日 → 6");

  eq(heatLevel(0, 120), 0, "无记录 → 0 级");
  eq(heatLevel(-5, 120), 0, "负数防御 → 0 级");
  eq(heatLevel(1, 120), 1, "1 分钟 → 1 级");
  eq(heatLevel(29, 120), 1, "<25% → 1 级");
  eq(heatLevel(30, 120), 2, "恰 25% → 2 级");
  eq(heatLevel(59, 120), 2, "<50% → 2 级");
  eq(heatLevel(60, 120), 3, "恰 50% → 3 级");
  eq(heatLevel(119, 120), 3, "<100% → 3 级");
  eq(heatLevel(120, 120), 4, "恰好达标 → 4 级");
  eq(heatLevel(500, 120), 4, "超额 → 仍 4 级");
  eq(heatLevel(10, 0), 4, "目标为 0：有记录即满级");

  const recs = [
    { date: "2026-01-05", minutes: 30 },
    { date: "2026-01-05", minutes: 40 },
    { date: "2026-12-07", minutes: 130 },
    { date: "2025-06-01", minutes: 999 },
  ];
  const tot = yearDayTotals(2026, recs);
  eq(tot["2026-01-05"], 70, "同日多条合并求和");
  eq(tot["2026-12-07"], 130, "12 月记录计入");
  eq(tot["2025-06-01"], undefined, "其他年份不计入");

  const ys = yearStats(tot, 120);
  eq(ys.total, 200, "全年合计 200 分钟");
  eq(ys.daysMet, 1, "达标 1 天（130 ≥ 120）");
  eq(yearStats({}, 120).total, 0, "空年合计 0");
}

/* ---- 12. 趋势与占比：周期 / 聚合 / 标题（里程碑⑤） ---- */
const { weekStart, rangeDays, shiftAnchor, bucketTotals, tagTotals, periodLabel, fmtHoursCn } = sandbox;
{
  eq(weekStart("2024-01-07"), "2024-01-01", "周日归属本周一（1月1日）");
  eq(weekStart("2024-01-01"), "2024-01-01", "周一就是自己");

  const wd = rangeDays("week", "2024-01-03");
  eq(wd.length, 7, "周视图 7 天");
  eq(wd[0], "2024-01-01", "周视图从周一开始");
  eq(wd[6], "2024-01-07", "周视图到周日结束");

  eq(rangeDays("month", "2024-02-15").length, 29, "闰年 2 月 29 天");
  eq(rangeDays("month", "2024-02-15")[28], "2024-02-29", "月末是 29 日");
  eq(rangeDays("month", "2026-12-08").length, 31, "12 月 31 天");

  eq(shiftAnchor("week", "2026-12-08", 1), "2026-12-15", "周 +1");
  eq(shiftAnchor("week", "2026-12-08", -1), "2026-12-01", "周 -1");
  eq(shiftAnchor("month", "2026-12-31", 1), "2027-01-01", "月 +1：31 号锚点跨年不溢出");
  eq(shiftAnchor("month", "2026-03-31", -1), "2026-02-01", "月 -1：3月31日 → 2月");

  sandbox.state.records = [
    { date: "2024-01-01", minutes: 60, tag: "工作" },
    { date: "2024-01-01", minutes: 30, tag: "学习" },
    { date: "2024-01-03", minutes: 90, tag: "工作" },
    { date: "2024-01-08", minutes: 500, tag: "娱乐" },
  ];
  const bt = bucketTotals(rangeDays("week", "2024-01-03"));
  eq(bt.length, 7, "bucketTotals 每天一格");
  eq(bt[0].minutes, 90, "1月1日合计 90（60+30）");
  eq(bt[2].minutes, 90, "1月3日合计 90");
  eq(bt.reduce((s, x) => s + x.minutes, 0), 180, "周期内合计 180（下周的 500 不计）");

  const tt = tagTotals(rangeDays("week", "2024-01-03"));
  eq(tt.length, 2, "周期内 2 个标签");
  eq(tt[0].tag, "工作", "工作 150 分钟排第一");
  eq(tt[0].pct, 83, "150/180 ≈ 83%");
  eq(tt[1].tag, "学习", "学习排第二");
  eq(tt[1].pct, 17, "30/180 ≈ 17%");
  eq(tagTotals(rangeDays("week", "2024-02-05")).length, 0, "空周期无标签");

  eq(periodLabel("month", rangeDays("month", "2026-12-08")), "2026 年 12 月", "月标题");
  eq(periodLabel("week", rangeDays("week", "2024-01-03")), "1月1日 – 1月7日", "周标题（同月）");
  eq(periodLabel("week", rangeDays("week", "2024-12-31")), "2024年12月30日 – 1月5日", "周标题（跨年补年份）");

  eq(fmtHoursCn(0), "0 分钟", "0 → 分钟");
  eq(fmtHoursCn(59), "59 分钟", "<60 → 分钟");
  eq(fmtHoursCn(60), "1 小时", "整小时不带小数");
  eq(fmtHoursCn(61), "1 小时", "61 分钟 ≈ 1 小时");
  eq(fmtHoursCn(90), "1.5 小时", "90 → 1.5 小时");
  eq(fmtHoursCn(150), "2.5 小时", "150 → 2.5 小时");
  eq(fmtHoursCn(7650), "127.5 小时", "大数保留 1 位小数");
  sandbox.state.records = [];
}

/* ---- 13. 复盘流水：有记录的日期倒序（里程碑⑥） ---- */
const { recordDays } = sandbox;
{
  sandbox.state.records = [
    { date: "2026-12-01", minutes: 10 },
    { date: "2026-12-08", minutes: 10 },
    { date: "2026-12-08", minutes: 20 },
    { date: "2025-06-05", minutes: 10 },
  ];
  const rd = recordDays();
  eq(rd.length, 3, "同日多条去重 → 3 天");
  eq(rd[0], "2026-12-08", "倒序：最新在前");
  eq(rd[1], "2026-12-01", "中间日期");
  eq(rd[2], "2025-06-05", "最早在后");
  eq(recordDays([]).length, 0, "空记录 → 空列表");
  sandbox.state.records = [];
}

/* ---- 14. 导出 CSV 转义与导入合并（里程碑⑦） ---- */
const { csvCell, mergeImportData, DEFAULT_TAGS } = sandbox;
{
  eq(csvCell(null), "", "null → 空串");
  eq(csvCell(90), "90", "数字转字符串");
  eq(csvCell("写周报"), "写周报", "普通文本原样");
  eq(csvCell("开会,讨论"), '"开会,讨论"', "含逗号加引号");
  eq(csvCell('他说 "好"'), '"他说 ""好"""', "内部引号翻倍");
  eq(csvCell("第一行\n第二行"), '"第一行\n第二行"', "含换行加引号");

  const st = {
    records: [{
      id: "a", date: "2026-12-01", minutes: 30, start: null, end: null,
      task: "旧任务", tag: "工作", rating: null, note: "旧备注",
      createdAt: "2026-12-01T01:00:00.000Z", updatedAt: "2026-12-01T01:00:00.000Z",
    }],
    tags: DEFAULT_TAGS.map((t) => ({ name: t.name, color: t.color })),
  };
  const backup = {
    app: "zhuanzhu", version: 1,
    records: [
      { id: "a", date: "2026-12-01", minutes: 45, start: "09:00", end: "09:45", task: "新任务", tag: "工作", rating: 5, note: "改过了" },
      { id: "b", date: "2026-12-02", minutes: 20, start: null, end: null, task: "打坐", tag: "冥想", rating: null, note: "" },
      { id: "c", date: "2026-12-03", minutes: 10, start: null, end: null, task: "无效标签", tag: "不存在的标签" },
      { id: "d", date: "2026-12-03", minutes: 0, start: null, end: null, task: "零分钟", tag: "工作" },
    ],
    tags: [{ name: "冥想", color: "#666688" }, { name: "工作", color: "#000000" }, { name: "", color: "x" }],
  };
  const res = mergeImportData(backup, st);
  eq(res.added, 1, "新增 1 条（b，冥想标签随并集生效）");
  eq(res.updated, 1, "更新 1 条（a 同 id 覆盖）");
  eq(res.skipped, 2, "跳过 2 条（未知标签 + 零分钟）");
  eq(st.records.length, 2, "合并后共 2 条");
  eq(st.records[0].task, "新任务", "同 id 记录被导入覆盖");
  eq(st.records[0].minutes, 45, "覆盖后时长更新");
  eq(st.records[0].rating, 5, "覆盖后评分更新");
  const workTag = st.tags.filter((t) => t.name === "工作")[0];
  eq(workTag.color, DEFAULT_TAGS[0].color, "标签并集：现有颜色优先，不被导入覆盖");
  const medTag = st.tags.filter((t) => t.name === "冥想")[0];
  eq(medTag && medTag.color, "#666688", "新标签并入");
  eq(st.tags.length, 6, "无效标签（空名）被过滤，共 6 个");

  eq(mergeImportData(null, st), null, "null 导入 → null");
  eq(mergeImportData({ records: "不是数组" }, st), null, "结构非法 → null");
  eq(mergeImportData({ records: [] }, st).added, 0, "空记录列表可导入");
}

console.log((fail === 0 ? "PASS" : "FAIL") + "：" + pass + " 项通过，" + fail + " 项失败");
process.exit(fail === 0 ? 0 : 1);
