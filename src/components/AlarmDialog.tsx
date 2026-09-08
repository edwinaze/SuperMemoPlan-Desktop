import { useState } from "react";
import { Play } from "lucide-react";
import { Dialog } from "./Dialogs";
import { alarmSounds, buildAlarmEvents, type AlarmSettings, type AlarmSound } from "../domain/alarms";
import { previewAlarm, requestAlarmNotifications } from "../platform/alarms";
import type { PlanDocument } from "../domain/types";

export function AlarmDialog({ settings, plans, onChange, onClose }: {
  settings: AlarmSettings; plans: PlanDocument[]; onChange: (next: AlarmSettings) => void; onClose: () => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const next = buildAlarmEvents(plans.find((plan) => plan.id === settings.planId), settings).find((event) => event.at > Date.now());
  return <Dialog title="Task alarms" onClose={onClose}>
    <label className="checkbox-label"><input type="checkbox" checked={settings.enabled} disabled={busy || (!settings.enabled && !plans.some((plan) => plan.id === settings.planId && !plan.archived && !plan.terminated))}
      onChange={async (event) => {
        const enabled = event.target.checked;
        if (!enabled || !settings.notifications) { onChange({ ...settings, enabled }); return; }
        setBusy(true); setError("");
        try {
          const notifications = await requestAlarmNotifications();
          onChange({ ...settings, enabled, notifications });
          if (!notifications) setError("Notifications are disabled in system settings. Sound remains enabled.");
        } catch (error) { setError(String(error)); }
        finally { setBusy(false); }
      }} />Enabled</label>
    <label>Plan<select aria-label="Alarm plan" value={settings.planId} disabled={busy} onChange={(event) => onChange({ ...settings, planId: event.target.value })}>
      {!plans.some((plan) => plan.id === settings.planId && !plan.archived && !plan.terminated) ? <option value={settings.planId} disabled>{plans.find((plan) => plan.id === settings.planId)?.name ?? "Select plan"}</option> : null}
      {plans.filter((plan) => !plan.archived && !plan.terminated).map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
    </select></label>
    <label>Plan date<input type="date" value={settings.date} disabled={busy} onChange={(event) => {
      if (event.target.value) onChange({ ...settings, date: event.target.value });
    }} /></label>
    <div className="sound-row"><label>Sound<select aria-label="Sound" value={settings.sound} disabled={busy} onChange={(event) => onChange({ ...settings, sound: event.target.value as AlarmSound })}>
      {alarmSounds.map((sound) => <option key={sound.id} value={sound.id}>{sound.label}</option>)}
    </select></label><button type="button" className="secondary-button sound-preview" title="Preview sound" disabled={busy}
      onClick={async () => {
        setBusy(true); setError("");
        try { await previewAlarm(settings.sound, settings.volume); }
        catch (error) { setError(`Sound failed: ${String(error)}`); }
        finally { setBusy(false); }
      }}><Play size={15} /></button></div>
    <label>Volume {Math.round(settings.volume * 100)}%<input type="range" min="0" max="100" step="5" value={settings.volume * 100} disabled={busy}
      onChange={(event) => onChange({ ...settings, volume: Number(event.target.value) / 100 })} /></label>
    <label className="checkbox-label"><input type="checkbox" checked={settings.notifications} disabled={busy}
      onChange={async (event) => {
        const checked = event.target.checked;
        setBusy(true); setError("");
        try {
          const granted = !checked || await requestAlarmNotifications();
          onChange({ ...settings, notifications: checked && granted });
          if (!granted) setError("Notifications are disabled in system settings.");
        } catch (error) { setError(String(error)); }
        finally { setBusy(false); }
      }} />System notification</label>
    {settings.enabled ? <p className="dialog-message" role="status">{next ? `Next: ${new Date(next.at).toLocaleString()} - ${next.title}` : "No upcoming tasks."}</p> : null}
    {error ? <p className="dialog-message" role="alert">{error}</p> : null}
  </Dialog>;
}
