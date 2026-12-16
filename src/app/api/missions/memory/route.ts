import { guard } from "@/lib/server/guard";
import { projectKey, readMemory, saveMemory } from "@/lib/server/project-memory";

export async function POST(req:Request) {
  const denied=guard(req,{write:true});
  if(denied)return denied;
  const b=await req.json().catch(()=>null);
  if(typeof b?.cwd!=="string")return Response.json({error:"Choose a repository."},{status:400});
  const key=await projectKey(b.cwd).catch(()=>null);
  if(!key)return Response.json({error:"Choose a local Git repository to use project memory."},{status:400});
  if(b.action==="read")return Response.json(await readMemory(key));
  if(b.action!=="save"||typeof b.notes!=="string"||b.notes.length>4000||typeof b.version!=="string")
    return Response.json({error:"Use up to 4,000 characters."},{status:400});
  const result=await saveMemory(key,b.version,b.notes.trim());
  if(!result)return Response.json({error:"Notes changed elsewhere. Reload before saving."},{status:409});
  return Response.json(result);
}
