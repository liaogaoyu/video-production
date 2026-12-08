const { ApiError } = require("./errors.cjs");

// Resolve retry chains before applying the page boundary so a retry never appears
// as a second task, even when it was submitted much later than its original.
function jobPage(db, projectId, query) {
  const size = Number(query.pageSize ?? 20);
  const requested = Number(query.page ?? 1);
  if (![10,20,50,100].includes(size) || !Number.isSafeInteger(requested) || requested < 1)
    throw new ApiError(400,"invalid_page","任务分页参数无效");
  const rows = db.prepare(`SELECT id,status,kind, json_extract(result_json,'$.resubmittedJobId') next,
    CASE WHEN ?<>'' THEN instr(coalesce(json_extract(input_snapshot,'$.title'),''),?) ELSE 1 END matches
    FROM jobs WHERE project_id=? ORDER BY created_at DESC,id`).all(query.q||"",query.q||"",projectId);
  const byId = new Map(rows.map(row=>[row.id,row]));
  const replacements = new Set(rows.map(row=>row.next).filter(Boolean));
  const matches = [];
  const stats = {all:rows.length,done:0,active:0};
  const active = new Set(["queued","preparing","submitting","remote_running","downloading"]);
  for (const row of rows) {
    if (row.status==="succeeded") stats.done++;
    if (active.has(row.status)) stats.active++;
    if (replacements.has(row.id) || !row.matches) continue;
    const kind=["video","shot"].includes(row.kind) ? "shot" : "asset";
    if (query.kind && query.kind!=="all" && query.kind!==kind) continue;
    let latest=row;
    const seen=new Set();
    while (byId.has(latest.next) && !seen.has(latest.id)) {
      seen.add(latest.id);
      latest=byId.get(latest.next);
    }
    const status=latest.status==="succeeded" ? "done" : latest.status;
    if (!query.status || query.status==="all" || query.status===status) matches.push({root:row.id,id:latest.id});
  }
  const page=Math.min(requested,Math.max(1,Math.ceil(matches.length/size)));
  const items=matches.slice((page-1)*size,page*size);
  const details=db.prepare("SELECT * FROM jobs WHERE project_id=? AND id IN (SELECT value FROM json_each(?))")
    .all(projectId,JSON.stringify(items.map(i=>i.id)));
  const detailsById=new Map(details.map(row=>[row.id,row]));
  const title=db.prepare("SELECT json_extract(input_snapshot,'$.title') title FROM jobs WHERE id=?");
  return {page,total:matches.length,stats,rows:items.map(i=>{
    const row=detailsById.get(i.id);
    if(i.root!==i.id && !JSON.parse(row.input_snapshot||'{}').title)
      return {...row,input_snapshot:JSON.stringify({title:title.get(i.root)?.title})};
    return row;
  })};
}
module.exports={jobPage};
