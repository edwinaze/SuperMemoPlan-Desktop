import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Snapshot } from "../domain/syncModel";
import { watchSnapshots } from "./syncFeed";

function snapshot(cursor: number): Snapshot {
  return { cursor, lease: null, plans: [], execution: {
    session: null, currentActivityId: null, serverTime: new Date().toISOString(), endsAt: null, conflicts: [],
  } };
}

function fixture() {
  const apply = vi.fn();
  const failure = vi.fn();
  const close = vi.fn();
  const fetch = vi.fn<(after?: number) => Promise<Snapshot>>().mockResolvedValue(snapshot(3));
  let emit: (event: { type: string; cursor?: number }) => void;
  const openEvents = vi.fn(async (_after: number, listener: typeof emit) => {
    emit = listener;
    return close;
  });
  const stop = watchSnapshots({ snapshot: fetch, openEvents }, apply, failure);
  return { apply, failure, fetch, close, openEvents, stop, emit: (type: string, cursor?: number) => emit({ type, cursor }) };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("drains notifications received during a pull and advances only to the applied cursor", async () => {
  const f = fixture();
  await vi.advanceTimersByTimeAsync(0);
  let finish!: (value: Snapshot) => void;
  f.fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(snapshot(8));
  f.emit("changes", 5);
  f.emit("changes", 6);
  f.emit("changes", 8);
  expect(f.fetch).toHaveBeenCalledTimes(2);
  finish(snapshot(5));
  await vi.advanceTimersByTimeAsync(0);
  expect(f.fetch.mock.calls).toEqual([[undefined], [3], [5]]);
  expect(f.apply.mock.calls.map(([value]) => value.cursor)).toEqual([3, 5, 8]);
  f.stop();
});

it("retries a failed pull without a new notification and catches up before resubscribing", async () => {
  const f = fixture();
  await vi.advanceTimersByTimeAsync(0);
  f.fetch.mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce(snapshot(6))
    .mockResolvedValueOnce(snapshot(9));
  f.emit("changes", 6);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(f.fetch.mock.calls).toEqual([[undefined], [3], [3]]);
  expect(f.apply).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 6 }));
  f.emit("ready");
  f.emit("closed");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(f.fetch).toHaveBeenLastCalledWith(6);
  expect(f.openEvents).toHaveBeenLastCalledWith(9, expect.any(Function));
  f.stop();
  expect(f.close).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.fetch).toHaveBeenCalledTimes(4);
});

it("retries an initial failure and ignores a late response after disconnect", async () => {
  const f = fixture();
  f.apply.mockImplementationOnce(() => { throw new Error("storage"); });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(f.fetch.mock.calls).toEqual([[undefined], [undefined]]);
  expect(f.openEvents).toHaveBeenCalledTimes(1);
  f.emit("changes", 4);
  f.stop();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.apply).toHaveBeenCalledTimes(2);
});
