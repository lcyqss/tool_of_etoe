import type { Priority, Repeat } from "../types";
import { addDays, isoWeekday, pad2, parseKey } from "./date";

export interface Parsed {
  title: string;
  date: string | null;
  time: string | null;
  tags: string[];
  priority: Priority;
  repeat: Repeat | null;
  /** 匹配到的已有项目名（大小写不敏感）；没匹配上时 @项目 会留在标题里 */
  project: string | null;
  /** 显式写了「提前 X」时为对应偏移数组；没写为 null（调用方用默认 [0]） */
  remindOffsets: number[] | null;
  /** 预计时长（分钟）：如「写方案 90分钟」「复习 1.5小时」 */
  estimateMinutes: number | null;
}

const CN_NUM: Record<string, number> = {
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
  日: 7, 天: 7,
};

function cnToNumber(raw: string): number | null {
  if (/^\d+$/.test(raw)) return Number(raw);
  if (raw in CN_NUM) return CN_NUM[raw];
  if (raw.length === 2 && raw[0] === "十" && raw[1] in CN_NUM) return 10 + CN_NUM[raw[1]];
  if (raw.length === 2 && raw[1] === "十" && raw[0] in CN_NUM) return CN_NUM[raw[0]] * 10;
  return null;
}

function validYmd(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

/**
 * 快速添加的自然语言解析：日期、时间、标签、优先级、项目、提醒提前量、循环。
 * 猜错可以进详情改。
 */
export function parseQuickAdd(raw: string, today: string, projectNames: string[] = []): Parsed {
  let s = ` ${raw} `;
  const out: Parsed = {
    title: "",
    date: null,
    time: null,
    tags: [],
    priority: 1,
    repeat: null,
    project: null,
    remindOffsets: null,
    estimateMinutes: null,
  };

  const cut = (re: RegExp): RegExpExecArray | null => {
    const m = re.exec(s);
    if (m) s = s.replace(m[0], " ");
    return m;
  };

  // 标签：#工作（最多 5 个、每个 12 字、去重）
  s = s.replace(/#([^\s#!！]+)/g, (_, tag: string) => {
    const clean = tag.trim().slice(0, 12);
    if (clean && !out.tags.includes(clean) && out.tags.length < 5) out.tags.push(clean);
    return " ";
  });

  // 项目：@工作（只匹配已有项目，未知的留在标题里避免误删文字）
  if (projectNames.length > 0) {
    const lowerMap = new Map(projectNames.map((n) => [n.toLowerCase(), n]));
    s = s.replace(/@([^\s@#]+)/g, (whole, name: string) => {
      const found = lowerMap.get(name.trim().toLowerCase());
      if (found && !out.project) {
        out.project = found;
        return " ";
      }
      return whole;
    });
  }

  let m: RegExpExecArray | null;

  // 循环规则
  if ((m = cut(/(?:每|每隔)\s*(\d+|[一二两三四五六七八九十]+)\s*天/))) {
    const n = cnToNumber(m[1]) ?? 1;
    out.repeat = { kind: "daily", interval: Math.min(30, Math.max(1, n)) };
  } else if (cut(/工作日/)) {
    out.repeat = { kind: "weekly", days: [1, 2, 3, 4, 5] };
  } else if ((m = cut(/每(?:周|星期|礼拜)([一二三四五六日天]+)/))) {
    const days = [...new Set([...m[1]].map((ch) => CN_NUM[ch]).filter(Boolean))].sort((a, b) => a - b);
    out.repeat = { kind: "weekly", days: days.length ? days : [1] };
  } else if ((m = cut(/每月\s*(\d{1,2})\s*(?:号|日)?/))) {
    out.repeat = { kind: "monthly", day: Math.min(31, Math.max(1, Number(m[1]))) };
  } else if (cut(/每天|每日|天天/)) {
    out.repeat = { kind: "daily", interval: 1 };
  }

  // 提醒提前量：提前 1 小时 / 提前 30 分钟 / 提前半小时
  if (cut(/不提醒/)) {
    out.remindOffsets = [];
  } else if (cut(/提前\s*半小时/)) {
    out.remindOffsets = [-30];
  } else if ((m = cut(/提前\s*(\d+|[一二两三四五六七八九十]+)\s*(分钟|分|小时|钟头)/))) {
    const n = cnToNumber(m[1]);
    if (n && n > 0) {
      const minutes = /小时|钟头/.test(m[2]) ? n * 60 : n;
      out.remindOffsets = [-Math.min(1440, Math.max(1, minutes))];
    }
  }

  // 预计时长：90分钟 / 1.5小时 / 2钟头（排除「10点30分」这种时间片段与「提前1小时」）
  if (
    (m = cut(/(?:预计|耗时|时长)?\s*(?<![点:：\d])(\d+(?:\.\d+)?)\s*(分钟|分|小时|钟头)(?![后前])/))
  ) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > 0) {
      const minutes = Math.round(n * (/小时|钟头/.test(m[2]) ? 60 : 1));
      out.estimateMinutes = Math.min(1440, Math.max(1, minutes));
    }
  }

  const hourMod = (mod: string | undefined, h: number) => {
    if (!mod) return h;
    if (/下午|傍晚|晚上|夜里/.test(mod) && h < 12) return h + 12;
    if (/中午/.test(mod) && h < 11) return h + 12;
    return h;
  };

  // 时间：15:30 / 下午3点 / 晚上8点半
  if ((m = cut(/(上午|早上|早晨|中午|下午|傍晚|晚上|夜里)?\s*(\d{1,2})\s*[:：]\s*(\d{1,2})/))) {
    const h = hourMod(m[1], Number(m[2]));
    out.time = `${pad2(Math.min(23, h))}:${pad2(Math.min(59, Number(m[3])))}`;
  } else if (
    (m = cut(/(上午|早上|早晨|中午|下午|傍晚|晚上|夜里)?\s*(\d{1,2})\s*[点时](半|\d{1,2})?\s*分?/))
  ) {
    const h = hourMod(m[1], Number(m[2]));
    const min = !m[3] ? 0 : m[3] === "半" ? 30 : Number(m[3]);
    out.time = `${pad2(Math.min(23, h))}:${pad2(Math.min(59, min))}`;
  }

  // 日期：相对日、N 天后、周几、月日、月底
  if (cut(/大后天/)) out.date = addDays(today, 3);
  else if (cut(/后天/)) out.date = addDays(today, 2);
  else if (cut(/明天|明日/)) out.date = addDays(today, 1);
  else if (cut(/今天|今日/)) out.date = today;
  else if ((m = cut(/过?\s*(\d+|[一二两三四五六七八九十]+)\s*天后/))) {
    const n = cnToNumber(m[1]);
    if (n && n > 0) out.date = addDays(today, n);
  } else if ((m = cut(/过?\s*(\d+|[一二两三四五六七八九十]+)\s*周后/))) {
    const n = cnToNumber(m[1]);
    if (n && n > 0) out.date = addDays(today, n * 7);
  } else if ((m = cut(/(下下|下|本|这)?\s*(?:周|星期|礼拜)([一二三四五六日天])/))) {
    const target = CN_NUM[m[2]];
    const cur = isoWeekday(parseKey(today));
    let delta = target - cur;
    if (m[1] === "下") delta += 7;
    else if (m[1] === "下下") delta += 14;
    if (m[1] === "本" || m[1] === "这") {
      if (delta < 0) delta += 7;
    } else if (delta <= 0) {
      delta += 7;
    }
    out.date = addDays(today, delta);
  } else if ((m = cut(/(?:(下个?月|本月|这个月|这月|本|这))?\s*月?底/))) {
    const y = Number(today.slice(0, 4));
    const mo = Number(today.slice(5, 7));
    const shift = m[1]?.startsWith("下") ? 1 : 0;
    const base = new Date(y, mo - 1 + shift + 1, 0);
    const last = base.getDate();
    const yy = base.getFullYear();
    const mm = base.getMonth() + 1;
    out.date = `${yy}-${pad2(mm)}-${pad2(last)}`;
  } else if ((m = cut(/(\d{1,2})\s*月\s*(\d{1,2})\s*(?:日|号)?/))) {
    let y = Number(today.slice(0, 4));
    const mo = Number(m[1]);
    const da = Number(m[2]);
    if (validYmd(y, mo, da)) {
      let key = `${y}-${pad2(mo)}-${pad2(da)}`;
      if (key < today) {
        y += 1;
        if (validYmd(y, mo, da)) key = `${y}-${pad2(mo)}-${pad2(da)}`;
      }
      out.date = key;
    }
  }

  if (cut(/!(?:高|重要|紧急)|！！/)) out.priority = 2;
  else if (cut(/!(?:低|随便)/)) out.priority = 0;

  out.title = s.replace(/\s+/g, " ").trim();
  return out;
}
