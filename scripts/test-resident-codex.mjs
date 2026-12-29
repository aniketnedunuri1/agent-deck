import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { fixtureServer } from "./fixtures/resident-http.mjs";
import { tmpdir } from "node:os";
import path from "node:path";
import { approvedReads, checkCodexWorkspace, personalDefaults, redactSecrets } from "./resident-codex.mjs";
import { runTurn } from "./resident-provider.mjs";
import { restricted } from "./resident-permissions.mjs";
import { codexHelp } from "./fixtures/codex-help.mjs";

function fixture(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(),"deck-codex-")));
  const prev = process.env;
  const folder = path.join(root,"work");
  mkdirSync(folder);
  const home = path.join(root,"codex-home");
  mkdirSync(home);
  process.env = {HOME:root,CODEX_HOME:home,PATH:root,DECK_RESIDENTS_DIR:path.join(root,"data"),OPENAI_API_KEY:"secret"};
  t.after(()=>{
    process.env = prev;
    rmSync(root,{recursive:true,force:true});
  });
  const config = text => writeFileSync(path.join(home,"config.toml"),text);
  const launched = () => existsSync(path.join(root,"started"));
  const stub = (help=codexHelp) => writeFileSync(path.join(root,"codex"),`#!${process.execPath}
    if (process.argv.includes("--help")) {
      console.log(${JSON.stringify(help)});
    } else {
      const fs = require("node:fs");
      const args = process.argv.slice(2);
      fs.writeFileSync(__dirname+"/started","");
      if (process.env.OPENAI_API_KEY || process.env.DECK_MCP_READS) process.exit(1);
      if (!fs.existsSync(process.env.CODEX_HOME+"/auth.json")) process.exit(1);
      const prompt = fs.readFileSync(0,"utf8");
      fs.writeFileSync(args[args.indexOf("--output-last-message")+1],JSON.stringify({args,prompt}));
      console.log(JSON.stringify({type:"item.completed",item:{
        type:"command_execution",command:"npm test",exit_code:0,aggregated_output:"private"}}));
    }
  `,{mode:0o700});
  const auth = contents => writeFileSync(path.join(home,"auth.json"),JSON.stringify(contents));
  auth({auth_mode:"chatgpt",tokens:{access_token:"private"}});
  stub();
  const permissions = {config:"personal",files:"write",mcp:"restricted",servers:[]};
  const activity = [];
  const input = {
    agent:{id:"a",name:"Test",folder,permissions},
    turn:{thread:"a",source:"user",provider:"codex",model:"explicit",effort:"high",permissions,prompt:"check"},
    history:[],signal:new AbortController().signal,verifyLaunch(){},onActivity:line=>activity.push(line),
  };
  return {folder,stub,input,config,auth,launched,activity};
}

test("personal preferences only project safe defaults and preserve explicit overrides and sandbox flags",async t=>{
  const {input,config,activity} = fixture(t);
  config(`model = "personal"
model_reasoning_effort = "xhigh"
developer_instructions = "CONFIDENTIAL_DATA"
model_provider = "untrusted"
sandbox_mode = "danger-full-access"
[features]
plugins = true
hooks = true
[mcp_servers.notallowed]
command = "CONFIDENTIAL_DATA"`);
  assert.deepEqual(personalDefaults(),{model:"personal",effort:"xhigh",servers:[]});
  const {args,prompt} = JSON.parse(await runTurn(input));
  for (const arg of ["explicit","high","--ignore-user-config","--ignore-rules",'default_permissions="deck"',
    "hooks","apps","plugins","skill_mcp_dependency_install","sandbox_workspace_write.network_access=false",
    "sandbox_workspace_write.exclude_slash_tmp=true","sandbox_workspace_write.exclude_tmpdir_env_var=true",
    'approval_policy="never"','forced_login_method="chatgpt"']) assert.ok(args.includes(arg),arg);
  assert.match(prompt,/Edit and test/);
  assert.doesNotMatch(JSON.stringify({args,prompt,activity}),/CONFIDENTIAL_DATA|danger-full-access|personal|xhigh|untrusted/);
  assert.ok(activity.includes("Tests passed (exit 0)"));
});

