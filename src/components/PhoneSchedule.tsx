import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Pencil, Play, Trash2 } from "lucide-react";
import { formatClock } from "../domain/time";
import type { ScheduleResult } from "../domain/types";
import { tr } from "../platform/mobileLanguage";

const DAY = 86400;
export function segments(schedule: ScheduleResult) {
  return schedule.rows.flatMap((row, index) => {
    const start = row.startSeconds % DAY;
    const seconds = Math.max(0, Math.min(row.actLenSeconds, DAY,
      (schedule.rows[index + 1]?.startSeconds ?? schedule.endSeconds) - row.startSeconds));
    if (!seconds) return [];
    const parts = [{ id: row.id, index, start, length: Math.min(seconds, DAY - start) }];
    if (start + seconds > DAY) parts.push({ id: row.id, index, start: 0, length: start + seconds - DAY });
    return parts;
  });
}

export function DayStrip({ schedule, now, current }: { schedule: ScheduleResult; now: number; current?: string | null }) {
  const position = now / DAY * 100;
  const clock = formatClock(now - now % 60);
  return <div className="day-strip" role="img" aria-label={tr("24-hour schedule", "24 小时时间轴") + " · " + clock}>
    <div className="day-hours">{[0, 4, 8, 12, 16, 20, 24].map(h => <span key={h}>{String(h).padStart(2, "0")}</span>)}</div>
    <div className="day-band">
      {segments(schedule).map(s => <i key={s.index + "-" + s.start} data-active={s.id === current}
        style={{ left: s.start / DAY * 100 + "%", width: s.length / DAY * 100 + "%",
          backgroundColor: ["#81d6bb", "#4ba59f", "#bbebd6", "#68bebe"][s.index % 4] }}/>)}
      <b style={{left: position + "%"}}/>
    </div>
    <time style={{left: Math.max(7, Math.min(93, position)) + "%"}}>{clock}</time>
  </div>;
}

