import limits from './read-limits.json' with {type:'json'};

export const limit=Math.min(limits.concurrentRunViews,globalThis.navigator?.hardwareConcurrency || limits.concurrentRunViews);

// REVIEW-12 #1: a pass takes the requested ids and their waiters when it starts. An id or a waiter added meanwhile stays for the next
// pass, so a waiter settles only on a read that began after its request; an abandoned pass puts everything back.
export function takeReads(runIds,waiters){
  const taken=new Set(runIds),held=[];
  for(const id of taken){runIds.delete(id);held.push([id,waiters.get(id)??[]]);waiters.delete(id);}
  return {taken,
    // REVIEW-13 P1: each waiter learns whether this pass read its Run successfully (`ok(id)`), never only that the pass ended.
    done(ok){for(const [id,list] of held) for(const settle of list) settle(ok(id));},
    restore(){for(const [id,list] of held){runIds.add(id);if(list.length) waiters.set(id,[...list,...waiters.get(id)??[]]);}}};
}

// A bounded status can settle a cancel read, but never replaces the missing task evidence.
export async function readRunDetail(query,runId,step){
  const run=await query('run_view',{runId});
  if(!run?.limited || !step?.unknown) return run;
  const status=await query('run_view',{runId,cancellationOnly:true});
  if(status?.denied) return status;
  return status?.id===runId && status.revision>=step.revision && typeof status.cancelling==='boolean'
    ?{...run,cancelStatus:status}:run;
}

// Shared iterator, no promise per candidate. Recheck the viewport after every await.
export async function readRuns(cache,visible,changed,read,valid,currentEpoch){
  const queue=new Set([...changed,...[...visible].filter(id=>!cache.has(id))]);
  const ids=queue.values();
  async function lane(){
    for(const id of ids){
      if(!valid()) return;
      if(!visible.has(id) && !changed.has(id)) continue;
      // A refusal can arrive while summaries or earlier inspections are pending.
      const inspectionEpoch=currentEpoch();
      const run=await read(id)??{id,phase:'unknown',tasks:[]};
      if(!valid()) return;
      cache.set(id,run.phase==='unknown'?run:{...run,inspectionEpoch});
    }
  }
  await Promise.all(Array.from({length:Math.min(queue.size,limit)},lane));
}