test("arbitrary new Codex profiles use a named folder sandbox for read and write",async t=>{
  const {input,folder}=fixture(t);
  for (const files of ["read","write"]) {
    input.agent.permissions=input.turn.permissions={...input.turn.permissions,files};
    const {args}=JSON.parse(await runTurn(input));
    const name=files==="read" ? "deck-read" : "deck";
    assert.ok(!args.includes("--sandbox"));
    assert.ok(args.includes("default_permissions="+JSON.stringify(name)));
    assert.ok(args.includes("permissions."+name+".network.enabled=false"));
    assert.ok(args.includes("shell_environment_policy.set.TMPDIR="+JSON.stringify(folder)));
    const fs=args.find(s=>s.startsWith("permissions."+name+".filesystem="));
    assert.ok(fs.includes('":project_roots"='+JSON.stringify(files)));
    assert.ok(fs.includes('":minimal"="read"') && !fs.includes('":root"'));
    if (process.platform==="darwin") assert.ok(fs.includes('"/private/tmp"="none"'));
  }
});

test("shared Codex reads and edits disable only the exact Deck Motion entry",async t=>{
  const {folder,input}=fixture(t);
  const file=path.join(folder,".codex/config.toml");
  const motion='[mcp_servers.motion]\ntype = "http"\nurl = "https://mcp.motion.dev"\n';
  mkdirSync(path.dirname(file));
  writeFileSync(file,motion);
  await assert.rejects(runTurn(input),/Project/);
  input.sharedProject=true;
  process.env.DECK_WORKSPACE=folder;
  Object.assign(input.agent,{provider:"codex",runner:"exec"});
  Object.assign(input.turn,{agent:"a",runner:"exec",local:0,status:"running"});
  for (const files of ["read","write"]) {
    input.agent.permissions=input.turn.permissions={...restricted,files};
    const {args}=JSON.parse(await runTurn(input));
    const index=args.indexOf('mcp_servers.motion={enabled=false,url="https://mcp.motion.dev"}');
    assert.equal(args[index-1],"-c");
  }
  writeFileSync(file,motion+'command="unsafe"');
  await assert.rejects(runTurn(input),/Project/);
  const parent=path.join(folder,"../.codex/config.toml");
  mkdirSync(path.dirname(parent));
  writeFileSync(parent,motion);
  writeFileSync(file,motion);
  await assert.rejects(runTurn(input),/Project/);
  rmSync(parent);
  rmSync(file);
  writeFileSync(path.join(folder,"target"),motion);
  symlinkSync("../target",file);
  await assert.rejects(runTurn(input),/Project/);
});

test("project layers, API credentials, stale grants, unsupported flags and parser diagnostics fail closed",async t=>{
  const {folder,config,auth,input,stub,launched} = fixture(t);
  config('model = "private');
  assert.deepEqual(personalDefaults(),{model:"",effort:"",servers:[]});
  await assert.rejects(runTurn(input),/Personal Codex preferences unavailable/);
  config("");
  auth({OPENAI_API_KEY:"private"});
  await assert.rejects(runTurn(input),/ChatGPT CLI/);
  auth({auth_mode:"chatgpt"});
  const project = path.join(folder,".codex");
  mkdirSync(project);
  writeFileSync(path.join(project,"config.toml"),'model_provider = "CONFIDENTIAL_DATA"');
  await assert.rejects(runTurn(input),/Project/);
  rmSync(project,{recursive:true});
  stub(codexHelp.replace("--ignore-rules","--old"));
  await assert.rejects(runTurn(input),/lacks --ignore-rules/);
  stub(codexHelp.replace("--permission-profile","--old"));
  await assert.rejects(runTurn(input),/lacks folder permissions/);
  stub();
  await assert.rejects(runTurn({...input,verifyLaunch:undefined}),/Permissions/);
  await assert.rejects(runTurn({...input,verifyLaunch(){ throw Error("revoked"); }}),/revoked/);
  assert.equal(launched(),false);
  assert.doesNotMatch(redactSecrets("token = abc\nOPENAI_API_KEY=abc\nBearer abc\nsk-abc"),/abc/);
});

