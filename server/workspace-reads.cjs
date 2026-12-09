const { ApiError } = require("./errors.cjs");
const { presentProject } = require("./present.cjs");

function pageNumber(value, fallback, max = Number.MAX_SAFE_INTEGER) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? Math.min(max, number) : fallback;
}

function workspaceReads({ db, repos, hrefFor }) {
  const live = "a.project_id=? AND a.deleted_at IS NULL";
  const selected = "LEFT JOIN asset_versions v ON v.id=a.selected_version_id AND v.asset_id=a.id";
  const order = " ORDER BY a.created_at DESC,a.id";
  function page(id, q) {
    const clauses = [live];
    const args = [id];
    if (q.type && q.type !== "all") { clauses.push("a.type=?"); args.push(q.type); }
    if (q.q && q.fields==="mention") { clauses.push("instr(lower(a.name),lower(?))"); args.push(q.q); }
    else if (q.q) { clauses.push("(instr(a.name,?) OR instr(a.description,?))"); args.push(q.q,q.q); }
    if (q.status === "ready") clauses.push("a.selected_version_id IS NOT NULL");
    if (q.status === "locked") clauses.push("a.locked_version_id IS NOT NULL");
    if (q.status === "missing") clauses.push("a.selected_version_id IS NULL");
    if (q.status === "unfixed") clauses.push("a.selected_version_id IS NOT NULL AND a.locked_version_id IS NULL");
    if (q.missing === "1") clauses.push("a.type!='音色' AND a.selected_version_id IS NULL");
    const where = clauses.join(" AND ");
    const total = db.prepare("SELECT count(*) n FROM assets a WHERE "+where).get(...args).n;
    const size = pageNumber(q.pageSize,24,q.fields === "selection" || q.fields === "instructions" ? 200 : 96);
    const totalPages = Math.max(1,Math.ceil(total/size));
    const current = Math.min(pageNumber(q.page,1),totalPages);
    const from = " FROM assets a "+selected+" WHERE "+where+order+" LIMIT ? OFFSET ?";
    const params = [...args,size,(current-1)*size];
    let fields = "a.id,a.type,a.selected_version_id selectedVersionId";
    if (q.fields === "mention") fields="a.id,a.name";
    else if (q.fields === "instructions") fields = "a.name,a.type,a.external_key externalKey,a.description,a.locked_version_id IS NOT NULL locked";
    else if (q.fields === "names") fields += ",a.name";
    else if (q.fields !== "selection") fields += ",a.name,substr(COALESCE(NULLIF(a.description,''),a.prompt),1,200) description,a.locked_version_id IS NOT NULL locked,v.media_id mediaId";
    return {items:db.prepare("SELECT "+fields+from).all(...params),total,page:current,pageSize:size,totalPages};
  }
  async function assetPage(id,q) {
    repos.content.mustProject(id);
    const result = page(id,q);
    result.revision = require("node:crypto").createHash("sha256").update(JSON.stringify(result)).digest("hex");
    if (q.since === result.revision) return {revision:result.revision};
    const mediaIds = result.items.map(a=>a.mediaId).filter(Boolean);
    if (mediaIds.length) {
      const href = await hrefFor(db.prepare("SELECT id,storage_key FROM media WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(mediaIds)));
      for (const row of result.items) if (row.mediaId) row[row.type==="音色" ? "audio" : "image"] = row.type==="音色" ? "/api/v1/media/"+row.mediaId : href(row.mediaId);
    }
    return result;
  }
  function workerAssets(id,input) {
    repos.content.mustProject(id);
    const arr = v => JSON.stringify(Array.isArray(v) ? v.slice(0,256) : []);
    const matches = ["a.id IN (SELECT value FROM json_each(?))","a.external_key IN (SELECT value FROM json_each(?))","a.name IN (SELECT value FROM json_each(?))"];
    const args = [id,arr(input.ids),arr(input.keys),arr(input.names)];
    if (input.mentions) { matches.push("instr(?,'@'||a.name)>0"); args.push(String(input.mentions).slice(0,20000)); }
    const rows = db.prepare("SELECT a.id,a.type,a.name,a.external_key externalKey,a.prompt,a.description,a.locked_version_id IS NOT NULL locked,a.selected_version_id selectedVersionId,v.media_id mediaId FROM assets a "+selected+" WHERE "+live+" AND ("+matches.join(" OR ")+")"+order).all(...args);
    return {assets:rows.map(a=>({...a,versions:a.mediaId?[{id:a.selectedVersionId,mediaId:a.mediaId}]:[]}))};
  }
  function candidates(id,spec) {
    repos.content.mustProject(id);
    const name = String(spec.name||"").slice(0,80);
    const segment = new Intl.Segmenter("zh",{granularity:"word"});
    const words = value => Array.from(segment.segment(value)).filter(s=>s.isWordLike && s.segment.length>1).map(s=>s.segment);
    const terms = [...new Set([name,...words(name),...words(String(spec.prompt||"").slice(0,130))])].filter(Boolean).slice(0,20);
    const rows = db.prepare(`SELECT a.id,a.name,a.type,substr(a.description,1,260) description,substr(COALESCE(NULLIF(v.prompt,''),a.prompt),1,550) prompt,a.selected_version_id versionId,
      (SELECT COALESCE(sum(CASE WHEN instr(a.name,t.value)>0 THEN 6 ELSE 1 END),0) FROM json_each(?) t
       WHERE instr(a.name,t.value)>0 OR instr(a.description,t.value)>0 OR instr(a.prompt,t.value)>0) score
      FROM assets a JOIN asset_versions v ON v.id=a.selected_version_id AND v.asset_id=a.id AND v.media_id IS NOT NULL
      WHERE ${live} AND a.type=? AND a.locked_version_id=v.id AND score>0 ORDER BY (a.name=?) DESC,score DESC,a.created_at DESC,a.id LIMIT 5`).all(JSON.stringify(terms),id,spec.type,name);
    return {assets:rows};
  }
  async function view(id,q) {
    const p = repos.content.mustProject(id);
    const project = {id,name:p.name,ratio:p.ratio,revision:p.revision,data:{settings:{ratio:p.ratio},episodes:[],assets:[],jobs:[],shots:[]}};
    const data = project.data;
    if (q.view === "asset-header") {
      project.assetCommonPrompt = p.asset_common_prompt || "";
      const refs = db.prepare("SELECT r.id,r.media_id mediaId,m.storage_key FROM project_references r JOIN media m ON m.id=r.media_id WHERE r.project_id=? ORDER BY r.position").all(id);
      const href = await hrefFor(refs.map(r=>({id:r.mediaId,storage_key:r.storage_key})));
      data.projectReferences = refs.map(({id,mediaId})=>({id,mediaId,url:href(mediaId)}));
      data.assetCounts = db.prepare("SELECT type,count(*) total,count(locked_version_id) locked,count(selected_version_id) ready FROM assets WHERE project_id=? AND deleted_at IS NULL GROUP BY type").all(id);
    } else {
      data.episodes=db.prepare("SELECT id,number,title FROM episodes WHERE project_id=? ORDER BY number,id").all(id);
      const ep=data.episodes.find(e=>e.id===q.episode) || data.episodes[0];
      if (q.view==="script") {
        Object.assign(project,{style:p.style,description:p.description,synopsis:p.script_text});
        if(ep) Object.assign(ep,db.prepare("SELECT external_key key,revision,status,summary,body FROM episodes WHERE project_id=? AND id=?").get(id,ep.id));
      } else if (q.view==="batch") {
        data.shots=db.prepare(`SELECT s.id,s.episode_id episodeId,EXISTS (SELECT 1 FROM jobs j WHERE j.project_id=s.project_id AND j.source_id=s.id AND j.kind IN ('shot','video') AND j.status='succeeded' AND j.media_id IS NOT NULL) complete FROM shots s WHERE s.project_id=? AND s.deleted_at IS NULL`).all(id);
      } else if (q.episode && ep?.id===q.episode) {
        data.shots=db.prepare("SELECT id,episode_id episodeId,external_key externalKey FROM shots WHERE project_id=? AND episode_id=? AND deleted_at IS NULL").all(id,ep.id);
      }
    }
    return {project};
  }
  async function asset(id,assetId) {
    const project = repos.content.mustProject(id);
    const a=db.prepare("SELECT * FROM assets a WHERE "+live+" AND a.id=?").get(id,assetId);
    if (!a) throw new ApiError(404,"asset_missing","资产不存在");
    const versions=db.prepare("SELECT * FROM asset_versions WHERE asset_id=? ORDER BY created_at,id").all(assetId);
    const references=db.prepare("SELECT * FROM asset_references WHERE asset_id=? ORDER BY position,id").all(assetId);
    const mediaRows=db.prepare("SELECT id,storage_key,sha256 FROM media WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify([...versions,...references].map(r=>r.media_id)));
    return {asset:presentProject({project,assets:[a],versions,references,mediaRows,shots:[],jobs:[],shotRefs:[]},await hrefFor(mediaRows)).data.assets[0]};
  }
  return {view,assetPage,asset,workerAssets,candidates};
}
module.exports={workspaceReads};
