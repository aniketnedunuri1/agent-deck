// Optional offline integration check. Never pull an image, mount an actual
// project, use a real provider, or forward the host environment to a container.
import { sandboxArgs } from "./agent-runner.mjs";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
const root=realpathSync(mkdtempSync(join(tmpdir(),"sandbox-")));
try {
  const docker=process.argv[2] ?? "/usr/bin/docker";
  const id=execFileSync(docker,["image","inspect","node:24-bookworm","--format","{{.Id}}"],{encoding:"utf8"}).trim();
  const folder=join(root,randomUUID(),"files"),scratch=join(root,"reply");
  mkdirSync(folder,{recursive:true});mkdirSync(scratch);
  for (const name of ["cache","credential","other-task"]) writeFileSync(join(root,name),"denied");
  writeFileSync(join(folder,"visible"),"approved");
  const probe=`
    const fs=require("fs");
    if (fs.readFileSync("visible","utf8")!=="approved") throw Error("missing file");
    for (const file of ["cache","credential","other-task"]) {
      if (fs.existsSync(${JSON.stringify(root)}+"/"+file)) throw Error("unexpected mount");
    }
    if (process.env.DECK_APP_KEY || fs.existsSync("/var/run/docker.sock")) throw Error("unexpected authority");
    fs.writeFileSync("change","ok");
  `;
  const args=sandboxArgs("claude",["-e",probe],folder,join(scratch,"reply"),{CLAUDE_CODE_OAUTH_TOKEN:"fixture"},false,id,"none");
  args[args.indexOf("--entrypoint")+1]="node";
  execFileSync(docker,args,{stdio:"inherit",env:{PATH:"/usr/bin:/bin",HOME:root,DOCKER_HOST:process.env.DOCKER_HOST,CLAUDE_CODE_OAUTH_TOKEN:"synthetic"}});
  console.log("Offline task sandbox isolated sibling workspace, cache and credentials.");
} finally { rmSync(root,{recursive:true,force:true}); }
