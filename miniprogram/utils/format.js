const config = require("../config");

const COLORS = [
  ["#F6C8B7", "#5C2C20"],
  ["#F5D784", "#58400F"],
  ["#A9D8CC", "#1F4B42"],
  ["#CFC3EA", "#3E2D67"],
  ["#F3BE8F", "#5D341C"],
  ["#B7D9A8", "#2C4A23"],
  ["#F1B9C6", "#5D2636"],
  ["#B1D0EF", "#20405F"]
];

function assetUrl(url) {
  if (!url) return "";
  if (/^(https?:|data:|wxfile:|cloud:)/.test(url)) return url;
  return config.apiBase + url;
}

function colorFor(seed) {
  const key = String(seed || "x");
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return COLORS[hash % COLORS.length];
}

function initialOf(name) {
  const chars = Array.from(String(name || "").trim());
  return chars[0] || "?";
}

function charLength(value) {
  return Array.from(String(value || "")).length;
}

function truncate(value, max) {
  const chars = Array.from(String(value || ""));
  return chars.length > max ? chars.slice(0, max).join("") + "…" : chars.join("");
}

/** 给成员 / 候选人 / 游戏参与者补充展示字段。 */
function decoratePerson(person) {
  const name = person.displayName || person.nickname || "来宾";
  const seed = person.memberId || person.id || person.userId || name;
  const color = colorFor(seed);
  return Object.assign({}, person, {
    displayName: name,
    initial: initialOf(name),
    colorBg: color[0],
    colorFg: color[1],
    avatarSrc: person.avatarUrl ? assetUrl(person.avatarUrl) : ""
  });
}

function decorateMember(member) {
  const item = decoratePerson(member);
  item.isHost = member.role === "host";
  return item;
}

function decorateDraw(draw) {
  if (!draw) return null;
  const out = Object.assign({}, draw);
  out.groups = (draw.groups || []).map((group) => Object.assign({}, group, {
    members: (group.members || []).map(decoratePerson)
  }));
  if (draw.winner) out.winner = decoratePerson(draw.winner);
  out.isGrouped = out.groups.length > 1;
  return out;
}

function decorateGame(game) {
  if (!game) return null;
  const out = Object.assign({}, game);
  out.participants = (game.participants || []).map(decoratePerson);
  out.emoji = game.type === "tree" ? "🌲" : "🐎";
  out.typeLabel = game.type === "tree" ? "松树登顶" : "骏马赛跑";
  return out;
}

function ruleLabel(rule) {
  return ({
    once_per_event: "全场每人限中一次",
    once_per_prize: "同一奖品每人限一次",
    none: "不限中奖次数"
  })[rule] || "全场每人限中一次";
}

function statusLabel(status) {
  return ({ draft: "筹备中", open: "入场中", ended: "已结束" })[status] || status;
}

function gameStatusLabel(status) {
  return ({ lobby: "报名中", countdown: "即将开始", running: "比赛中", finished: "已结束", cancelled: "已取消" })[status] || status;
}

function pad(n) {
  return n < 10 ? "0" + n : "" + n;
}

function fmtClock(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtDateTime(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

module.exports = {
  assetUrl,
  colorFor,
  initialOf,
  charLength,
  truncate,
  decoratePerson,
  decorateMember,
  decorateDraw,
  decorateGame,
  ruleLabel,
  statusLabel,
  gameStatusLabel,
  fmtClock,
  fmtDateTime
};
