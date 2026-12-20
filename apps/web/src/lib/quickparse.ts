import type { Priority, Repeat } from "../types";
import { addDays, isoWeekday, pad2, parseKey } from "./date";

export interface Parsed {
  title: string;
  date: string | null;
  time: string | null;
  tags: string[];
  priority: Priority;
  repeat: Repeat | null;
}

const CN_NUM: Record<string, number> = {
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7,
};

/**
 * 快速添加的自然语言解析：日期、时间、标签、优先级。
 * 与 docs/spec/04 §3.9 一致——猜错可以进详情改。
 */
export function parseQuickAdd(raw: string, today: string): Parsed {
  let s = ` ${raw} `;
  const out: Parsed = {
    title: "",
    date: null,
    time: null,
    tags: [],
    priority: 1,
    repeat: null,
  };

  const cut = (re: RegExp): RegExpExecArray | null => {
    const m = re.exec(s);
    if (m) s = s.replace(m[0], " ");
    return m;
  };

  s = s.replace(/#([^\s#!！]+)/g, (_, tag: string) => {
    // 与服务端校验保持一致：标签最多 12 字、最多 5 个、去重
    const clean = tag.trim().slice(0, 12);
    if (clean && !out.tags.includes(clean) && out.tags.length < 5) out.tags.push(clean);
    return " ";
  });

  let m: RegExpExecArray | null;
  if ((m = cut(/(?:每|每隔)\s*(\d+)\s*天/))) {
    out.repeat = { kind: "daily", interval: Math.max(1, Number(m[1])) };
  } else if (cut(/工作日/)) {
    out.repeat = { kind: "weekly", days: [1, 2, 3, 4, 5] };
  } else if ((m = cut(/每(?:周|星期|礼拜)([一二三四五六日天]+)/))) {
    const days = [...m[1]].map((ch) => CN_NUM[ch]).filter(Boolean);
    out.repeat = { kind: "weekly", days: days.length ? days : [1] };
  } else if ((m = cut(/每月\s*(\d{1,2})\s*(?:号|日)?/))) {
    out.repeat = { kind: "monthly", day: Math.min(31, Math.max(1, Number(m[1]))) };
  } else if (cut(/每天|每日|天天/)) {
    out.repeat = { kind: "daily", interval: 1 };
  }

  const hourMod = (mod: string | undefined, h: number) => {
    if (!mod) return h;
    if (/下午|傍晚|晚上|夜里/.test(mod) && h < 12) return h + 12;
    if (/中午/.test(mod) && h < 11) return h + 12;
    return h;
  };

  if ((m = cut(/(上午|早上|早晨|中午|下午|傍晚|晚上|夜里)?\s*(\d{1,2})\s*[:：]\s*(\d{1,2})/))) {
    const h = hourMod(m[1], Number(m[2]));
    out.time = `${pad2(Math.min(23, h))}:${pad2(Math.min(59, Number(m[3])))}`;
  } else if (
    (m = cut(/(上午|早上|早晨|中午|下午|傍晚|晚上|夜里)?\s*(\d{1,2})\s*[点时](半|\d{1,2})?/))
  ) {
    const h = hourMod(m[1], Number(m[2]));
    const min = !m[3] ? 0 : m[3] === "半" ? 30 : Number(m[3]);
    out.time = `${pad2(Math.min(23, h))}:${pad2(Math.min(59, min))}`;
  }

  if (cut(/大后天/)) out.date = addDays(today, 3);
  else if (cut(/后天/)) out.date = addDays(today, 2);
  else if (cut(/明天|明日/)) out.date = addDays(today, 1);
  else if (cut(/今天|今日/)) out.date = today;
  else if ((m = cut(/(下)?(?:周|星期|礼拜)([一二三四五六日天])/))) {
    const target = CN_NUM[m[2]];
    const cur = isoWeekday(parseKey(today));
    let delta = target - cur;
    if (m[1]) delta += 7;
    if (delta <= 0) delta += 7;
    out.date = addDays(today, delta);
  } else if ((m = cut(/(\d{1,2})\s*月\s*(\d{1,2})\s*(?:日|号)?/))) {
    const d = parseKey(today);
    out.date = `${d.getFullYear()}-${pad2(Number(m[1]))}-${pad2(Number(m[2]))}`;
  }

  if (cut(/!(?:高|重要|紧急)|！！/)) out.priority = 2;
  else if (cut(/!(?:低|随便)/)) out.priority = 0;

  out.title = s.replace(/\s+/g, " ").trim();
  return out;
}
