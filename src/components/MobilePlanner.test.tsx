import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "fake-indexeddb/auto";
import App from "../App";
import { planFromServer, SyncClient } from "../platform/sync";
import { sharedPlan } from "../domain/syncModel";
import { beginExecution } from "../domain/execution";
import { vault } from "../platform/mobile";
import { languageKey } from "../platform/mobileLanguage";
import { segments } from "./PhoneSchedule";
import { notificationItems } from "./PhoneAlerts";
import { computeSchedule } from "../domain/schedule";
import { toClock } from "./PhoneTime";
import { loadWorkspace, saveWorkspace } from "../platform/workspace";

vi.mock("../platform/mobile", () => ({
  mobile: true, vault: { read: vi.fn(), write: vi.fn(() => true), remove: vi.fn(() => true) },
}));

beforeEach(() => { localStorage.clear(); localStorage.setItem(languageKey, "en"); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); });

it("edits an activity, restores it after restart and opens Android sync settings", async () => {
  const view = render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "New plan" }));
  fireEvent.click(screen.getByRole("button", { name: "Add activity" }));
  fireEvent.change(screen.getByLabelText("Activity name"), { target: { value: "Walk" } });
  expect(screen.queryByLabelText("Minutes")).toBeNull();
  for (const n of [30, 60, 120, 150]) {
    const button = screen.getByRole("button", {name: String(n)});
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-pressed","true");
  }
  fireEvent.click(screen.getByRole("button", {name:"Custom"}));
  fireEvent.change(screen.getByLabelText("Minutes"), { target: { value: "25" } });
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(loadWorkspace().workspace?.plans.at(-1)?.activities.at(-1)?.lengthMinutes).toBe(25));
  view.unmount();
  render(<App />);
  expect(screen.getByText("Walk")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Walk"));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.keyDown(screen.getByText("Walk"), {key:"ArrowLeft"});
  fireEvent.click(screen.getByRole("button", {name:"Edit"}));
  expect(screen.queryByLabelText("Minutes")).toBeNull();
  expect(screen.getByRole("button", {name:/Custom.*25/})).toHaveAttribute("aria-pressed","true");
  fireEvent.click(screen.getByRole("button", {name:"Done"}));
  fireEvent.click(screen.getByRole("tab", {name:"Settings"}));
  expect(screen.getByRole("button", { name: "History" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Sync" }));
  expect(screen.getByLabelText("Device name")).toHaveValue("Android");
  expect(screen.getByLabelText("Server URL")).toHaveValue("");
  expect(screen.getByRole("button", {name:"Test connection"})).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Server URL"), {target:{value:"   "}});
  expect(screen.getByRole("button", {name:"Test connection"})).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Server URL"), {target:{value:"https://sync.example.com"}});
  expect(screen.getByRole("button", {name:"Test connection"})).toBeEnabled();
  expect(localStorage.getItem("supermemo-plan-sync-url")).toBeNull();
});

it("reveals actions by swiping, confirms deletion and supports undo", () => {
  render(<App />);
  const title = "Breakfast and news";
  const swipe = () => {
    const item = screen.getByText(title);
    fireEvent.touchStart(item, { touches: [{clientX:210,clientY:150}] });
    fireEvent.touchMove(item, { touches: [{clientX:70,clientY:151}] });
    fireEvent.touchEnd(item, { touches: [] });
  };
  expect(screen.queryByRole("button",{name:"Delete"})).toBeNull();
  swipe();
  fireEvent.click(screen.getByRole("button",{name:"Delete"}));
  expect(screen.getByRole("dialog")).toHaveTextContent(title);
  fireEvent.click(screen.getByRole("button",{name:"Cancel"}));
  swipe();
  fireEvent.click(screen.getByRole("button",{name:"Delete"}));
  fireEvent.click(screen.getByRole("button",{name:"Delete"}));
  expect(screen.queryByText(title)).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:"Undo"}));
  expect(screen.getByText(title)).toBeInTheDocument();
});

it("starts the swiped task only on a committed release and celebrates", () => {
  const view = render(<App/>);
  expect(screen.queryByRole("button",{name:"Begin"})).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:"New plan"}));
  fireEvent.click(screen.getByRole("button",{name:"Add activity"}));
  fireEvent.change(screen.getByLabelText("Activity name"),{target:{value:"Second"}});
  fireEvent.click(screen.getByRole("button",{name:"Done"}));
  const first = screen.getByText("New activity");
  function slide(dx: number) {
    fireEvent.touchStart(first, {touches:[{clientX:150,clientY:110}]});
    fireEvent.touchMove(first, {touches:[{clientX:150+dx,clientY:110}]});
  }
  const release = () => fireEvent.touchEnd(first, {touches:[]});
  slide(40); release();
  slide(-100); release();
  slide(170); release();
  slide(105); fireEvent.touchCancel(first);
  slide(105);
  expect(view.container.querySelector(".phone-confetti")).toBeNull();
  expect(first.closest(".task-wrap")).toHaveClass("ready-start");
  release();
  expect(view.container.querySelector(".phone-confetti")).toBeInTheDocument();
  expect(first.closest(".phone-task")).toHaveAttribute("aria-current","time");
  expect(screen.getByText("Started · New activity")).toBeInTheDocument();
});

