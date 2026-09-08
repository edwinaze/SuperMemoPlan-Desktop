import { useEffect, useRef, useState } from "react";
import { GripVertical } from "lucide-react";
import type { Activity, ComputedActivity } from "../domain/types";
import { formatClock, formatDuration } from "../domain/time";

interface PlanGridProps {
  rows: ComputedActivity[];
  selectedId: string | null;
  currentRowId: string | null;
  onSelect: (id: string) => void;
  onUpdate: (id: string, patch: Partial<Activity>) => void;
  onMove: (sourceId: string, targetId: string) => void;
  onInsertAfter: (activityId: string) => string;
  readOnly?: boolean;
}

const headers = ["", "F", "R", "Start", "Activity", "Length", "ActLen", "ActShift", "Total", "OptLen", "OptStart", "OptShift", "Marg", "Delay", "%"];

function focusCell(activityId: string, className: "time-input" | "activity-input" | "number-input") {
  requestAnimationFrame(() => {
    const input = [...document.querySelectorAll<HTMLInputElement>(`.${className}`)]
      .find((element) => element.dataset.activityId === activityId);
    input?.focus();
    input?.select();
  });
}

function formatTimeInput(raw: string): string {
  if (raw.includes(":")) {
    const [hours = "", minutes = ""] = raw.split(":");
    const hourDigits = hours.replace(/\D/g, "").slice(0, 2);
    const minuteDigits = minutes.replace(/\D/g, "").slice(0, 2);
    return `${hourDigits}:${minuteDigits}`;
  }
  const digits = raw.replace(/\D/g, "").slice(0, 4);
  if (digits.length <= 2) return digits;
  return `${digits.slice(0, 2)}:${digits.slice(2)}`;
}

function parseLengthInput(raw: string): number {
  const normalized = raw.replace(/^0+(?=\d)/, "");
  return Math.min(1440, Math.max(0, Math.round(Number(normalized) || 0)));
}

