const { planAssetImageExport } = require("./asset-image-export.cjs");
const { planVideoExport } = require("./video-export.cjs");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const Fastify = require("fastify");
const multipart = require("@fastify/multipart");
const { ApiError, publicMessage } = require("./errors.cjs");
const { presentAccount, presentJob, presentProject } = require("./present.cjs");
const { endpointFor } = require("../image-provider.cjs");
const { unzip } = require("./zip.cjs");

const STATIC = new Set(["app.js", "style.css", "web/api.js", "web/global.js", "web/dreamina-web.js"]);

function authorize(password, request) {
  if (!password) return;
  const header = String(request.headers.authorization || "");
  const token = header.startsWith("Bearer ") ? header.slice(7) : String(request.headers["x-storydock-access"] || "");
  const left = Buffer.from(token);
  const right = Buffer.from(password);
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
    throw new ApiError(401, "unauthorized", "需要访问密码");
  }
}

async function readUpload(request) {
  const file = await request.file();
  if (!file) throw new ApiError(400, "file_required", "请上传文件");
  const bytes = await file.toBuffer();
  return { bytes, filename: path.basename(file.filename || "upload") };
}

function sendStatic(reply, file) {
  const type = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".png": "image/png", ".webp": "image/webp", ".svg": "image/svg+xml" };
  reply.type(type[path.extname(file)] || "application/octet-stream").send(fs.readFileSync(file));
}

