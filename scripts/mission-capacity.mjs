// Percentages are estimates of a quota window, not token or dollar prices.
export const reserve=10;
export const weights={small:0.5,medium:1,large:2};

// Pace new launches only. Already-running builders keep their work.
export function launchRate(cpu,pressure) {
  if(pressure==="high" || (cpu!=null && cpu>=90))return 0;
  if(pressure!=="normal" || cpu==null || cpu>=75)return 1;
  return 4;
}

export function chooseBuilders(jobs,capacity,defaultBuilder) {
  const remaining=new Map();
  const counts=new Map();
  const selected=[];
  const batch=capacity.batch??1;
  function allocate(job,index,active) {
    const {agent,model}=job.assignment??defaultBuilder;
    const quota=capacity.providers[agent];
    const count=counts.get(agent)??0;
    const available=remaining.get(agent)??quota?.left;
    const unit=quota?.rates?.find(r=>r.model===model)?.cost??5;
    const cost=unit*(weights[job.size]??1);
    if(!active && (selected.length>=batch || (available==null
      ? count>=Math.ceil(batch/2)
      : available-cost<reserve)))return;
    if(available!=null)remaining.set(agent,available-cost);
    if(!active) {
      counts.set(agent,count+1);
      selected.push(index);
    }
  }
  jobs.forEach((job,i)=>{if(job.state==="working")allocate(job,i,true);});
  jobs.forEach((job,i)=>{
    if(job.state==="waiting" && job.depends.every(d=>jobs[d-1].state==="done"))allocate(job,i,false);
  });
  return selected;
}