type Props = {
  schedule: ScheduleResult; current?: string | null; editable: boolean;
  begin: (id: string) => void;
  edit: (id: string) => void; remove: (id: string) => void; move: (id: string, target: string) => void;
};
export function PhoneTasks(props: Props) {
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<string>();
  const live = useRef(props);
  live.current = props;

  useLayoutEffect(() => {
    const root = list.current!;
    const scroll = root.closest<HTMLElement>(".phone-scroll")!;
    if (!props.editable) { setOpen(undefined); return; }
    let gesture: {
      item: HTMLElement; x: number; y: number; lastY: number; from: number; to: number;
      originalTop: number; offset: number; mode: "pending" | "swipe" | "drag"; items: HTMLElement[];
      timer: number; frame: number; startingOffset: number;
    } | undefined;
    const revealWidth = 136;
    const startThreshold = 48;
    function finish(cancel: boolean) {
      const g = gesture;
      if (!g) return;
      gesture = undefined;
      window.clearTimeout(g.timer);
      cancelAnimationFrame(g.frame);
      g.item.classList.remove("swiping", "floating", "toward-start", "ready-start");
      g.item.style.removeProperty("--swipe");
      if (g.mode === "drag") {
        g.items.forEach(item => item.style.removeProperty("transform"));
        const target = g.items[g.to]?.dataset.task;
        if (!cancel && target && g.from !== g.to) live.current.move(g.item.dataset.task!, target);
      } else if (g.mode === "swipe" && !cancel) {
        setOpen(g.offset < -revealWidth * 0.36 ? g.item.dataset.task : undefined);
        if (g.offset >= startThreshold) live.current.begin(g.item.dataset.task!);
      }
    }

    function drag() {
      const g = gesture;
      if (!g || g.mode !== "drag") return;
      const box = scroll.getBoundingClientRect();
      const speed = Math.max(-12, Math.min(12, Math.min(0, g.lastY - box.top - 48) / 4
        + Math.max(0, g.lastY - box.bottom + 48) / 4));
      if (speed) scroll.scrollTop += speed;
      const top = root.getBoundingClientRect().top;
      const dy = g.originalTop + g.lastY - g.y - top - g.item.offsetTop;
      g.item.style.transform = "translateY(" + dy + "px) scale(1.025)";
      const center = g.originalTop + g.item.offsetHeight / 2 + g.lastY - g.y - top;
      let to = g.from;
      for (let i = 0; i < g.items.length; i++) {
        const other = g.items[i];
        const mid = other.offsetTop + other.offsetHeight / 2;
        if (i < g.from && center < mid) { to = i; break; }
        if (i > g.from && center > mid) to = i;
      }
      if (to !== g.to) {
        g.to = to;
        const step = g.item.offsetHeight;
        g.items.forEach((item, i) => {
          if (i === g.from) return;
          const shift = i < g.from && i >= to ? step : i > g.from && i <= to ? -step : 0;
          item.style.transform = shift ? "translateY(" + shift + "px)" : "";
        });
      }
      g.frame = requestAnimationFrame(drag);
    }
    function start(target: EventTarget | null, x: number, y: number) {
      finish(true);
      const item = target instanceof Element ? target.closest<HTMLElement>(".phone-task")?.parentElement : null;
      if (!item?.dataset.task) return;
      const items = Array.from(root.children) as HTMLElement[];
      const from = items.indexOf(item);
      const startingOffset = item.classList.contains("revealed") ? -revealWidth : 0;
      if (!startingOffset) setOpen(undefined);
      gesture = { item, x, y, lastY: y, from, to: from, originalTop: item.getBoundingClientRect().top,
        mode: "pending", items, offset: startingOffset, startingOffset, frame: 0,
        timer: window.setTimeout(() => {
          if (!gesture || gesture.mode !== "pending") return;
          gesture.mode = "drag";
          setOpen(undefined);
          item.classList.add("floating");
          drag();
        }, 370) };
    }
    function move(e: Event, x: number, y: number) {
      const g = gesture;
      if (!g) return;
      const dx = x - g.x, dy = y - g.y;
      if (g.mode === "pending") {
        if (Math.hypot(dx, dy) < 7) return;
        window.clearTimeout(g.timer);
        if (Math.abs(dy) >= Math.abs(dx)) { finish(true); return; }
        g.mode = "swipe";
        g.item.classList.add("swiping");
      }
      if (e.cancelable) e.preventDefault();
      g.lastY = y;
      if (g.mode === "swipe") {
        // Swiping an already revealed row to the right only closes it.
        const limit = g.startingOffset ? 0 : 88;
        g.offset = Math.max(-revealWidth, Math.min(limit, g.startingOffset + dx));
        g.item.classList.toggle("toward-start", g.offset > 0);
        g.item.classList.toggle("ready-start", g.offset >= startThreshold);
        // Reveal the whole label by the threshold even on a short swipe.
        const distance = g.offset > 0 ? Math.min(limit, g.offset * 1.7) : g.offset;
        g.item.style.setProperty("--swipe", distance + "px");
      }
    }
    function touch(e: TouchEvent) {
      if (e.type === "touchcancel" || e.touches.length > 1) return finish(true);
      if (e.type === "touchend") {
        const last = e.changedTouches?.[0];
        if (last && gesture && gesture.mode !== "drag") move(e, last.clientX, last.clientY);
        if (gesture && gesture.mode !== "pending" && e.cancelable) e.preventDefault();
        return finish(false);
      }
      const { clientX, clientY } = e.touches[0];
      if (e.type === "touchstart") start(e.target, clientX, clientY);
      else move(e, clientX, clientY);
    }
    function mouse(e: PointerEvent) {
      if (e.pointerType === "touch") return;
      if (e.type === "pointerdown" && e.button === 0) {
        start(e.target, e.clientX, e.clientY);
        if (gesture) root.setPointerCapture(e.pointerId);
      } else if (e.type === "pointermove") move(e, e.clientX, e.clientY);
      else {
        if (e.type === "pointerup" && gesture && gesture.mode !== "drag") move(e, e.clientX, e.clientY);
        finish(e.type !== "pointerup");
      }
    }
    const touches = ["touchstart", "touchmove", "touchend", "touchcancel"] as const;
    const pointers = ["pointerdown", "pointermove", "pointerup", "pointercancel"] as const;
    touches.forEach(type => root.addEventListener(type, touch, { passive: false }));
    pointers.forEach(type => root.addEventListener(type, mouse));
    return () => {
      finish(true);
      touches.forEach(type => root.removeEventListener(type, touch));
      pointers.forEach(type => root.removeEventListener(type, mouse));
    };
  }, [props.editable, props.schedule]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!(e.target instanceof Element && e.target.closest(".revealed"))) setOpen(undefined);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  return <div ref={list} className="phone-tasks" onContextMenu={e => e.preventDefault()}>
    {props.schedule.rows.map(task => <div key={task.id} data-task={task.id} className={"task-wrap" + (open === task.id ? " revealed" : "")}>
      {props.editable && <div className="start-track" aria-hidden="true">
        <Play/><span>{tr("Swipe right","右滑开始")}</span><strong>{tr("Release","松手开始")}</strong>
      </div>}
      {props.editable && <div className="task-actions" aria-hidden={open !== task.id}>
        <button tabIndex={open === task.id ? 0 : -1} onClick={() => { setOpen(undefined); props.edit(task.id); }}><Pencil/>{tr("Edit", "修改")}</button>
        <button tabIndex={open === task.id ? 0 : -1} onClick={() => { setOpen(undefined); props.remove(task.id); }}><Trash2/>{tr("Delete", "删除")}</button>
      </div>}
      <div className={"phone-task" + (task.id === props.current ? " now" : "")}
        tabIndex={props.editable ? 0 : undefined} aria-current={task.id === props.current ? "time" : undefined}
        onKeyDown={e => {
          if (!props.editable) return;
          if (e.key === "Enter" || e.key === "ArrowLeft") setOpen(task.id);
          if (e.key === "ArrowRight" && !open && !e.repeat) {
            e.preventDefault();
            props.begin(task.id);
          }
          if (e.key === "Escape" || e.key === "ArrowRight") setOpen(undefined);
          if (e.altKey && ["ArrowDown","ArrowUp"].includes(e.key)) {
            e.preventDefault();
            const target = props.schedule.rows[task.index + (e.key === "ArrowDown" ? 1 : -1)];
            if (target) props.move(task.id, target.id);
          }
        }}>
        <time>{formatClock(task.startSeconds)}</time><i/>
        <span><b>{task.title || tr("Untitled activity", "未命名任务")}</b>
        <small>{task.id === props.current ? tr("Now · ", "进行中 · ") : ""}{task.start ? tr("Fixed start", "固定开始") : tr("Flexible", "灵活开始")}{task.rigid ? tr(" · Rigid", " · 固定时长") : ""}</small></span>
        <em>{task.lengthMinutes} {tr("min", "分钟")}</em>
      </div>
    </div>)}
  </div>;
}