async function createHttpApp(services) {
  const { repos, media, secrets, paths } = services;
  const app = Fastify({
    logger: false,
    forceCloseConnections: true,
    bodyLimit: 8 * 1024 * 1024,
    genReqId: (request) => String(request.headers["x-request-id"] || crypto.randomUUID()),
  });
  await app.register(multipart, { limits: { fileSize: 500 * 1024 * 1024, files: 5 } });
  app.setErrorHandler((error, request, reply) => {
    if (error.code === "FST_REQ_FILE_TOO_LARGE") {
      reply.code(413).send({ error: { code: "file_too_large", message: "文件超过大小限制", requestId: request.id } });
      return;
    }
    const status = error.status || error.statusCode || 500;
    const code = error.status ? error.code : status === 400 ? "bad_request" : "internal_error";
    const message = status >= 500 ? "服务器内部错误" : publicMessage(error.message || "请求失败");
    reply.code(status).send({ error: { code, message, requestId: request.id } });
  });
  const auth = require("./auth-http.cjs").createAuth(services);
  auth.register(app);
  const commercialSettings=require('./registration.cjs').registerRegistration(app,services);
  app.addHook("onRequest", async (request) => {
    if (!request.url.startsWith("/api/")) return;
    if (require("./replication.cjs").authenticateReplicationWorker(request)) return;
    const endpoint=request.url.split("?")[0];
    if (request.headers['x-doubao-device'] && require('./doubao-local.cjs').authenticateDevice(services,request)) return;
    if (["session","login","logout","registration","register","email/verify","email/resend","password/forgot","password/reset"].some(p=>endpoint==='/api/v1/auth/'+p)) {if(!['GET','HEAD'].includes(request.method))auth.sameOrigin(request);return;}
    if (auth.enabled()) { auth.guard(request); if(!["GET","HEAD"].includes(request.method)) auth.sameOrigin(request); }
    else authorize(paths.accessPassword, request);
  });

  const tenant=require('./tenant.cjs');
  app.addHook('preHandler',(request,reply,done)=>{
    try { tenant.checkRoute(services.db,request); tenant.scope.run({user:request.appUser},done); }
    catch(error){done(error);}
  });
  app.get('/api/v1/admin/settings',async r=>{if(r.appUser?.role!=='admin')throw new ApiError(403,'admin_required','仅限管理员');return commercialSettings.publicSettings();});
  app.put('/api/v1/admin/settings',async r=>{if(r.appUser?.role!=='admin')throw new ApiError(403,'admin_required','仅限管理员');return commercialSettings.save(r.body||{});});
  app.post('/api/v1/admin/settings/test-email',async r=>{if(r.appUser?.role!=='admin')throw new ApiError(403,'admin_required','仅限管理员');const to=String(r.body?.email||'');if(!/^\S+@\S+\.\S+$/.test(to))throw new ApiError(400,'invalid_email','请输入测试邮箱');await commercialSettings.mail(to,'工作台邮件测试','邮件配置测试成功。');return {sent:true};});
  require('./commercial-api.cjs').registerCommercialApi(app,services);
  require('./shot-video-upload.cjs').registerShotVideoUpload(app,services);
  require('./episode-video.cjs').registerEpisodeVideo(app,services);
  require('./batch-production.cjs').registerBatchProduction(app,services);
  require('./replication.cjs').registerReplication(app,services);
  require('./doubao-local.cjs').registerDoubaoLocal(app,services);
  services.subtitleErase.register(app);
  const web=services.web;
  app.addHook("onClose",async()=>{await web.close();});
  app.addHook("onSend",async(request,reply,payload)=>{if(request.url.includes("/dreamina-web/"))reply.header("Cache-Control","no-store");return payload;});
  app.get('/api/v1/dreamina-web/runtime',async()=>web.runtime());
  app.get('/api/v1/dreamina-web/accounts',async()=>({accounts:web.list()}));
  app.post('/api/v1/dreamina-web/accounts',async request=>({account:web.create(request.body||{})}));
  app.patch('/api/v1/dreamina-web/accounts/:id',async request=>({account:web.update(request.params.id,request.body||{})}));
  app.get('/api/v1/dreamina-web/accounts/:id/compliance',async request=>web.compliance(request.params.id,{force:true}));
  app.post('/api/v1/dreamina-web/accounts/:id/compliance',async request=>web.confirmCompliance(request.params.id,request.body||{},request.appUser));
  app.post('/api/v1/dreamina-web/accounts/:id/check',async request=>({account:await web.checked(request.params.id)}));
  app.post('/api/v1/dreamina-web/accounts/:id/login/email',async request=>web.startEmailLogin(request.params.id,request.body||{}));
  app.get('/api/v1/dreamina-web/accounts/:id/login/status',async request=>web.emailLoginStatus(request.params.id));
  app.post('/api/v1/dreamina-web/accounts/:id/login',async request=>web.startLogin(request.params.id));
  app.get('/api/v1/dreamina-web/accounts/:id/login/frame',async request=>web.loginFrame(request.params.id));
  app.post('/api/v1/dreamina-web/accounts/:id/login/input',async request=>web.loginInput(request.params.id,request.body||{}));
  app.post('/api/v1/dreamina-web/accounts/:id/login/finish',async request=>({account:await web.finishLogin(request.params.id)}));
  app.delete('/api/v1/dreamina-web/accounts/:id/login',async request=>web.closeLogin(request.params.id));
  app.post('/api/v1/projects/:id/web-video-jobs',async(request,reply)=>{reply.code(202);return web.batch(request.params.id,request.body||{},String(request.headers['idempotency-key']||''));});
  const global = services.global;
  async function hrefFor(rows) {
    const map = new Map();
    const pending = (rows || []).filter((row) => row?.id && row.storage_key);
    async function take() {
      while (pending.length) {
        const row = pending.pop();
        let href = `/api/v1/media/${row.id}`;
        if (media.oss?.enabled) href = (await media.deliveryUrl(row.storage_key)) || href;
        map.set(row.id, href);
      }
    }
    await Promise.all(Array.from({ length: Math.min(8, pending.length) }, take));
    return (id) => (id && map.get(id)) || (id ? `/api/v1/media/${id}` : "");
  }
  async function shownProject(graph) {
    return presentProject(graph, await hrefFor(graph.mediaRows));
  }
  async function shownJobs(rows) {
    const ids = [...new Set(rows.map((row) => row.media_id || row.mediaId).filter(Boolean))];
    const stored = ids.length
      ? services.db.prepare(`SELECT id, storage_key FROM media WHERE id IN (${ids.map(() => "?").join(",")})`).all(...ids)
      : [];
    const href = await hrefFor(stored);
    return rows.map((row) => presentJob(row, href));
  }
  app.get("/api/v1/dreamina-global/runtime", async () => global.runtime());
  app.get("/api/v1/dreamina-global/accounts", async () => ({accounts:global.listAccounts()}));
  app.post("/api/v1/dreamina-global/accounts", async (request,reply) => {reply.code(201);return {account:global.createAccount(request.body||{})};});
  app.patch("/api/v1/dreamina-global/accounts/:id", async request => ({account:global.updateAccount(request.params.id,request.body||{})}));
  app.post("/api/v1/dreamina-global/accounts/:id/check", async request => ({account:await global.checkAccount(request.params.id)}));
  app.post("/api/v1/dreamina-global/accounts/:id/auth-sessions", async (request,reply) => {reply.code(202);return global.beginAuth(request.params.id);});
  app.get("/api/v1/dreamina-global/auth-sessions/:id", async request => global.getAuth(request.params.id));
  app.get("/api/v1/dreamina-global/models", async request => ({items:await global.models(request.query.accountId,request.query.type)}));
  app.post("/api/v1/projects/:id/global-previews", async (request,reply) => {reply.code(202);return global.createPreview(request.params.id,request.body||{});});
  app.get("/api/v1/global-previews/:id", async request => global.getPreview(request.params.id));
  app.post("/api/v1/global-previews/:id/approve", async (request,reply) => {reply.code(202);return global.approve(request.params.id,request.body||{});});

  app.get("/api/v1/projects", async (request) => ({
    projects: request.query.view === "summary" ? repos.content.projectSummaries() : await Promise.all(repos.content.listProjects().map((row) => shownProject(repos.content.graph(row.id)))),
  }));
  app.post("/api/v1/projects", async (request, reply) => {
    const graph = repos.content.createProject(request.body || {});
    reply.code(201);
    return { project: await shownProject(graph) };
  });
  // Keep only small change markers, never signed media URLs or job payloads.
  const jobSnapshots = new Map();
  function snapshotJobs(projectId) {
    const rows = services.db.prepare(`SELECT j.id,j.updated_at,j.version,j.status,j.queue_note,j.media_id,j.error_message,
      b.updated_at billing_updated,b.status billing_status,b.charged,b.due,b.actual_amount
      FROM jobs j LEFT JOIN job_billing b ON b.job_id=j.id WHERE j.project_id=? ORDER BY j.id`).all(projectId);
    const revision = crypto.createHash("sha256").update(projectId).update(JSON.stringify(rows)).digest("hex");
    if (!jobSnapshots.has(revision)) {
      const markers = new Map(rows.map(row => [row.id, JSON.stringify(row)]));
      jobSnapshots.set(revision, {projectId,markers});
      if (jobSnapshots.size > 32) jobSnapshots.delete(jobSnapshots.keys().next().value);
    }
    return revision;
  }
  const reads = require("./workspace-reads.cjs").workspaceReads({db:services.db,repos,hrefFor});
  app.get("/api/v1/projects/:id/asset-page", r=>reads.assetPage(r.params.id,r.query));
  app.get("/api/v1/projects/:id/asset-detail/:asset", r=>reads.asset(r.params.id,r.params.asset));
  app.post("/api/v1/projects/:id/asset-lookup", r=>reads.workerAssets(r.params.id,r.body||{}));
  app.post("/api/v1/projects/:id/asset-candidates", r=>reads.candidates(r.params.id,r.body||{}));
  app.post("/api/v1/projects/:id/source-jobs", async r=>{
    repos.content.mustProject(r.params.id);
    const ids=Array.isArray(r.body?.ids)?r.body.ids.slice(0,256):[];
    const rows=services.db.prepare("SELECT * FROM jobs WHERE project_id=? AND source_id IN (SELECT value FROM json_each(?)) ORDER BY created_at,id").all(r.params.id,JSON.stringify(ids));
    return {jobs:rows.map(row=>presentJob(row))};
  });
  app.get("/api/v1/projects/:id", async (request) => {
    if (["asset-header","script","batch","episode-index"].includes(request.query.view)) return reads.view(request.params.id,request.query);
    if(request.query.view==="queue-header") {
      const row=repos.content.mustProject(request.params.id);
      const referenceCount=services.db.prepare("SELECT count(*) n FROM project_references WHERE project_id=?").get(row.id).n;
      return {project:{id:row.id,name:row.name,ratio:row.ratio,data:{settings:{ratio:row.ratio},jobs:[],referenceCount}}};
    }
    const storyboard = request.query.view === "storyboard";
    const graph = storyboard ? repos.content.storyboardGraph(request.params.id,request.query.episode) : repos.content.graph(request.params.id);
    const jobsRevision = snapshotJobs(request.params.id);
    if (!storyboard) return {project:await shownProject(graph), jobsRevision};
    const href = await hrefFor(graph.mediaRows);
    const project = presentProject(graph,href);
    const images = new Map(graph.versions.map(v=>[v.asset_id,href(v.media_id)]));
    project.data.assets = project.data.assets.map(a=>({id:a.id,name:a.name,locked:a.locked,
      ...(images.has(a.id) && a.type!=="音色" ? {image:images.get(a.id)} : {})}));
    project.data.episodes.forEach((e,i)=>{e.shotCount=graph.episodes[i].shot_count;});
    delete project.scriptText;
    delete project.synopsis;
    return {project,jobsRevision};
  });
  app.patch("/api/v1/projects/:id", async request => {
    const compact=request.query.view==="summary";
    const result=repos.content.updateProject(request.params.id,request.body||{},compact);
    return {project:compact ? result : await shownProject(result)};
  });
  app.delete("/api/v1/projects/:id", async (request) => repos.content.deleteProject(request.params.id));

  app.post("/api/v1/projects/:id/references", async (request, reply) => {
    const upload = await readUpload(request);
    reply.code(201);
    return repos.content.addProjectReference(request.params.id, upload.bytes);
  });
  app.delete("/api/v1/projects/:id/references/:referenceId", async request => repos.content.deleteProjectReference(request.params.id, request.params.referenceId));

  app.post("/api/v1/projects/:id/assets", async (request, reply) => {
    reply.code(201);
    return repos.content.createAsset({ ...(request.body || {}), projectId: request.params.id });
  });
  app.post("/api/v1/projects/:id/assets/import", async (request) => repos.content.importAssets(request.params.id, request.body || {}));
  app.patch("/api/v1/assets/:id", async (request) => repos.content.updateAsset(request.params.id, request.body || {}));
  app.delete("/api/v1/assets/:id", async (request) => repos.content.deleteAsset(request.params.id));
  app.post("/api/v1/assets/:id/versions", async (request, reply) => {
    const upload = await readUpload(request);
    reply.code(201);
    return repos.content.addVersion(request.params.id, { bytes: upload.bytes, source: "upload" });
  });
  app.post("/api/v1/assets/:id/references", async (request, reply) => {
    const upload = await readUpload(request);
    reply.code(201);
    return repos.content.addReference(request.params.id, upload.bytes);
  });
  app.delete("/api/v1/assets/:id/references/:referenceId", async (request) => repos.content.deleteReference(request.params.id, request.params.referenceId));
  app.put("/api/v1/assets/:id/locked-version", async (request) => repos.content.setLockedVersion(request.params.id, request.body?.versionId || null));

  app.post("/api/v1/projects/:id/episodes",async request=>repos.content.createEpisode(request.params.id,request.body||{}));
  app.patch("/api/v1/projects/:id/episodes/:episodeId",async request=>repos.content.updateEpisode(request.params.id,request.params.episodeId,request.body||{}));
  app.delete("/api/v1/projects/:id/episodes/:episodeId",async request=>repos.content.deleteEpisode(request.params.id,request.params.episodeId));
  app.post("/api/v1/projects/:id/script/import",async request=>repos.content.importScript(request.params.id,request.body||{}));
  app.post("/api/v1/projects/:id/shots/insert",async request=>repos.content.insertShot(request.params.id,request.body||{}));
  app.post("/api/v1/projects/:id/shots", async (request, reply) => {
    reply.code(201);
    return repos.content.createShot({ ...(request.body || {}), projectId: request.params.id });
  });
  app.post("/api/v1/projects/:id/shots/import", async (request) => repos.content.importShots(request.params.id, request.body || {}));
  app.post("/api/v1/projects/:id/shots/delete", async (request) => repos.content.deleteShots(request.params.id, request.body?.ids));
  app.patch("/api/v1/shots/:id", async (request) => repos.content.updateShot(request.params.id, request.body || {}));
  app.delete("/api/v1/shots/:id", async (request) => repos.content.deleteShot(request.params.id));
  app.delete("/api/v1/projects/:id/shots", async (request) => repos.content.deleteAllShots(request.params.id));

  app.post("/api/v1/projects/:id/jobs/batch", async (request, reply) => {
    const result = repos.jobs.createBatch({
      projectId: request.params.id,
      body: request.body || {},
      idempotencyKey: String(request.headers["idempotency-key"] || ""),
    });
    reply.code(202);
    return result;
  });
  app.get("/api/v1/projects/:id/jobs", async (request) => {
    const projectId = request.params.id;
    if (request.query.view === "page") {
      const {rows,...info}=require("./job-page.cjs").jobPage(services.db,projectId,request.query);
      return {...info,jobs:await shownJobs(rows)};
    }
    if (request.query.view === "export-summary") {
      const missing=services.db.prepare(`SELECT s.episode,s.number,s.title FROM shots s WHERE s.project_id=? AND s.deleted_at IS NULL
        AND s.id NOT IN (SELECT source_id FROM jobs WHERE project_id=? AND source_id IS NOT NULL AND kind IN ('shot','video') AND status='succeeded' AND media_id IS NOT NULL)
        ORDER BY s.episode,s.number,s.id`).all(projectId,projectId);
      const total=services.db.prepare("SELECT count(*) n FROM shots WHERE project_id=? AND deleted_at IS NULL").get(projectId).n;
      return {total,missingCount:missing.length,missing:missing.slice(0,6)};
    }
    if (request.query.view !== "changes") return {jobs:await shownJobs(repos.jobs.rawJobs(projectId))};
    const previous = jobSnapshots.get(request.query.since);
    const revision = snapshotJobs(projectId);
    if (revision === request.query.since) return {revision};
    if (previous?.projectId !== projectId) return {revision, reset:true, jobs:await shownJobs(repos.jobs.rawJobs(projectId))};
    const current = jobSnapshots.get(revision).markers;
    const changed = [...current.keys()].filter(id => current.get(id) !== previous.markers.get(id));
    const removed = [...previous.markers.keys()].filter(id => !current.has(id));
    const rows = services.db.prepare("SELECT * FROM jobs WHERE project_id=? AND id IN (SELECT value FROM json_each(?)) ORDER BY created_at,id")
      .all(projectId,JSON.stringify(changed));
    return {revision, jobs:await shownJobs(rows), removed};
  });
  app.post("/api/v1/jobs/:id/retry", async (request, reply) => {
    reply.code(202);
    return { job: (await shownJobs([repos.jobs.retryJob(request.params.id, { confirm: Boolean(request.body?.confirm) })]))[0] };
  });
  app.post("/api/v1/projects/:id/jobs/pause-queued", async request => {
    const batches=services.db.prepare("SELECT DISTINCT batch_id FROM jobs WHERE project_id=? AND status='queued' AND batch_id<>''").all(request.params.id);
    let paused=0;
    for (const batch of batches) paused+=repos.jobs.pauseBatch(batch.batch_id).paused;
    return {paused};
  });
  app.post("/api/v1/batches/:id/pause", async (request) => repos.jobs.pauseBatch(request.params.id));

  app.get("/api/v1/connections/image", async () => repos.accounts.imageConnection());
  app.put("/api/v1/connections/image", async (request) => {
    const body = request.body || {};
    try { if (body.baseUrl) endpointFor(body.baseUrl); }
    catch (error) { throw new ApiError(400, "invalid_field", error.message); }
    const sealed = body.apiKey ? secrets.seal(String(body.apiKey), { accountId: "", purpose: "image-api-key" }) : null;
    const saved = { ...body };
    delete saved.apiKey;
    return repos.accounts.saveImageConnection(saved, sealed);
  });

  app.get("/api/v1/jimeng/accounts", async () => {
    const accounts = repos.accounts.listAccounts().map((account) => {
      const session = repos.accounts.activeAuth(account.id) || null;
      return presentAccount(account, session);
    });
    const pool = repos.accounts.pool();
    return { accounts, pool: { strategy: pool.strategy, remoteTaskLimit: pool.remote_task_limit } };
  });
  app.post("/api/v1/jimeng/accounts", async (request, reply) => {
    reply.code(201);
    return { account: presentAccount(repos.accounts.createAccount(request.body || {})) };
  });
  app.patch("/api/v1/jimeng/accounts/:id", async (request) => ({ account: presentAccount(repos.accounts.updateAccount(request.params.id, request.body || {})) }));
  app.delete("/api/v1/jimeng/accounts/:id", async (request) => repos.accounts.removeAccount(request.params.id));
  app.post("/api/v1/jimeng/accounts/:id/auth-sessions", async (request, reply) => {
    reply.code(202);
    return repos.accounts.createAuthSession(request.params.id);
  });
  app.get("/api/v1/jimeng/auth-sessions/:id", async (request) => repos.accounts.getAuthSession(request.params.id));
  app.post("/api/v1/jimeng/accounts/:id/check", async (request, reply) => {
    reply.code(202);
    return repos.accounts.requestCheck(request.params.id);
  });
  app.put("/api/v1/jimeng/pool", async (request) => repos.accounts.updatePool(request.body || {}));

  app.get("/api/v1/events", async (request, reply) => {
    const stream = String(request.headers.accept || "").includes("text/event-stream");
    const supplied = request.query.after ?? request.headers["last-event-id"];
    const after = supplied !== undefined ? Math.max(0, Number(supplied) || 0)
      : stream ? services.db.prepare("SELECT COALESCE(MAX(seq),0) AS seq FROM job_events").get().seq : 0;
    const events = tenant.filterEvents(services.db,repos.accounts.eventsAfter(after),request.appUser);
    if (!stream) return { events };
    reply.hijack();
    reply.raw.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    reply.raw.write(": connected\n\n");
    let cursor = after, idleTicks = 0;
    for (const event of events) {
      cursor = event.seq;
      reply.raw.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
    }
    const timer = setInterval(() => {
      try{if(auth.enabled())auth.guard(request);}catch{clearInterval(timer);reply.raw.end();return;}
      if (++idleTicks % 15 === 0) reply.raw.write(": keepalive\n\n");
      const fetched=repos.accounts.eventsAfter(cursor);
      if(fetched.length)cursor=fetched[fetched.length-1].seq;
      for (const event of tenant.filterEvents(services.db,fetched,request.appUser)) {
        reply.raw.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
      }
    }, 1000);
    request.raw.on("close", () => clearInterval(timer));
    return reply;
  });

  app.get("/api/v1/system/runtime", async () => {
    const worker = repos.accounts.runtime("worker");
    const cli = repos.accounts.runtime("cli");
    let disk = null;
    try {
      const stats = fs.statfsSync(paths.root);
      disk = { freeBytes: Number(stats.bavail) * Number(stats.bsize), path: paths.root };
    } catch { disk = { path: paths.root }; }
    let sqliteWritable = false;
    try {
      repos.accounts.setRuntime("api", { ok: true });
      sqliteWritable = true;
    } catch { sqliteWritable = false; }
    const alive = worker?.updatedAt && Date.now() - Date.parse(worker.updatedAt) < 15000;
    return {
      api: "ok",
      worker: alive ? "ok" : "down",
      sqliteWritable,
      cli: cli ? { available: Boolean(cli.available), state: cli.state || "", version: cli.version || "", message: cli.message || "" } : { available: false, version: "", message: "后台还没有报告 CLI 状态" },
      disk,
    };
  });

  app.get("/api/v1/media/:id", async (request, reply) => {
    const row = services.db.prepare("SELECT * FROM media WHERE id=?").get(request.params.id);
    if (!row) throw new ApiError(404, "media_not_found", "媒体不存在");
    let disposition;
    if (request.query?.download === "1") {
      const storedName = services.db.prepare("SELECT filename FROM episode_final_videos WHERE media_id=?").get(row.id)?.filename;
      const voiceName = row.mime.startsWith("audio/") ? services.db.prepare(`
        SELECT a.name FROM asset_versions v JOIN assets a ON a.id=v.asset_id
        WHERE v.media_id=? AND a.project_id=? AND a.type='音色' AND a.deleted_at IS NULL
        ORDER BY a.name LIMIT 1
      `).get(row.id, row.project_id)?.name : null;
      const filename = (storedName || (voiceName
        ? voiceName.replace(/[\\/\x00-\x1f\x7f]/g, "_") + path.extname(row.storage_key)
        : path.basename(row.storage_key))).toWellFormed();
      const encoded = encodeURIComponent(filename).replace(/['()*]/g, char => "%" + char.charCodeAt(0).toString(16));
      disposition = `attachment; filename*=UTF-8''${encoded}`;
    }
    reply.header("cache-control", "private, no-store");
    reply.header("vary", "Cookie");
    if ((row.source === "episode-final" || row.mime.startsWith("video/")) && media.oss?.enabled && !fs.existsSync(media.locate(row.storage_key))) {
      return reply.redirect(media.oss.signedUrl(row.storage_key, 3600, {
        method: request.method,
        disposition,
      }), 307);
    }
    const ossUrl = await media.deliveryUrl(row.storage_key, {
      method: request.method,
      mime: row.mime,
      disposition,
    });
    if (ossUrl) return reply.redirect(ossUrl, 307);
    const file = await media.ensureLocal(row.storage_key);
    const stat = await fs.promises.stat(file);
    const range = media.parseRange(request.headers.range, stat.size);
    reply.header("accept-ranges", "bytes");
    reply.header("content-type", row.mime);
    if (disposition) reply.header("content-disposition", disposition);
    if (range?.unsatisfiable) {
      reply.code(416).header("content-range", `bytes */${stat.size}`);
      return reply.send();
    }
    if (range) {
      reply.code(206);
      reply.header("content-range", `bytes ${range.start}-${range.end}/${stat.size}`);
      reply.header("content-length", String(range.end - range.start + 1));
      return reply.send(fs.createReadStream(file, { start: range.start, end: range.end }));
    }
    reply.header("content-length", String(stat.size));
    return reply.send(fs.createReadStream(file));
  });

  app.post("/api/v1/projects/:id/exports", async (request, reply) => {
    const graph = repos.content.graph(request.params.id);
    const project = await shownProject(graph);
    const kind = request.body?.kind || "backup";
    if (!["videos", "backup", "jianying", "asset-images"].includes(kind)) throw new ApiError(400, "invalid_export_kind", "不支持的导出格式");
    if(request.body?.episodeId && ["videos","jianying"].includes(kind)){
      const e=project.data.episodes.find(e=>e.id===request.body.episodeId);
      if(!e)throw new ApiError(404,"episode_missing","分集不存在");
      project.data.shots=project.data.shots.filter(s=>s.episodeId===e.id);project.name+=" · "+e.title;
    }
    const plan = kind === "asset-images" ? planAssetImageExport(project, services.db, media, {allVersions:request.body?.allVersions===true}) : kind === "backup" ? null : planVideoExport(project, services.db, media);
    if(kind === "asset-images" && !plan.files.length)throw new ApiError(409,"no_asset_images","当前项目没有可导出的资产图片");
    if (plan && kind !== "asset-images" && !plan.clips.length) throw new ApiError(409, "no_videos", "当前项目还没有可导出的已完成分镜视频");
    const missing = plan?.missing || [];
    if (kind === "jianying" && missing.length && !request.body?.allowPartial) {
      return reply.code(409).send({ error: { code: "incomplete_videos", message: `还有 ${missing.length} 个分镜没有视频，请生成完成或明确选择仅导出已完成分镜` }, missing });
    }
    const row = repos.accounts.createExport({ projectId: project.id, kind, manifest: { missing, plan } });
    reply.code(202);
    return { exportId: row.id, missing, ...(kind === "asset-images" ? {imageCount:plan.files.length} : {}) };
  });
  app.get("/api/v1/exports/:id", async request => {
    const row=repos.accounts.getExport(request.params.id);
    if(!row)throw new ApiError(404,"not_found","导出记录不存在");
    return {id:row.id,status:row.status,errorMessage:row.error_message||""};
  });
  app.get("/api/v1/exports/:id/download", async (request, reply) => {
    const row = repos.accounts.getExport(request.params.id);
    if (!row || row.status !== "succeeded" || !row.storage_key) throw new ApiError(404, "export_not_ready", "归档还没有完成");
    reply.header("cache-control", "private, no-store");
    const disposition = `attachment; filename="storydock-${row.kind}.zip"`;
    if (media.oss?.enabled && !fs.existsSync(media.locate(row.storage_key))) {
      return reply.redirect(media.oss.signedUrl(row.storage_key, 3600, {
        method: request.method,
        disposition,
      }), 307);
    }
    const ossUrl = await media.deliveryUrl(row.storage_key, {
      method: request.method,
      mime: "application/zip",
      disposition,
    });
    if (ossUrl) return reply.redirect(ossUrl, 307);
    const file = await media.ensureLocal(row.storage_key);
    reply.header("content-type", "application/zip");
    reply.header("content-disposition", disposition);
    return reply.send(fs.createReadStream(file));
  });

  app.post("/api/v1/imports", async (request, reply) => {
    const upload = await readUpload(request);
    const files = unzip(upload.bytes);
    const manifestFile = files.find((file) => file.name === "manifest.json");
    if (!manifestFile) throw new ApiError(400, "invalid_package", "项目包缺少 manifest.json");
    let manifest;
    try { manifest = JSON.parse(manifestFile.data.toString("utf8")); }
    catch { throw new ApiError(400, "invalid_package", "项目包清单无法解析"); }
    if (manifest?.kind === "storydock-backup" && manifest.schemaVersion === 1) {
      const restored = await require("./restore-backup.cjs").restoreBackup(services,manifest,files);
      reply.code(201);return restored;
    }
    if (manifest?.schemaVersion !== 1 || manifest?.kind !== "storydock-project" || !manifest.project?.data) {
      throw new ApiError(400, "invalid_package", "不是受支持的 Storydock 项目包");
    }
    const source = manifest.project;
    const graph = repos.content.createProject({
      name: `${source.name || "未命名项目"}（恢复）`.slice(0, 80),
      assetCommonPrompt: source.assetCommonPrompt || '',
      description: source.description || "",
      style: source.style || "",
      ratio: source.data.settings?.ratio || "16:9",
    });
    const projectId = graph.project.id;
    const missing = [];
    let images = 0;
    let videos = 0;
    const fileFor = (value) => {
      if (typeof value !== "string" || !value.startsWith("storydock-media:")) return null;
      const relative = value.slice("storydock-media:".length);
      if (!relative || relative.includes("..")) throw new ApiError(400, "unsafe_archive", "项目包包含不安全的媒体路径");
      return files.find((file) => file.name === `media/${relative}`) || null;
    };
    for (const asset of source.data.assets || []) {
      const created = repos.content.createAsset({
        projectId,
        name: asset.name,
        type: asset.type,
        description: asset.description || "",
        prompt: asset.prompt || asset.name,
        externalKey: asset.externalKey || "",
      });
      const packed = fileFor(asset.audio || asset.image);
      if (packed) {
        await repos.content.addVersion(created.id, { bytes: packed.data, source: "import" });
        if (asset.locked) {
          const fresh = repos.content.graph(projectId);
          const saved = fresh.assets.find((item) => item.id === created.id);
          const version = fresh.versions.find((item) => item.asset_id === saved.id);
          if (version) repos.content.setLockedVersion(saved.id, version.id);
        }
        images += 1;
      } else if (asset.audio || asset.image) missing.push(String(asset.audio || asset.image));
    }
    for (const shot of source.data.shots || []) {
      repos.content.createShot({
        projectId,
        title: shot.title,
        prompt: shot.prompt,
        episode: shot.episode || 1,
        number: shot.number,
        duration: shot.duration,
        externalKey: shot.externalKey || shot.key || "",
      });
    }
    for (const job of source.data.jobs || []) {
      if (job.submitId) {
        const now = new Date().toISOString();
        services.db.prepare(`INSERT INTO jobs(id,project_id,source_id,kind,status,provider,model,remote_task_id,error_message,config_snapshot,input_snapshot,created_at,updated_at)
          VALUES(?,?,?,'video','submit_unknown','jimeng',?,?,'需要重新授权原来的即梦账号后再查询，不会自动重新提交','{}','{}',?,?)`)
          .run(crypto.randomUUID(), projectId, job.sourceId || job.id, job.model || "", String(job.submitId), now, now);
      }
      const packed = fileFor(job.video);
      if (!packed && job.video) {
        missing.push(String(job.video));
        videos += 0;
      }
    }
    reply.code(201);
    return {
      project: await shownProject(repos.content.graph(projectId)),
      report: {
        projects: 1,
        assets: (source.data.assets || []).length,
        shots: (source.data.shots || []).length,
        images,
        videos,
        missing,
      },
    };
  });

  app.addHook('onSend',async(request,reply,payload)=>{
    if(request.url.startsWith('/api/'))reply.header('Cache-Control','private, no-store');
    if(!request.appUser||typeof payload!=='string'||!String(reply.getHeader('content-type')||'').includes('application/json'))return payload;
    if(!/\/(?:projects|jobs)(?:\/|$)/.test(request.url))return payload;
    let data;try{data=JSON.parse(payload);}catch{return payload;}
    const clean=(value)=>{if(!value||typeof value!=='object')return;if(value.id&&value.sourceId&&value.status){const b=services.db.prepare('SELECT reserved,charged,due,actual_amount,status,snapshot,usage_json FROM job_billing WHERE job_id=?').get(value.id);if(b){const snap=JSON.parse(b.snapshot);value.model=snap.modelName;value.billing={currency:"CNY",reserved:b.reserved,charged:b.charged,due:b.due,actualAmount:b.actual_amount,status:b.status,basis:JSON.parse(b.usage_json||'{}').source||snap.source};}}for(const k of Object.keys(value)){if(request.appUser.role==='user'&&['accountId','submitId','provider'].includes(k))delete value[k];else clean(value[k]);}};
    clean(data);return JSON.stringify(data);
  });
  // Compress the final tenant-filtered JSON on both direct and proxied deployments.
  const gzip = require("node:util").promisify(require("node:zlib").gzip);
  app.addHook("onSend",async (request,reply,payload)=>{
    if (request.method!=="GET" || !["/api/v1/projects/:id","/api/v1/projects/:id/jobs"].includes(request.routeOptions.url) ||
        typeof payload!=="string" || payload.length<2048 || reply.statusCode!==200) return payload;
    reply.header("Vary","Accept-Encoding");
    const encodings=String(request.headers["accept-encoding"]||"").toLowerCase().split(",");
    if (!encodings.some(value=>/^\s*gzip\s*(?:;\s*q=(?:1(?:\.0*)?|0?\.\d*[1-9]\d*))?\s*$/.test(value))) return payload;
    const bytes=await gzip(payload,{level:4});
    reply.header("Content-Encoding","gzip").header("Content-Length",bytes.length);
    return bytes;
  });
  app.get("/*", async (request, reply) => {
    const raw = decodeURIComponent(request.url.split("?")[0]);
    const relative = raw === "/" ? "index.html" : raw.replace(/^\/+/, "");
    if (relative.includes("..") || relative.includes("\\")) throw new ApiError(404, "not_found", "页面不存在");
    const root = path.resolve(paths.staticRoot);
    const reactRoot=path.join(root,"webapp","dist");
    if (relative.startsWith("ui/")) {
      const target=path.resolve(reactRoot,relative.slice(3));
      if(!target.startsWith(reactRoot+path.sep)||!fs.existsSync(target)||!fs.statSync(target).isFile()||!/[.](?:js|css|woff2?|svg)$/.test(target))throw new ApiError(404,"not_found","页面不存在");
      reply.header("Cache-Control","public, max-age=31536000, immutable");
      return sendStatic(reply,target);
    }
    if (relative === "index.html" && process.env.STORYDOCK_WEB_UI === "react") {
      reply.header("Cache-Control","no-store");
      return sendStatic(reply,path.join(reactRoot,"index.html"));
    }
    if (relative === "index.html") {
      const html = fs.readFileSync(path.join(root, "index.html"), "utf8")
        .replace("<script src=\"app.js\"></script>", "<script src=\"web/api.js\"></script><script src=\"web/dreamina-web.js\"></script><script src=\"app.js\"></script>");
      return reply.type("text/html; charset=utf-8").send(html);
    }
    const allowed = STATIC.has(relative) || relative.startsWith("assets/");
    if (!allowed) throw new ApiError(404, "not_found", "页面不存在");
    const file = path.resolve(root, relative);
    if (!file.startsWith(`${root}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      throw new ApiError(404, "not_found", "页面不存在");
    }
    return sendStatic(reply, file);
  });
  return app;
}

module.exports = { createHttpApp };
