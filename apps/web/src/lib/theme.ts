export type ThemePref = "system" | "light" | "dark";

const KEY = "etoe.theme";

export function getThemePref(): ThemePref {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === "light" || raw === "dark" || raw === "system") return raw;
  } catch {
    /* 忽略 */
  }
  return "system";
}

function resolvedDark(pref: ThemePref): boolean {
  if (pref === "dark") return true;
  if (pref === "light") return false;
  try {
    return !!window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

export function applyTheme(pref: ThemePref = getThemePref()): void {
  const dark = resolvedDark(pref);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
}

export function setThemePref(pref: ThemePref): void {
  try {
    localStorage.setItem(KEY, pref);
  } catch {
    /* 忽略 */
  }
  applyTheme(pref);
  try {
    window.dispatchEvent(new CustomEvent("etoe-theme", { detail: pref }));
  } catch {
    /* 忽略 */
  }
}

/** 初始化外观：读取本地偏好；跟随系统时监听系统深浅色变化 */
export function initTheme(): void {
  applyTheme();
  try {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (getThemePref() === "system") applyTheme("system");
    };
    if (typeof mq.addEventListener === "function") mq.addEventListener("change", onChange);
    else if (typeof (mq as unknown as { addListener?: (fn: () => void) => void }).addListener === "function") {
      (mq as unknown as { addListener: (fn: () => void) => void }).addListener(onChange);
    }
  } catch {
    /* 忽略 */
  }
}
