import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Cloud, Smartphone } from "lucide-react";
import { formatClock, parseClock } from "../domain/time";
import type { PlanDocument } from "../domain/types";
import { tr } from "../platform/mobileLanguage";

type Props = { plans: PlanDocument[]; plan: PlanDocument; switchPlan: (id: string) => void };

export function PhonePlanMenu({ plans, plan, switchPlan }: Props) {
  const [open,setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const focus = (item: HTMLElement | null) => {
      item?.focus({preventScroll:true});
      item?.scrollIntoView?.({block:"nearest"});
    };
    focus(menu.current?.querySelector('[aria-selected="true"]') ?? null);
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const options = Array.from(menu.current!.querySelectorAll("button"));
        const index = options.indexOf(document.activeElement as HTMLButtonElement);
        focus(options[(index + (event.key === "ArrowUp" ? -1 : 1) + options.length) % options.length]);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open]);
  const label = tr("Switch plan","切换日程");
  return <div className="phone-switch" onBlur={e => {
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
  }}>
    <button className="plan-trigger" ref={trigger} aria-haspopup="listbox" aria-label={label}
      aria-expanded={open} aria-controls={open ? "phone-plans" : undefined} onClick={() => setOpen(!open)}>
      <span>{plan.name}</span><ChevronDown/>
    </button>
    {open && <>
      <div className="plan-shade" onClick={() => setOpen(false)}/>
      <div ref={menu} id="phone-plans" role="listbox" aria-label={label}>
        {plans.map(item => {
          const start = parseClock(item.activities[0]?.start ?? "00:00");
          const local = !item.syncScope;
          return <button key={item.id} role="option" aria-selected={item.id === plan.id}
            onClick={() => { setOpen(false); trigger.current?.focus(); switchPlan(item.id); }}>
            {local ? <Smartphone/> : <Cloud/>}
            <span><b>{item.name}</b>
              <small>{local ? tr("Local","本地") : tr("Cloud","云端")} · {item.activities.length} {tr("tasks","项任务")}
                {" · "}{formatClock(start)}–{formatClock(start + item.hours * 3600)}
                {item.terminated && tr(" · Ended"," · 已结束")}</small></span>
            {item.id === plan.id && <Check/>}
          </button>;
        })}
      </div>
    </>}
  </div>;
}

export function Celebration() {
  const layer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!layer.current || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const {clientWidth:w, clientHeight:h} = layer.current;
    const animations = Array.from(layer.current.children).map((paper,i) => {
      const side = i % 2 === 0 ? 1 : -1;
      const dx = (0.15 + Math.random() * 0.85) * w * side;
      const up = h * (1.4 + Math.random() * 1.45);
      const spin = (Math.random() * 720 + 220) * side;
      const frames = Array.from({length:25}, (_,step) => {
        const t = step / 24;
        const x = (side === 1 ? 0 : w) + dx * (1 - Math.pow(1-t, 2));
        const y = h * .72 - up * t + (up + .34 * h) * t * t;
        return { transform: `translate3d(${x}px,${y}px,0) rotate(${spin*t}deg) rotateX(${t*870}deg)`,
          opacity: Math.min(1, (1-t) * 5) };
      });
      return paper.animate?.(frames, {duration: 1120 + Math.random()*470, delay:Math.random()*120});
    });
    return () => animations.forEach(item => item?.cancel());
  }, []);
  return <div className="phone-confetti" ref={layer} aria-hidden="true">
    {Array.from({length:64}, (_,i) => <i key={i}/>)}
  </div>;
}
