import limits from './read-limits.json' with {type:'json'};

export const limit=Math.min(limits.concurrentRunViews,globalThis.navigator?.hardwareConcurrency || limits.concurrentRunViews);

// Shared iterator, no promise per candidate. Recheck the viewport after every await.
export async function readRuns(cache,visible,changed,read,valid){
  const queue=new Set([...changed,...[...visible].filter(id=>!cache.has(id))]);
  const ids=queue.values();
  async function lane(){
    for(const id of ids){
      if(!valid()) return;
      if(!visible.has(id) && !changed.has(id)) continue;
      const run=await read(id);
      if(!valid()) return;
      cache.set(id,run??{id,phase:'unknown',tasks:[]});
    }
  }
  await Promise.all(Array.from({length:Math.min(queue.size,limit)},lane));
}
