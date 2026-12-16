import "server-only";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const root=path.join(os.homedir(),"Library","Application Support","Agent Deck","memory-v1");
const hash=(value:string)=>createHash("sha256").update(value).digest("hex");

// Worktrees share Git's common directory. Resolve relative output against git -C.
export async function projectKey(folder:string) {
  const cwd=folder.trim().replace(/^~(?=$|\/)/,os.homedir());
  if(!path.isAbsolute(cwd)) throw Error("Choose a Git repository.");
  const {stdout}=await promisify(execFile)("git",["-C",cwd,"rev-parse","--git-common-dir"],{timeout:5000});
  return hash(await fs.realpath(path.resolve(await fs.realpath(cwd),stdout.trim())));
}

export async function readMemory(key:string) {
  const notes=await fs.readFile(path.join(root,key+".txt"),"utf8").catch(e=>{
    if(e.code==="ENOENT")return "";
    throw e;
  });
  return {notes,version:hash(key+"\n"+notes)};
}

export async function saveMemory(key:string,version:string,notes:string) {
  await fs.mkdir(root,{recursive:true,mode:0o700});
  const file=path.join(root,key+".txt");
  const lock=file+".lock";
  try {await fs.mkdir(lock);}
  catch(e) {if((e as NodeJS.ErrnoException).code==="EEXIST")return null;throw e;}
  const tmp=file+"."+randomUUID();
  try {
    if((await readMemory(key)).version!==version)return null;
    if(notes) {
      await fs.writeFile(tmp,notes,{flag:"wx",mode:0o600});
      await fs.rename(tmp,file);
    } else await fs.rm(file,{force:true});
    return await readMemory(key);
  } finally {
    await fs.rm(tmp,{force:true});
    await fs.rmdir(lock);
  }
}
