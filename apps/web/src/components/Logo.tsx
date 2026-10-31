/**
 * eToe 标志：绿色圆角方块 + 白色对勾。
 * 几何和 Android 启动图标、Windows 托盘图标一致（tools/make-logo.py 生成）。
 */
export function Logo({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" className="logo-mark" aria-hidden>
      <rect width="100" height="100" rx="23" fill="#1F6F5C" />
      <path
        d="M27 50 L44 67 L75 31"
        fill="none"
        stroke="#fff"
        strokeWidth="10.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