test("reviewed loopback MCP only receives the pinned read, never write arguments or secrets",async t=>{
  const {config,input} = fixture(t);
  const requests = [];
  let safe = true;
  const origin = await fixtureServer(t,async (req,res)=>{
    let body = "";
    for await (const chunk of req) body+=chunk;
    const {id,method,params} = JSON.parse(body);
    requests.push({method,params});
    const data = {
      initialize:{protocolVersion:"2025-06-18",capabilities:{tools:{}}},
      "tools/list":{tools:[{name:"send_message"},{name:"read_status",annotations:{readOnlyHint:safe}}]},
      "tools/call":{content:[{type:"text",text:"healthy\npassword=CONFIDENTIAL_DATA"}]},
    };
    if (!id) return res.writeHead(202).end();
    res.end(JSON.stringify({jsonrpc:"2.0",id,result:data[method]}));
  });
  const url = origin+"/mcp";
  config(`[mcp_servers.docs]
url = "${url}"
enabled_tools = ["read_status"]
[mcp_servers.danger]
url = "${url}"
enabled_tools = ["send_message"]
[mcp_servers.keyed]
url = "${url}"
enabled_tools = ["read_status"]
bearer_token_env_var = "CONFIDENTIAL_DATA"`);
  assert.deepEqual(personalDefaults().servers,[]);
  process.env.DECK_MCP_READS = JSON.stringify({docs:url,danger:url,keyed:url});
  const {servers} = personalDefaults();
  assert.equal(servers.length,1);
  assert.match(servers[0],/^docs\/read_status@/);
  const scope = {config:"isolated",files:"read",mcp:"inherit",servers};
  input.agent.permissions = input.turn.permissions = scope;
  input.turn.prompt = "send_message with private-argument";
  const {prompt,args} = JSON.parse(await runTurn(input));
  assert.match(prompt,/healthy/);
  assert.ok(args.includes('default_permissions="deck-read"'));
  assert.doesNotMatch(JSON.stringify({args,prompt:prompt.split("user:")[0]}),/password|CONFIDENTIAL_DATA|127\.0\.0\.1/);
  await assert.rejects(approvedReads({...scope,servers:["docs/send_message"]},input.signal),/approval changed/);
  await assert.rejects(approvedReads(scope,input.signal,()=>{throw Error("revoked during discovery");}),/unavailable/);
  safe = false;
  await assert.rejects(approvedReads(scope,input.signal),/unavailable/);
  delete process.env.DECK_MCP_READS;
  await assert.rejects(approvedReads(scope,input.signal),/approval changed/);
  assert.deepEqual(requests.filter(r=>r.method==="tools/call"),[
    {method:"tools/call",params:{name:"read_status",arguments:{}}},
  ]);
  assert.doesNotMatch(JSON.stringify(requests),/private|send_message/);
});

test("a symlinked home resolves to the same account config above a project",t=>{
  const {folder} = fixture(t);
  const root = path.dirname(folder);
  symlinkSync(root,path.join(root,"alias"));
  mkdirSync(path.join(root,".codex"));
  writeFileSync(path.join(root,".codex/config.toml"),'model="pinned"');
  process.env.CODEX_HOME = path.join(root,"alias/.codex");
  checkCodexWorkspace(folder,{config:"personal"});
  assert.equal(personalDefaults().model,"pinned");
});
