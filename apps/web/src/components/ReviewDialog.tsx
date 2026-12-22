import { useEffect, useState } from "react";
import { api, type ApiReview } from "../lib/api";
import { addDays } from "../lib/date";
import { durationSecondsLabel } from "../lib/duration";
import { useStore } from "../store";

/** 周 / 月复盘报告：预览 Markdown、复制与下载 JSON / Markdown */
export function ReviewDialog({
  days,
  today,
  onClose,
}: {
  days: number;
  today: string;
  onClose: () => void;
}) {
  const { notify } = useStore();
  const [rangeDays, setRangeDays] = useState(days);
  const presets = [...new Set([days, 7, 14, 30, 90])].sort((a, b) => a - b);
  const from = addDays(today, -(rangeDays - 1));
  const to = today;
  const [review, setReview] = useState<ApiReview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [aiEnabled, setAiEnabled] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiDraft, setAiDraft] = useState("");
  const [aiError, setAiError] = useState("");

  useEffect(() => {
    api
      .aiConfig()
      .then((cfg) => setAiEnabled(!!cfg.configured))
      .catch(() => setAiEnabled(false));
  }, []);

  async function aiDraftMarkdown() {
    if (!review || aiBusy) return;
    setAiBusy(true);
    setAiError("");
    try {
      const r = await api.aiReviewDraft(review.markdown);
      setAiDraft(r.draft);
      notify("AI 已生成复盘草稿，请预览后决定是否使用");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "AI 润色失败";
      setAiError(msg);
      notify(msg);
    } finally {
      setAiBusy(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    api
      .review(from, to)
      .then((r) => {
        if (!cancelled) setReview(r);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "生成失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [from, to]);

  function download(filename: string, text: string, type: string) {
    const blob = new Blob([text], { type });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function copyMarkdown() {
    if (!review) return;
    try {
      await navigator.clipboard.writeText(review.markdown);
      notify("已复制 Markdown");
    } catch {
      notify("复制失败，请手动选择文本复制");
    }
  }

  const label =
    rangeDays <= 7 ? "周报" : rangeDays <= 14 ? "双周报" : rangeDays <= 31 ? "月报" : rangeDays <= 92 ? "季度报" : "阶段报告";

  return (
    <div className="modal-wrap" onMouseDown={onClose}>
      <div className="review-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="review-head">
          <div>
            <h3>
              {label} · {from} ~ {to}
            </h3>
            {review && (
              <div className="hint">
                完成 {review.summary.done} 件 · 按时率 {review.summary.onTimeRate}% · 连续完成{" "}
                {review.summary.streak} 天
              </div>
            )}
            <div className="chips review-range" role="group" aria-label="复盘范围">
              {presets.map((d) => (
                <button
                  key={d}
                  className={`chip sm${rangeDays === d ? " on" : ""}`}
                  onClick={() => setRangeDays(d)}
                >
                  {d} 天
                </button>
              ))}
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭" title="关闭">
            ×
          </button>
        </div>

        {loading && <div className="empty sm">生成中…</div>}
        {error && <div className="field-error">{error}</div>}
        {review && (
          <>
            <div className="review-stats">
              <div>
                <span>完成</span>
                <strong>{review.summary.done}</strong>
              </div>
              <div>
                <span>未完成</span>
                <strong>{review.summary.pending}</strong>
              </div>
              <div>
                <span>按时率</span>
                <strong>{review.summary.onTimeRate}%</strong>
              </div>
              <div>
                <span>有记录天数</span>
                <strong>
                  {review.summary.activeDays}/{review.days}
                </strong>
              </div>
              <div>
                <span>专注投入</span>
                <strong>{durationSecondsLabel(review.focus.totalSeconds)}</strong>
              </div>
              <div>
                <span>重点任务完成</span>
                <strong>
                  {review.planning.focusDone}/{review.planning.focusTotal}
                  {review.planning.focusTotal > 0 ? ` · ${review.planning.focusRate}%` : ""}
                </strong>
              </div>
              <div>
                <span>规划 / 收尾</span>
                <strong>
                  {review.planning.plannedDays} / {review.planning.shutdownDays} 天
                </strong>
              </div>
              <div>
                <span>专注次数</span>
                <strong>{review.focus.sessions} 次</strong>
              </div>
            </div>
            <pre className="review-md">{review.markdown}</pre>
            {aiEnabled && (
              <div className="ai-draft">
                <div className="inline" style={{ width: "100%" }}>
                  <strong>AI 复盘草稿（可选）</strong>
                  <span className="hint">仅在你点击时把上面的报告发送到已配置的 AI 服务；原报告不变</span>
                  <span style={{ flex: 1 }} />
                  <button
                    className="ghost sm"
                    disabled={aiBusy || loading}
                    onClick={() => void aiDraftMarkdown()}
                  >
                    {aiBusy ? "AI 润色中…" : aiDraft ? "重新生成草稿" : "AI 润色草稿"}
                  </button>
                  {aiDraft && (
                    <>
                      <button
                        className="ghost sm"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(aiDraft);
                            notify("已复制 AI 草稿");
                          } catch {
                            notify("复制失败，请手动选择文本复制");
                          }
                        }}
                      >
                        复制草稿
                      </button>
                      <button
                        className="ghost sm"
                        onClick={() => download(`etoe-${label}-${to}-ai-draft.md`, aiDraft, "text/markdown")}
                      >
                        下载草稿
                      </button>
                    </>
                  )}
                </div>
                {aiError && <div className="field-error">{aiError}</div>}
                {aiDraft && <pre>{aiDraft}</pre>}
              </div>
            )}
            <div className="review-foot">
              <span className="hint">可下载 Markdown 保存，或复制到笔记 / 邮件</span>
              <div className="inline">
                <button className="ghost sm" onClick={() => void copyMarkdown()}>
                  复制 Markdown
                </button>
                <button
                  className="ghost sm"
                  onClick={() =>
                    download(`etoe-${label}-${to}.json`, JSON.stringify(review, null, 2), "application/json")
                  }
                >
                  导出 JSON
                </button>
                <button
                  className="primary sm"
                  onClick={() => download(`etoe-${label}-${to}.md`, review.markdown, "text/markdown")}
                >
                  下载 Markdown
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
