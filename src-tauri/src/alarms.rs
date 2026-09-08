use rodio::{buffer::SamplesBuffer, OutputStream, Sink};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

const REPEAT_INTERVAL_MS: u64 = 5_000;

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Sound {
    #[default]
    Ding,
    Chime,
    Bell,
    Beep,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlarmEvent {
    pub id: String,
    pub title: String,
    pub plan_name: String,
    pub at: u64,
    pub end: u64,
}

#[derive(Default, Deserialize)]
pub struct AlarmConfig {
    pub events: Vec<AlarmEvent>,
    pub sound: Sound,
    pub volume: f32,
    pub notifications: bool,
}

#[derive(Default)]
pub struct Scheduler {
    config: AlarmConfig,
    fired: HashSet<String>,
    active: Option<AlarmEvent>,
    next_repeat_at: u64,
}

struct AlarmAction {
    event: AlarmEvent,
    notify: bool,
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

impl Scheduler {
    fn configure(&mut self, mut config: AlarmConfig, now: u64) -> Result<(), String> {
        if !config.volume.is_finite()
            || !(0.0..=1.0).contains(&config.volume)
            || config.events.len() > 5000
        {
            return Err("Invalid alarm settings".into());
        }
        // Keep ringing only while the active event still belongs to the configured plan.
        // Moving that event back into the future cancels the current ringing and schedules it again.
        self.active = self.active.as_ref().and_then(|active| {
            config
                .events
                .iter()
                .find(|event| event.id == active.id && event.at <= now)
                .cloned()
        });
        if self.active.is_none() {
            self.next_repeat_at = 0;
        }
        // Preserve an unchanged boundary waiting for the next tick, but never replay a newly past boundary.
        config.events.retain(|event| {
            event.end > event.at
                && (event.at > now
                    || self
                        .config
                        .events
                        .iter()
                        .any(|pending| pending.id == event.id && pending.at == event.at))
        });
        config.events.sort_by_key(|event| event.at);
        self.config = config;
        Ok(())
    }

    fn take_due(&mut self, now: u64) -> Option<AlarmEvent> {
        self.take_action(now)
            .and_then(|action| action.notify.then_some(action.event))
    }

    fn take_action(&mut self, now: u64) -> Option<AlarmAction> {
        let count = self.config.events.partition_point(|event| event.at <= now);
        let mut latest = None;
        for event in self.config.events.drain(..count) {
            if self.fired.insert(event.id.clone()) && event.end > now {
                latest = Some(event);
            }
        }
        if let Some(event) = latest {
            self.active = Some(event.clone());
            self.next_repeat_at = now.saturating_add(REPEAT_INTERVAL_MS);
            return Some(AlarmAction {
                event,
                notify: true,
            });
        }
        if now >= self.next_repeat_at {
            if let Some(event) = self.active.clone() {
                self.next_repeat_at = now.saturating_add(REPEAT_INTERVAL_MS);
                return Some(AlarmAction {
                    event,
                    notify: false,
                });
            }
        }
        None
    }

    fn acknowledge(&mut self, id: &str) {
        if self.active.as_ref().is_some_and(|event| event.id == id) {
            self.active = None;
            self.next_repeat_at = 0;
        }
    }
}

#[tauri::command]
pub fn configure_alarm(
    state: tauri::State<'_, Mutex<Scheduler>>,
    config: AlarmConfig,
) -> Result<(), String> {
    state
        .lock()
        .map_err(|e| e.to_string())?
        .configure(config, now_ms())
}

#[tauri::command]
pub fn acknowledge_alarm(
    state: tauri::State<'_, Mutex<Scheduler>>,
    id: String,
) -> Result<(), String> {
    if id.is_empty() || id.len() > 512 {
        return Err("Invalid alarm ID".into());
    }
    state.lock().map_err(|e| e.to_string())?.acknowledge(&id);
    Ok(())
}

fn tone_samples(sound: Sound, volume: f32) -> Vec<f32> {
    let notes: &[(f32, f32, f32)] = match sound {
        Sound::Ding => &[(880.0, 0.0, 0.8)],
        Sound::Chime => &[(659.25, 0.0, 0.65), (880.0, 0.3, 0.8)],
        Sound::Bell => &[(1046.5, 0.0, 1.2), (1568.0, 0.0, 0.7)],
        Sound::Beep => &[(880.0, 0.0, 0.16), (880.0, 0.25, 0.16)],
    };
    let length = notes
        .iter()
        .map(|(_, start, duration)| start + duration)
        .fold(0.0f32, f32::max);
    (0..(length * 22050.0) as usize)
        .map(|i| {
            let t = i as f32 / 22050.0;
            notes
                .iter()
                .map(|(frequency, start, duration)| {
                    let elapsed = t - start;
                    if elapsed < 0.0 || elapsed >= *duration {
                        return 0.0;
                    }
                    let attack = (elapsed / 0.008).min(1.0);
                    let release = ((duration - elapsed) / 0.025).min(1.0);
                    let decay = if matches!(sound, Sound::Beep) {
                        1.0
                    } else {
                        (-5.0 * elapsed / duration).exp()
                    };
                    (std::f32::consts::TAU * frequency * elapsed).sin()
                        * attack
                        * release
                        * decay
                        * volume
                        * 0.22
                })
                .sum::<f32>()
        })
        .collect()
}

fn play(sound: Sound, volume: f32) -> Result<(), String> {
    if volume == 0.0 {
        return Ok(());
    }
    let (_stream, handle) = OutputStream::try_default().map_err(|e| e.to_string())?;
    let sink = Sink::try_new(&handle).map_err(|e| e.to_string())?;
    sink.append(SamplesBuffer::new(1, 22050, tone_samples(sound, volume)));
    sink.sleep_until_end();
    Ok(())
}

#[tauri::command]
pub async fn preview_alarm(sound: Sound, volume: f32) -> Result<(), String> {
    if !volume.is_finite() || !(0.0..=1.0).contains(&volume) {
        return Err("Invalid volume".into());
    }
    tauri::async_runtime::spawn_blocking(move || play(sound, volume))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn request_alarm_notifications(app: tauri::AppHandle) -> Result<bool, String> {
    app.notification()
        .request_permission()
        .map(|state| state == tauri::plugin::PermissionState::Granted)
        .map_err(|e| e.to_string())
}

pub fn start(app: tauri::AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(250));
        let state = app.state::<Mutex<Scheduler>>();
        let Ok(mut scheduler) = state.lock() else {
            continue;
        };
        let Some(action) = scheduler.take_action(now_ms()) else {
            continue;
        };
        let event = action.event;
        let (sound, volume, notifications) = (
            scheduler.config.sound,
            scheduler.config.volume,
            scheduler.config.notifications,
        );
        drop(scheduler);
        if action.notify {
            let _ = app.emit("plan-alarm", &event);
        }
        if action.notify && notifications {
            if let Err(error) = app
                .notification()
                .builder()
                .title(&event.plan_name)
                .body(format!(
                    "{}\nOpen SuperMemo Plan and mark this reminder handled to stop the sound.",
                    event.title
                ))
                .show()
            {
                let _ = app.emit("plan-alarm-error", format!("Notification failed: {error}"));
            }
        }
        let audio_app = app.clone();
        std::thread::spawn(move || {
            if let Err(error) = play(sound, volume) {
                let _ = audio_app.emit("plan-alarm-error", format!("Alarm sound failed: {error}"));
            }
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    fn event(id: &str, at: u64, end: u64) -> AlarmEvent {
        AlarmEvent {
            id: id.into(),
            title: id.into(),
            plan_name: "Day".into(),
            at,
            end,
        }
    }
    #[test]
    fn fires_once_and_skips_expired_tasks_after_sleep() {
        let mut scheduler = Scheduler::default();
        scheduler
            .configure(
                AlarmConfig {
                    events: vec![event("a", 10, 20), event("b", 20, 30)],
                    ..Default::default()
                },
                0,
            )
            .unwrap();
        assert!(scheduler.take_due(9).is_none());
        assert_eq!(scheduler.take_due(25).unwrap().id, "b");
        assert!(scheduler.take_due(26).is_none());
    }
    #[test]
    fn configuration_changes_do_not_replay_past_or_fired_tasks() {
        let mut scheduler = Scheduler::default();
        scheduler
            .configure(
                AlarmConfig {
                    events: vec![event("a", 10, 30)],
                    ..Default::default()
                },
                0,
            )
            .unwrap();
        assert!(scheduler.take_due(10).is_some());
        scheduler
            .configure(
                AlarmConfig {
                    events: vec![event("a", 20, 30)],
                    ..Default::default()
                },
                11,
            )
            .unwrap();
        assert!(scheduler.take_due(20).is_none());
        scheduler
            .configure(
                AlarmConfig {
                    events: vec![event("b", 10, 30)],
                    ..Default::default()
                },
                21,
            )
            .unwrap();
        assert!(scheduler.take_due(22).is_none());
    }
    #[test]
    fn disabling_cancels_events_and_finished_plans_are_silent() {
        let mut scheduler = Scheduler::default();
        scheduler
            .configure(
                AlarmConfig {
                    events: vec![event("a", 10, 20)],
                    ..Default::default()
                },
                0,
            )
            .unwrap();
        scheduler.configure(AlarmConfig::default(), 5).unwrap();
        assert!(scheduler.take_due(10).is_none());
        scheduler
            .configure(
                AlarmConfig {
                    events: vec![event("a", 20, 30)],
                    ..Default::default()
                },
                10,
            )
            .unwrap();
        assert!(scheduler.take_due(40).is_none());
    }

    #[test]
    fn settings_refresh_at_a_boundary_does_not_lose_the_pending_alarm() {
        let mut scheduler = Scheduler::default();
        scheduler
            .configure(
                AlarmConfig {
                    events: vec![event("a", 10, 30)],
                    ..Default::default()
                },
                0,
            )
            .unwrap();
        scheduler
            .configure(
                AlarmConfig {
                    events: vec![event("a", 10, 30)],
                    volume: 0.5,
                    ..Default::default()
                },
                11,
            )
            .unwrap();
        assert_eq!(scheduler.take_due(12).unwrap().id, "a");
        assert!(scheduler.take_due(13).is_none());
    }
    #[test]
    fn built_in_sounds_are_nonempty_finite_and_bounded() {
        for sound in [Sound::Ding, Sound::Chime, Sound::Bell, Sound::Beep] {
            let samples = tone_samples(sound, 1.0);
            assert!(samples.len() > 5000);
            assert!(samples.iter().any(|s| s.abs() > 0.01));
            assert!(samples.iter().all(|s| s.is_finite() && s.abs() <= 1.0));
            assert!(tone_samples(sound, 0.0).iter().all(|s| *s == 0.0));
        }
    }

    #[test]
    fn repeats_until_acknowledged_even_after_the_task_end() {
        let mut scheduler = Scheduler::default();
        scheduler
            .configure(
                AlarmConfig {
                    events: vec![event("a", 10, 20)],
                    ..Default::default()
                },
                0,
            )
            .unwrap();
        let first = scheduler.take_action(10).unwrap();
        assert!(first.notify);
        assert!(scheduler.take_action(10 + REPEAT_INTERVAL_MS - 1).is_none());
        let repeated = scheduler.take_action(10 + REPEAT_INTERVAL_MS).unwrap();
        assert!(!repeated.notify);
        assert_eq!(repeated.event.id, "a");
        let after_end = scheduler.take_action(10 + REPEAT_INTERVAL_MS * 2).unwrap();
        assert!(!after_end.notify);
        scheduler.acknowledge("a");
        assert!(scheduler.take_action(10 + REPEAT_INTERVAL_MS * 3).is_none());
    }

    #[test]
    fn removing_or_disabling_an_active_alarm_stops_repetition() {
        let mut scheduler = Scheduler::default();
        scheduler
            .configure(
                AlarmConfig {
                    events: vec![event("a", 10, 20)],
                    ..Default::default()
                },
                0,
            )
            .unwrap();
        assert!(scheduler.take_action(10).is_some());
        scheduler.configure(AlarmConfig::default(), 11).unwrap();
        assert!(scheduler.take_action(10 + REPEAT_INTERVAL_MS).is_none());
    }
}
