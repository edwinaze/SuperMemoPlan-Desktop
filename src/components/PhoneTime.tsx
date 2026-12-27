import { useRef, useState } from "react";
import { Clock3 } from "lucide-react";
import { tr } from "../platform/mobileLanguage";

const pad = (n: number) => String(n).padStart(2, "0");
export const toClock = (hour: number, minute: number, pm: number) =>
  pad(hour % 12 + 12 * pm) + ":" + pad(minute);

function Wheel({ name, value, values, change }: {
  name: string; value: number; values: string[]; change: (index: number) => void;
}) {
  const [offset, setOffset] = useState(0);
  const drag = useRef<{ y: number; initial: number; id: number } | undefined>(undefined);
  const wrap = (i: number) => values.length === 2 ? Math.max(0, Math.min(1, i)) : (i % values.length + values.length) % values.length;
  const display = Math.round(offset);
  const visible = wrap(value + display);
  return <div role="spinbutton" aria-label={name} tabIndex={0} aria-valuetext={values[visible]}
    aria-valuemin={Number(values[0]) || 0} aria-valuemax={Number(values.at(-1)) || 1} aria-valuenow={Number(values[visible]) || visible}
    className="time-wheel"
    onKeyDown={e => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        change(wrap(value + (e.key === "ArrowDown" ? 1 : -1)));
      }
    }}
    onWheel={e => { if (e.deltaY) change(wrap(value + Math.sign(e.deltaY))); }}
    onPointerDown={e => {
      if (drag.current) return;
      drag.current = { y: e.clientY, initial: value, id: e.pointerId };
      e.currentTarget.setPointerCapture(e.pointerId);
    }}
    onPointerMove={e => {
      if (e.pointerId !== drag.current?.id) return;
      const delta = (drag.current.y - e.clientY) * 5 / e.currentTarget.clientHeight;
      setOffset(values.length === 2 ? Math.min(1 - value, Math.max(-value, delta)) : delta);
    }}
    onPointerUp={e => {
      if (e.pointerId !== drag.current?.id) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const delta = drag.current.y - e.clientY;
      const steps = Math.abs(delta) < 6 ? Math.round((e.clientY - rect.top) * 5 / rect.height - 2.5)
        : Math.round(delta * 5 / rect.height);
      change(wrap(drag.current.initial + steps));
      setOffset(0);
      drag.current = undefined;
    }}
    onPointerCancel={() => { setOffset(0); drag.current = undefined; }}>
    {[-3,-2,-1,0,1,2,3].map(d => {
      const index = value + display + d;
      if (values.length === 2 && (index < 0 || index > 1)) return null;
      const distance = d + display - offset;
      return <span key={index} aria-hidden="true" style={{
        transform: "translateY(" + distance * 100 + "%) scale(" + (1 - 0.11 * Math.abs(distance)) + ")",
        opacity: Math.max(0.05, 1 - 0.43 * Math.abs(distance)),
      }}>{values[wrap(index)]}</span>;
    })}
  </div>;
}

export function PhoneTime({ initial, done, cancel }: { initial: string; done: (clock: string) => void; cancel: () => void }) {
  const [h, m] = initial.split(":").map(Number);
  const [hour, setHour] = useState((h + 11) % 12);
  const [minute, setMinute] = useState(m);
  const [pm, setPm] = useState(Number(h >= 12));
  return <div className="phone-time">
    <div className="wheel-tray">
      <Wheel name={tr("Hour","时")} values={Array.from({length:12}, (_, i) => pad(i+1))} value={hour} change={setHour}/>
      <strong>:</strong>
      <Wheel name={tr("Minute","分")} values={Array.from({length:60}, (_, i) => pad(i))} value={minute} change={setMinute}/>
      <Wheel name={tr("AM or PM","上午或下午")} values={[tr("AM","上午"),tr("PM","下午")]} value={pm} change={setPm}/>
    </div>
    <div className="time-actions"><Clock3/><button onClick={cancel}>{tr("Cancel","取消")}</button>
      <button onClick={() => done(toClock(hour + 1, minute, pm))}>{tr("Confirm","确定")}</button></div>
  </div>;
}
