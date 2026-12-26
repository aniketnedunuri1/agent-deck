// Run with Node 24 or newer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { turnSignal } from "../src/lib/server/turn-signal.ts";
import { displayState, hasUnreadReply } from "../src/lib/client.ts";

const event = type => ({ type:"event_msg", payload:{type}, timestamp:"2026-12-15T15:00:00Z" });
const call = {type:"response_item",payload:{type:"function_call",name:"request_user_input_async",call_id:"1"}};
const result = output => ({type:"response_item",payload:{type:"function_call_output",call_id:"1",output}});

test("an async acknowledgement is not a user response", () => {
  const pending = [event("task_started"), call, result('{"accepted":true}')];
  assert.equal(turnSignal("codex",pending).attention,"input");
  assert.deepEqual(turnSignal("codex",[...pending,result('{"answer":"ok"}')]),{});
  assert.deepEqual(turnSignal("codex",[...pending,{type:"response_item",payload:{type:"message",role:"user"}}]),{});
  assert.deepEqual(turnSignal("codex",[...pending,event("turn_aborted")]),{});
});

test("only a recent completed turn gets a check", () => {
  const idle = {status:"waiting", live:true,...turnSignal("codex",[call,event("task_complete")])};
  assert.equal(displayState(idle,idle.finishedAt+29999),"done");
  assert.equal(displayState(idle,idle.finishedAt+30000),"waiting");
  assert.equal(displayState({...idle,status:"running"},idle.finishedAt+1),"running");
  assert.equal(turnSignal("codex",[event("task_failed")]).attention,"error");
  assert.deepEqual(turnSignal("codex",[event("task_failed"),event("task_started")]),{});
});

test("Claude approval requests clear on reply and API errors are separate", () => {
  const ask = {type:"assistant",message:{content:[{type:"tool_use", name:"AskUserQuestion"}]}};
  assert.equal(turnSignal("claude",[ask]).attention,"input");
  assert.deepEqual(turnSignal("claude",[ask,{type:"user"}]),{});
  assert.equal(turnSignal("claude",[{type:"assistant",isApiErrorMessage:true}]).attention,"error");
  assert.deepEqual(turnSignal("claude",[{type:"assistant",message:{content:[{type:"text",text:"Ready?"}]}}]),{});
  assert.equal(displayState({status:"stopped",live:true,attention:"input"},0),"stopped");
});

test("a live reply stays unread until opened and a follow-up reopens it", () => {
  const session = {status:"waiting",live:true,...turnSignal("codex",[event("task_complete")])};
  assert.equal(displayState(session,session.finishedAt + 86400000), "waiting");
  assert.equal(hasUnreadReply(session), true);
  assert.equal(hasUnreadReply(session, session.finishedAt), false);
  assert.equal(hasUnreadReply({...session,finishedAt:session.finishedAt+1}, session.finishedAt), true);
  for (const change of [{live:false}, {status:"running"}, {status:"stopped"}, {attention:"input"}, {attention:"error"}, {finishedAt:undefined}]) {
    assert.equal(hasUnreadReply({...session,...change}), false);
  }
});
