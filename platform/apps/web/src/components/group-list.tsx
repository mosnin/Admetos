import { Loading, Skeleton } from "../apollo";

export function GroupSkeleton({rows=3,title=true,label="Loading"}:{rows?:number;title?:boolean;label?:string}) {
  return <Loading label={label}>
    <div className="loading-list">
      {title && <Skeleton width="40%" height={17}/>}
      {Array.from({length:rows},(_,i)=><Skeleton key={i} height={38} radius={8}/>)}
    </div>
  </Loading>;
}
