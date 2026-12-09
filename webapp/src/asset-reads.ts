import { api } from "./api";
import type { Asset, Project } from "./types";

export type AssetPage = {items:Asset[];page:number;pageSize:number;total:number;totalPages:number;revision?:string};
export async function readAssetPages(projectId:string, params:URLSearchParams) {
  const items:Asset[]=[];
  const query = new URLSearchParams(params);
  query.set("pageSize","200");
  for(let page=1;;page++) {
    query.set("page",String(page));
    const batch=await api<AssetPage>(`projects/${projectId}/asset-page?${query}`);
    items.push(...batch.items);
    if(page>=batch.totalPages) return items;
  }
}
export async function instructionProject(projectId:string,episodeId:string) {
  const [header,assets]=await Promise.all([
    api<{project:Project}>(`projects/${projectId}?view=script&episode=${encodeURIComponent(episodeId)}`),
    readAssetPages(projectId,new URLSearchParams({fields:"instructions"}))
  ]);
  return {...header.project,data:{...header.project.data,assets}};
}
