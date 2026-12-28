// Server operator only. Never expose enrollment or reconciliation via HTTP.
import { dashboard, enrollMac, grantMacProject, revokeMac, holds, reconcileWrite } from "./residents.mjs";
import { closeSync, openSync, writeFileSync } from "node:fs";
import { isAbsolute } from "node:path";

const [action,key,...ids]=process.argv.slice(2);
if (action==="projects") {
  for (const {name,projectId} of dashboard().projects) console.log(projectId,name);
} else if (action==="enroll" && isAbsolute(key || "")) {
  // Use a new credential file under the private queue directory.
  const {dataDir}=await import("./residents.mjs");
  if (key!==dataDir+"/mac-token") throw Error("Use "+dataDir+"/mac-token");
  const file=openSync(key,"wx",0o600);
  try {
    const {device,token}=enrollMac(ids);
    writeFileSync(file,token);
    console.log(device);
  } finally { closeSync(file); }
} else if (action==="grant" && key && ids.length===1) grantMacProject(key,ids[0]);
else if (action==="revoke" && key) revokeMac(key);
else if (action==="holds") console.table(holds());
else if (action==="confirm-stopped-and-reviewed" && key && ids.length===1) reconcileWrite(key,ids[0]);
else throw Error("Use projects, enroll ABSOLUTE_TOKEN_FILE PROJECT_ID..., grant DEVICE PROJECT_ID, revoke DEVICE, holds, or confirm-stopped-and-reviewed TURN ATTEMPT.");
