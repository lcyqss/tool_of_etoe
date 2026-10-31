import { useState } from "react";
import type { Project } from "../types";
import { useStore } from "../store";

const PALETTE = ["#3b6fd4", "#7c5cd6", "#1f8a6d", "#d97706", "#c2410c", "#0e7490", "#a16207", "#64748b"];

export function ProjectDialog({ project, onClose }: { project: Project | null; onClose: () => void }) {
  const { addProject, saveProject, removeProject } = useStore();
  const [name, setName] = useState(project?.name ?? "");
  const [color, setColor] = useState(project?.color ?? PALETTE[0]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);

  async function save() {
    if (!name.trim()) {
      setError("起个名字吧");
      return;
    }
    setBusy(true);
    try {
      if (project) await saveProject(project.id, { name: name.trim(), color });
      else await addProject(name.trim(), color);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!project) return;
    if (!confirmDel) {
      setConfirmDel(true);
      window.setTimeout(() => setConfirmDel(false), 3000);
      return;
    }
    setBusy(true);
    try {
      await removeProject(project.id);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "删除失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-wrap" onMouseDown={onClose}>
      <div className="proj-card" onMouseDown={(e) => e.stopPropagation()}>
        <h3>{project ? "项目设置" : "新建项目"}</h3>

        <label className="auth-label">名称</label>
        <input
          className="control"
          autoFocus
          value={name}
          maxLength={20}
          placeholder="比如：工作、学习、家里"
          onChange={(e) => {
            setName(e.target.value);
            setError("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") void save();
          }}
        />

        <label className="auth-label">颜色</label>
        <div className="palette">
          {PALETTE.map((c) => (
            <button
              key={c}
              className={`swatch${color === c ? " on" : ""}`}
              style={{ background: c }}
              onClick={() => setColor(c)}
              aria-label={c}
            />
          ))}
        </div>

        {error && <div className="field-error">{error}</div>}

        <div className="proj-foot">
          {project ? (
            <button className={`ghost sm danger${confirmDel ? " armed" : ""}`} onClick={() => void remove()}>
              {confirmDel ? "确认删除？" : "删除项目"}
            </button>
          ) : (
            <span />
          )}
          <div className="inline">
            <button className="ghost sm" onClick={onClose}>
              取消
            </button>
            <button className="primary sm" onClick={() => void save()} disabled={busy}>
              保存
            </button>
          </div>
        </div>

        {project && (
          <p className="hint mt8">删除项目不会删任务，里面的任务会移到收件箱。</p>
        )}
      </div>
    </div>
  );
}
