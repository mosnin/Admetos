import { productSymbol } from "../../../../packages/site-kit/src/product-mark";
import { Grid2x2 } from "../apollo";

const vendors = import.meta.glob<string>("../../../../company/marks/*.svg",{eager:true,query:"?url",import:"default"});
const platform = new Set(["billing","connections","drive","accounts","events","mcp","cards","admetos","cloud","messaging"]);

export function BrandLogo({ brand,size=20,className="" }:{brand:string;size?:number;className?:string}) {
  const id = brand.toLowerCase();
  const src = platform.has(id) ? import.meta.env.BASE_URL + "brand-mark-96.png" : vendors["../../../../company/marks/"+id+".svg"];
  if (src) return <img src={src} alt="" width={size} height={size} className={"shrink-0 object-contain " + (platform.has(id) ? "rounded-full " : "") + className} style={{width:size,height:size}}/>;
  const mark = productSymbol(id);
  if (!mark) return <span className={"brand-tile "+className} style={{width:size,height:size}} aria-hidden>
    <Grid2x2 size={Math.round(size*.62)}/>
  </span>;
  const [fill,ink,path] = mark;
  return <svg viewBox="0 0 40 40" width={size} height={size} className={className} aria-hidden>
    <rect width="40" height="40" rx="11" fill={fill}/>
    <path transform="translate(8 8)" fill={ink} fillRule="evenodd" d={path}/>
  </svg>;
}
