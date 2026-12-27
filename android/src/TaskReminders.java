package com.supermemoplan.mobile;

import android.app.*;
import android.content.*;
import android.os.*;
import org.json.*;

// One wake-up at a time. Both the alarm and the in-process timer advance the
// same persisted cursor on the main thread, so a transition only alerts once.
public final class TaskReminders extends BroadcastReceiver {
    static final String CHANNEL = "task-changes";
    private static final int NOTICE = 17;
    private static final Handler timer = new Handler(Looper.getMainLooper());
    private static Runnable tick;

    static void channel(Context context, boolean zh) {
        NotificationChannel channel = new NotificationChannel(CHANNEL,
            zh ? "任务切换提醒" : "Task changes", NotificationManager.IMPORTANCE_DEFAULT);
        context.getSystemService(NotificationManager.class).createNotificationChannel(channel);
    }

    static String status(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled()) return "disabled";
        NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
        return channel != null && channel.getImportance() == NotificationManager.IMPORTANCE_NONE
            ? "muted" : "enabled";
    }

    static boolean exact(Context context) {
        return Build.VERSION.SDK_INT < 31 || context.getSystemService(AlarmManager.class).canScheduleExactAlarms();
    }

    private static SharedPreferences store(Context context) {
        return context.getSharedPreferences("reminders", Context.MODE_PRIVATE);
    }

    static void replace(Context context, String payload) {
        SharedPreferences prefs = store(context);
        if (payload.equals(prefs.getString("schedule", null))) return;
        try {
            JSONObject plan = new JSONObject(payload);
            channel(context, plan.getBoolean("zh"));
            if (!plan.getString("id").equals(prefs.getString("plan", "")) || plan.getJSONArray("items").length() == 0)
                context.getSystemService(NotificationManager.class).cancel(NOTICE);
            prefs.edit().putString("schedule", payload).putString("plan", plan.getString("id"))
                .putInt("cursor", 0).apply();
            advance(context, false);
        } catch (JSONException ignored) { }
    }

    @Override public void onReceive(Context context, Intent intent) {
        advance(context.getApplicationContext(), true);
    }

    static void advance(Context context, boolean deliver) {
        if (tick != null) timer.removeCallbacks(tick);
        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        PendingIntent wake = PendingIntent.getBroadcast(context, 0, new Intent(context, TaskReminders.class),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        alarms.cancel(wake);
        SharedPreferences prefs = store(context);
        String raw = prefs.getString("schedule", null);
        if (raw == null) return;
        if (!"enabled".equals(status(context))) {
            prefs.edit().putBoolean("paused", true).apply();
            return;
        }
        if (prefs.getBoolean("paused", false)) {
            // Granting permission should not replay a transition that already passed.
            deliver = false;
            prefs.edit().remove("paused").apply();
        }
        try {
            JSONObject plan = new JSONObject(raw);
            JSONArray items = plan.getJSONArray("items");
            int i = prefs.getInt("cursor", 0);
            long now = System.currentTimeMillis();
            JSONObject due = null;
            while (i < items.length() && items.getJSONObject(i).getLong("at") <= now) {
                due = items.getJSONObject(i++);
            }
            if (due != null) {
                prefs.edit().putInt("cursor", i).apply();
                if (deliver && due.getLong("end") > now) post(context, plan, due);
            }
            if (i >= items.length()) return;
            long at = items.getJSONObject(i).getLong("at");
            tick = () -> advance(context, true);
            timer.postDelayed(tick, Math.max(1, at - System.currentTimeMillis()));
            if (exact(context)) {
                try {
                    alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, wake);
                    return;
                } catch (SecurityException revoked) { /* Access changed during scheduling. */ }
            }
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, wake);
        } catch (JSONException ignored) {
            prefs.edit().clear().apply();
        }
    }

    private static void post(Context context, JSONObject plan, JSONObject task) throws JSONException {
        PendingIntent open = PendingIntent.getActivity(context, 0,
            new Intent(context, PlannerActivity.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        boolean zh = plan.getBoolean("zh");
        String title = task.getString("title");
        if (title.isEmpty()) title = zh ? "未命名任务" : "Untitled activity";
        Notification notification = new Notification.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle((zh ? "现在开始 · " : "Starting now · ") + title)
            .setContentText(plan.getString("name") + "  ·  " + task.getString("time"))
            .setWhen(task.getLong("at")).setTimeoutAfter(Math.max(1, task.getLong("end") - System.currentTimeMillis()))
            .setVisibility(Notification.VISIBILITY_PRIVATE).setCategory(Notification.CATEGORY_REMINDER)
            .setContentIntent(open).setAutoCancel(true).build();
        try { context.getSystemService(NotificationManager.class).notify(NOTICE, notification); }
        catch (SecurityException revoked) { /* User disabled alerts during delivery. */ }
    }
}
