import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { guard } from "@/lib/server/guard";
import { validCrew } from "@/lib/mission-agents";

const dir=path.join(os.homedir(),"Library","Application Support","Agent Deck");
const file=path.join(dir,"mission-agents.json");
export async function GET(req:Request) {
  const denied=guard(req,{write:true});
  if(denied)return denied;
  const crew=await fs.readFile(file,"utf8").then(JSON.parse).catch(()=>null);
  return Response.json({crew:validCrew(crew)?crew:null},{headers:{"Cache-Control":"no-store"}});
}

export async function POST(req:Request) {
  const denied=guard(req,{write:true});
  if(denied)return denied;
  const crew=await req.json().catch(()=>null);
  if(!validCrew(crew))return Response.json({error:"Check agent and model names."},{status:400});
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  const temp=file+"."+randomUUID();
  await fs.writeFile(temp,JSON.stringify(crew),{flag:"wx",mode:0o600});
  await fs.rename(temp,file);
  return Response.json({crew});
}
