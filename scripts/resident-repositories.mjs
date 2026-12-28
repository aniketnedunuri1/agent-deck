// Web-side grants contain public metadata only. A project never becomes
// code-backed because its display name happens to match a repository.
export function repositories(env=process.env) {
  if (env.DECK_HOST_ROUTING!=="1" || !env.DECK_REPOSITORIES) return [];
  const list=JSON.parse(env.DECK_REPOSITORIES);
  if (!Array.isArray(list) || list.length>100 || new Set(list.map(r=>r.id)).size!==list.length)
    throw Error("Check the approved repository list.");
  return list.map(({id,name,branch})=>{
    if (!Number.isSafeInteger(id) || id<1 || !/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(name) ||
        !/^[\w][\w./-]{0,150}$/.test(branch) || branch.includes("..") || branch.endsWith("/") || branch.endsWith(".lock"))
      throw Error("Invalid approved repository.");
    return {id,name,branch};
  });
}
export function approvedRepository(repo,env) {
  const allowed=repositories(env).find(r=>r.id===repo?.id);
  if (!allowed || allowed.name!==repo.name || allowed.branch!==repo.branch)
    throw Error("Repository access changed. Check the connection.");
  return allowed;
}
export function connection(db,folder) {
  const row=db.prepare("SELECT repository,revoked FROM repository_grants WHERE folder=?").get(folder);
  if (row) return {...JSON.parse(row.repository),revoked:!!row.revoked};
}
export function repositoryFor(db,folder) {
  const repo=connection(db,folder);
  if (!repo) return;
  if (repo.revoked) throw Error("Repository disconnected. Unfinished work is retained.");
  return approvedRepository(repo);
}