it("starts only the first of two zero-minute rows sharing 17:04, including a short final swipe", () => {
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(new Date(2026,11,27,17,4,20));
  const plan = {id:"old", name:"Old plan", hours:8, activities:[
    {id:"first",title:"New activity",lengthMinutes:0,rigid:false,start:"17:04"},
    {id:"last",title:"New activity",lengthMinutes:0,rigid:true,start:null},
  ]};
  saveWorkspace({plans:[plan], activeId:plan.id, saved:{}});
  const view = render(<App/>);
  const [first,last] = screen.getAllByText("New activity");
  expect(view.container.querySelector('[aria-current="time"]')).toBeNull();
  fireEvent.touchStart(first,{touches:[{clientX:100,clientY:120}]});
  fireEvent.touchMove(first,{touches:[{clientX:135,clientY:120}]});
  fireEvent.touchEnd(first,{touches:[],changedTouches:[{clientX:152,clientY:120}]});
  expect(first.closest(".phone-task")).toHaveAttribute("aria-current","time");
  expect(last.closest(".phone-task")).not.toHaveAttribute("aria-current");
  expect(view.container.querySelector(".phone-confetti")).toBeInTheDocument();
  const tasks = loadWorkspace().workspace?.plans[0].activities;
  expect(tasks?.[0]).toEqual({...plan.activities[0],lengthMinutes:30});
  expect(tasks?.[1]).toEqual(plan.activities[1]);
  fireEvent.click(screen.getByRole("button",{name:"Undo"}));
  expect(loadWorkspace().workspace?.plans[0].activities).toEqual(plan.activities);
  expect(view.container.querySelector('[aria-current="time"]')).toBeNull();
});

it("confirms the zero-minute correction before starting a cloud task with the new version", async () => {
  const url = "https://phone-start.example";
  const now = new Date(2026,11,27,17,4,20);
  const serverTime = now.toISOString();
  const remote = {...sharedPlan({id:"zero",name:"Cloud day",hours:8,activities:[
    {id:"a",title:"Placeholder",start:"17:04",lengthMinutes:0,rigid:false},
    {id:"b",title:"End",start:null,lengthMinutes:0,rigid:true},
  ]}),version:1,updatedAt:serverTime};
  const plan = planFromServer(remote,JSON.stringify([url,"account"]));
  saveWorkspace({plans:[plan],activeId:plan.id,saved:{}});
  const lease = {deviceId:"phone",epoch:1,expiresAt:Date.now()+60000};
  const idle = {session:null,serverTime,endsAt:null,conflicts:[],currentActivityId:null};
  const api = SyncClient.prototype;
  vi.spyOn(api,"resume").mockImplementation(async function(this:SyncClient) {
    this.accountId="account"; this.device={id:"phone",name:"Android"}; return true;
  });
  vi.spyOn(api,"acquire").mockImplementation(async function(this:SyncClient) {this.lease=lease; return lease;});
  vi.spyOn(api,"snapshot").mockResolvedValue({plans:[remote],lease,execution:idle,cursor:1});
  vi.spyOn(api,"openEvents").mockResolvedValue(vi.fn());
  vi.spyOn(api,"execution").mockResolvedValue(idle);
  const upload = vi.spyOn(api,"sendCommit").mockImplementation(async request => ({
    ...request.plan, version:2,updatedAt:serverTime,
  }));
  const start = vi.spyOn(api,"start").mockImplementation(async body => {
    const session = {id:"session",planId:plan.id,planDate:String(body.planDate),timezone:String(body.timezone),
      version:1,startedAt:serverTime,status:"running" as const};
    const started = beginExecution(upload.mock.calls[0][0].plan, String(body.activityId), session.planDate,session.timezone,now.getTime());
    return {plan:{...started,version:3,updatedAt:serverTime},execution:{...idle,session,currentActivityId:"a"}};
  });
  localStorage.setItem("supermemo-plan-sync-url",url);
  localStorage.setItem("supermemo-plan-sync-username","test");
  render(<App/>);
  await screen.findByText("online");
  const first = screen.getByText("Placeholder");
  fireEvent.touchStart(first,{touches:[{clientX:100,clientY:100}]});
  fireEvent.touchMove(first,{touches:[{clientX:180,clientY:100}]});
  fireEvent.touchEnd(first,{touches:[]});
  await waitFor(() => expect(loadWorkspace().workspace?.plans[0].syncVersion).toBe(3));
  expect(upload).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledWith(expect.objectContaining({baseVersion:2,activityId:"a"}));
  expect(first.closest(".phone-task")).toHaveAttribute("aria-current","time");
  expect(loadWorkspace().workspace?.plans[0].activities.map(row=>row.lengthMinutes)).toEqual([30,0]);
});