function StartEditor({ row, onUpdate, onAdvance, readOnly = false }: { row: ComputedActivity; onUpdate: PlanGridProps["onUpdate"]; onAdvance: () => void; readOnly?: boolean }) {
  const computedValue = row.start ?? formatClock(row.startSeconds);
  const [value, setValue] = useState(computedValue);
  const cancelCommit = useRef(false);
  useEffect(() => setValue(computedValue), [computedValue]);
  const commit = () => {
    if (cancelCommit.current) {
      cancelCommit.current = false;
      return;
    }
    const trimmed = value.trim();
    if (trimmed === "" || trimmed === "-") {
      onUpdate(row.id, { start: null });
      setValue(computedValue);
      return;
    }
    const formatted = formatTimeInput(trimmed);
    const match = /^(\d{1,2}):([0-5]\d)$/.exec(formatted);
    if (match && Number(match[1]) <= 23) {
      const normalized = `${match[1].padStart(2, "0")}:${match[2]}`;
      if ((row.fixed && normalized !== row.start) || normalized !== computedValue) {
        onUpdate(row.id, { start: normalized });
      }
      setValue(normalized);
      return;
    }
    setValue(computedValue);
  };
  return (
    <input
      className="cell-input time-input"
      data-activity-id={row.id}
      aria-label={`Start for ${row.title}`}
      inputMode="numeric"
      maxLength={5}
      value={value}
      readOnly={readOnly}
      onFocus={() => { cancelCommit.current = false; }}
      onChange={(event) => setValue(formatTimeInput(event.target.value))}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
          onAdvance();
        }
        if (event.key === "Escape") {
          event.preventDefault();
          cancelCommit.current = true;
          setValue(computedValue);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

export function PlanGrid({ rows, selectedId, currentRowId, onSelect, onUpdate, onMove, onInsertAfter, readOnly = false }: PlanGridProps) {
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragTargetId, setDragTargetId] = useState<string | null>(null);

  useEffect(() => {
    if (!draggedId) return;
    const previousUserSelect = document.body.style.userSelect;
    const cancelDrag = () => {
      setDraggedId(null);
      setDragTargetId(null);
    };
    document.body.style.userSelect = "none";
    window.addEventListener("mouseup", cancelDrag);
    window.addEventListener("blur", cancelDrag);
    return () => {
      document.body.style.userSelect = previousUserSelect;
      window.removeEventListener("mouseup", cancelDrag);
      window.removeEventListener("blur", cancelDrag);
    };
  }, [draggedId]);

  return (
    <div className="grid-scroll">
      <div className="plan-grid" role="grid" aria-label="Schedule activities">
        <div className="grid-row grid-header" role="row">
          {headers.map((header) => (
            <div role="columnheader" key={header}>{header}</div>
          ))}
        </div>
        {rows.map((row) => {
          const selected = selectedId === row.id;
          return (
            <div
              className={`grid-row${selected ? " is-selected" : ""}${row.fixed ? " has-fixed" : ""}${row.rigid ? " has-rigid" : ""}${row.lengthMinutes === 0 ? " is-zero-length" : ""}${currentRowId === row.id ? " is-current" : ""}${dragTargetId === row.id && draggedId !== row.id ? " is-drop-target" : ""}`}
              role="row"
              aria-selected={selected}
              data-row-id={row.id}
              key={row.id}
              onClick={() => onSelect(row.id)}
              onFocus={() => onSelect(row.id)}
              onMouseEnter={() => {
                if (draggedId) setDragTargetId(row.id);
              }}
              onMouseMove={() => {
                if (draggedId && dragTargetId !== row.id) setDragTargetId(row.id);
              }}
              onMouseUp={(event) => {
                if (!draggedId) return;
                event.preventDefault();
                if (draggedId !== row.id) onMove(draggedId, row.id);
                setDraggedId(null);
                setDragTargetId(null);
              }}
            >
              <button
                type="button"
                className={`drag-handle${draggedId === row.id ? " is-dragging" : ""}`}
                aria-label={`Drag ${row.title}`}
                title="Drag to reorder"
                onClick={(event) => {
                  event.stopPropagation();
                  onSelect(row.id);
                }}
                disabled={readOnly}
                onMouseDown={(event) => {
                  if (event.button !== 0) return;
                  event.preventDefault();
                  event.stopPropagation();
                  onSelect(row.id);
                  setDraggedId(row.id);
                  setDragTargetId(row.id);
                }}
              >
                <GripVertical size={12} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="flag-cell"
                disabled={readOnly}
                onClick={(event) => {
                  event.stopPropagation();
                  if (!readOnly) onUpdate(row.id, { start: row.fixed ? null : formatClock(row.startSeconds) });
                }}
                title="Toggle fixed start"
              >
                {row.fixed ? "F" : "-"}
              </button>
              <button
                type="button"
                className="flag-cell"
                disabled={readOnly}
                onClick={(event) => {
                  event.stopPropagation();
                  if (!readOnly) onUpdate(row.id, { rigid: !row.rigid });
                }}
                title="Toggle rigid length"
              >
                {row.rigid ? "R" : "-"}
              </button>
              <StartEditor row={row} onUpdate={onUpdate} onAdvance={() => focusCell(row.id, "activity-input")} readOnly={readOnly} />
              <input
                className="cell-input activity-input"
                data-activity-id={row.id}
                aria-label={`Activity ${row.index + 1}`}
                value={row.title}
                readOnly={readOnly}
                onChange={(event) => onUpdate(row.id, { title: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  focusCell(row.id, "number-input");
                }}
              />
              <input
                className="cell-input number-input"
                data-activity-id={row.id}
                type="number"
                min="0"
                max="1440"
                aria-label={`Length for ${row.title}`}
                value={String(row.lengthMinutes)}
                readOnly={readOnly}
                onChange={(event) => onUpdate(row.id, { lengthMinutes: parseLengthInput(event.target.value) })}
                onKeyDown={(event) => {
                  if (readOnly) return;
                  if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  const newId = onInsertAfter(row.id);
                  focusCell(newId, "activity-input");
                }}
              />
              <div role="gridcell">{Math.round(row.actLenSeconds / 60)}</div>
              <div role="gridcell">{formatDuration(row.actShiftSeconds)}</div>
              <div role="gridcell">{formatDuration(row.totalDesiredSeconds)}</div>
              <div role="gridcell">{Math.round(row.optLenSeconds / 60)}</div>
              <div role="gridcell">{formatClock(row.optStartSeconds)}</div>
              <div role="gridcell">{formatDuration(row.optShiftSeconds)}</div>
              <div role="gridcell">{row.marginMinutes}</div>
              <div role="gridcell">{row.delayMinutes}</div>
              <div role="gridcell">{row.percent}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
