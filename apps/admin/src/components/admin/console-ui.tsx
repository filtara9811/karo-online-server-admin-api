import { useEffect, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from "react";

export function inr(v: unknown) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "—";
  return "₹" + Math.round(n).toLocaleString("en-IN");
}

export function when(v: unknown) {
  if (!v) return "—";
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

export function KpiGrid({ children }: { children: ReactNode }) {
  return <div className="ko-k">{children}</div>;
}

export function Kpi({
  label,
  value,
  hint,
  hintTone = "up",
  highlight,
  onClick,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  hintTone?: "up" | "down";
  highlight?: boolean;
  onClick?: () => void;
}) {
  const inner = (
    <>
      <small>{label}</small>
      <b>{value}</b>
      {hint != null && <span className={hintTone}>{hint}</span>}
    </>
  );
  if (onClick) {
    return (
      <button type="button" className={`ko-kc ${highlight ? "hl" : ""}`} onClick={onClick}>
        {inner}
      </button>
    );
  }
  return <div className={`ko-kc ${highlight ? "hl" : ""}`}>{inner}</div>;
}

export function Panel({
  title,
  aside,
  children,
  className = "",
}: {
  title?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`ko-cd ${className}`}>
      {title != null && (
        <h4>
          <span>{title}</span>
          {aside}
        </h4>
      )}
      {children}
    </section>
  );
}

export function Chips({ children }: { children: ReactNode }) {
  return <div className="ko-fl">{children}</div>;
}

export function Chip({
  on,
  children,
  onClick,
}: {
  on?: boolean;
  children: ReactNode;
  onClick?: () => void;
}) {
  return (
    <button type="button" className={on ? "on" : ""} onClick={onClick}>
      {children}
    </button>
  );
}

export function Pill({ tone, children }: { tone: "ok" | "pd" | "rj" | "su" | "bl"; children: ReactNode }) {
  return <span className={`ko-st ${tone}`}>{children}</span>;
}

export function DeskTable({
  columns,
  rows,
  rowKey,
  empty,
}: {
  columns: { key: string; label: string; render?: (row: Record<string, unknown>) => ReactNode }[];
  rows: Record<string, unknown>[];
  rowKey?: (row: Record<string, unknown>, index: number) => string;
  empty?: string;
}) {
  if (!rows.length) return <div className="ko-empty">{empty ?? "Is list me kuch nahi hai"}</div>;
  return (
    <div className="ko-wrap">
      <table className="ko-tbl">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key}>{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={rowKey ? rowKey(row, i) : String(row.id ?? i)}>
              {columns.map((c) => (
                <td key={c.key}>{c.render ? c.render(row) : String(row[c.key] ?? "—")}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Drawer({
  title,
  subtitle,
  onClose,
  children,
  footer,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="ko-dr" role="dialog" aria-modal="true">
      <div className="h">
        <div>
          <b>{title}</b>
          {subtitle != null && <small>{subtitle}</small>}
        </div>
        <button type="button" onClick={onClose} aria-label="Band karein">
          ✕
        </button>
      </div>
      <div className="b">{children}</div>
      {footer != null && <div className="f">{footer}</div>}
    </div>
  );
}

export function Btn({
  children,
  onClick,
  tone = "ghost",
  disabled,
  type = "button",
}: {
  children: ReactNode;
  onClick?: () => void;
  tone?: "ok" | "no" | "ghost" | "orange" | "dark";
  disabled?: boolean;
  type?: "button" | "submit";
}) {
  return (
    <button type={type} className={`ko-btn ${tone}`} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <label className="ko-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`ko-in ${props.className ?? ""}`} />;
}

export function TextArea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={`ko-in ${props.className ?? ""}`} />;
}

export function Toggle({ on, onClick, label }: { on: boolean; onClick: () => void; label?: string }) {
  return (
    <button type="button" className={`ko-tg ${on ? "on" : ""}`} onClick={onClick} aria-pressed={on} aria-label={label} />
  );
}

export function Banner({ tone = "ok", children }: { tone?: "ok" | "bad"; children: ReactNode }) {
  return <p className={`ko-note ${tone}`}>{children}</p>;
}

export function Bars({
  rows,
}: {
  rows: { label: string; value: number; display?: string; color?: string }[];
}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="ko-rv">
      {rows.map((r) => (
        <div key={r.label}>
          <span>{r.label}</span>
          <i>
            <u style={{ width: `${(r.value / max) * 100}%`, background: r.color ?? "#EE6A0D" }} />
          </i>
          <b>{r.display ?? r.value.toLocaleString("en-IN")}</b>
        </div>
      ))}
    </div>
  );
}

export function ColumnBoard({
  columns,
}: {
  columns: { title: string; items: { id: string; title: string; meta: string; action?: ReactNode }[] }[];
}) {
  return (
    <div className="ko-kb">
      {columns.map((col) => (
        <div key={col.title}>
          <h5>
            {col.title} <span>{col.items.length}</span>
          </h5>
          {col.items.map((item) => (
            <div className="it" key={item.id}>
              <b>{item.title}</b>
              <small>{item.meta}</small>
              {item.action}
            </div>
          ))}
          {!col.items.length && <div className="it"><small>Khaali</small></div>}
        </div>
      ))}
    </div>
  );
}