it("distinguishes same-name plans in the dropdown and refreshes notification status", () => {
  const api = {status:vi.fn(()=>"disabled"), exact:()=>false, settings:vi.fn(), schedule:vi.fn()};
  vi.stubGlobal("PlanAlerts",api);
  render(<App/>);
  fireEvent.click(screen.getByRole("button",{name:"New plan"}));
  fireEvent.click(screen.getByRole("button",{name:"Switch plan"}));
  const options = screen.getAllByRole("option");
  expect(options[1]).toHaveAttribute("aria-selected","true");
  expect(options[0]).toHaveTextContent("17 tasks");
  fireEvent.click(options[0]);
  expect(screen.getByText("Breakfast and news")).toBeInTheDocument();
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(api.schedule).toHaveBeenCalled();
  fireEvent.click(screen.getByRole("tab",{name:"Settings"}));
  fireEvent.click(screen.getByText("Not allowed"));
  expect(api.settings).toHaveBeenCalledWith(false);
  api.status.mockReturnValue("enabled");
  fireEvent(window,new Event("alertpermissions"));
  expect(screen.getByText("Allowed")).toBeInTheDocument();
});

it("renders review in a tab, keeps notes between tabs and remembers the language", async () => {
  const view = render(<App />);
  fireEvent.click(screen.getByRole("tab", {name:"Review"}));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.change(screen.getByLabelText("Day summary"), {target:{value:"Notes"}});
  fireEvent.click(screen.getByRole("tab", {name:"Settings"}));
  fireEvent.change(screen.getByLabelText("Language"),{target:{value:"zh"}});
  fireEvent.click(screen.getByRole("tab",{name:"复盘"}));
  expect(screen.getByLabelText("今日总结")).toHaveValue("Notes");
  fireEvent.click(screen.getByRole("button",{name:"保存复盘并结束日程"}));
  await waitFor(() => expect(loadWorkspace().workspace?.plans[0].dayReview?.summary).toBe("Notes"));
  view.unmount();
  render(<App/>);
  expect(screen.getByRole("tab",{name:"日程"})).toHaveAttribute("aria-selected","true");
});

it("splits a midnight span on a fixed day axis and handles midnight/noon on the 12 hour dial", () => {
  const schedule = computeSchedule({id:"p", name:"Night", hours:2,
    activities:[{id:"a",title:"Night",start:"23:00",lengthMinutes:120,rigid:false}]});
  expect(segments(schedule).map(s=>[s.start,s.length])).toEqual([[82800,3600],[0,3600]]);
  expect(toClock(12,5,0)).toBe("00:05");
  expect(toClock(12,5,1)).toBe("12:05");
  expect(toClock(6,30,1)).toBe("18:30");
});

it("schedules only upcoming transitions across midnight and uses the cloud session clock", () => {
  const plan = {id:"p", name:"Night", hours:2, activities:[
    {id:"a",title:"First",start:"23:30",lengthMinutes:60,rigid:false},
    {id:"b",title:"Second",start:null,lengthMinutes:60,rigid:false},
  ]};
  const now = new Date(2026, 8, 4, 0, 1);
  expect(notificationItems(plan,now)).toEqual([
    {title:"Second", at:new Date(2026,8,4,0,30).getTime(), end:new Date(2026,8,4,1,30).getTime(), time:"00:30 – 01:30"},
  ]);
  expect(notificationItems({...plan,terminated:true},now)).toEqual([]);
  const session = {id:"s",planId:"p",planDate:"2026-09-03",timezone:"UTC",startedAt:"2026-09-03T23:30:00Z",status:"running" as const,version:1};
  const cloudNow = new Date("2026-09-03T23:40:00Z");
  expect(notificationItems(plan,cloudNow,session,1000)[0].at).toBe(Date.parse("2026-09-04T00:30:00Z")-1000);
  expect(notificationItems(plan,cloudNow,{...session,status:"completed"})).toEqual([]);
});

it("saves only the refresh token in the scoped Android vault and removes it on logout", async () => {
  const response = (refreshToken: string) => ({ status: 200, json: async () =>
    ({ accessToken: "access", refreshToken, accountId: "account", device: { id: "phone", name: "Android" } }) });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response("first")).mockResolvedValueOnce(response("new"))
    .mockResolvedValueOnce(response("unused")));
  const client = new SyncClient("https://sync.example");
  await client.login("test", "test-only", "Android");
  const scope = JSON.stringify([client.baseUrl, "test"]);
  expect(vault!.write).toHaveBeenCalledWith(scope, JSON.stringify({ refreshToken: "first" }));
  vi.mocked(vault!.read).mockReturnValueOnce(JSON.stringify({ refreshToken: "first" }));
  const resumed = new SyncClient(client.baseUrl);
  expect(await resumed.resume("test")).toBe(true);
  expect(vault!.write).toHaveBeenLastCalledWith(scope, JSON.stringify({ refreshToken: "new" }));
  await resumed.logout();
  expect(vault!.remove).toHaveBeenCalledWith(scope);
});
