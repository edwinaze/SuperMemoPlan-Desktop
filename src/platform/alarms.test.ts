import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./files", () => ({ isTauriRuntime: () => false }));

describe("browser alarm repetition", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("shows one notification and repeats sound until the reminder is acknowledged", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const oscillatorStarted = vi.fn();
    class AudioContextStub {
      currentTime = 0;
      destination = {};
      async resume() {}
      createOscillator() {
        return {
          frequency: { value: 0 },
          connect: (target: unknown) => target,
          start: oscillatorStarted,
          stop: vi.fn(),
          disconnect: vi.fn(),
          onended: null as (() => void) | null,
        };
      }
      createGain() {
        return {
          gain: {
            setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(),
          },
          connect: (target: unknown) => target,
          disconnect: vi.fn(),
        };
      }
    }
    const notification = vi.fn();
    class NotificationStub {
      static permission = "granted";
      constructor(title: string, options?: NotificationOptions) { notification(title, options); }
    }
    vi.stubGlobal("AudioContext", AudioContextStub);
    vi.stubGlobal("Notification", NotificationStub);
    const { acknowledgeAlarm, configureAlarm, listenForAlarms } = await import("./alarms");
    await configureAlarm([{ id: "plan:date:task", title: "Study", planName: "Day", at: 1_000, end: 2_000 }],
      { enabled: true, planId: "plan", date: "1970-01-01", sound: "ding", volume: 0.5, notifications: true });
    const onAlarm = vi.fn();
    const stop = await listenForAlarms(onAlarm, vi.fn());

    await vi.advanceTimersByTimeAsync(1_000);
    expect(onAlarm).toHaveBeenCalledTimes(1);
    expect(notification).toHaveBeenCalledTimes(1);
    expect(oscillatorStarted).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(onAlarm).toHaveBeenCalledTimes(1);
    expect(notification).toHaveBeenCalledTimes(1);
    expect(oscillatorStarted).toHaveBeenCalledTimes(2);

    await acknowledgeAlarm("plan:date:task");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(oscillatorStarted).toHaveBeenCalledTimes(2);
    stop();
  });
});
