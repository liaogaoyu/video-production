const { planVideoExport } = require("../server/video-export.cjs");
const { buildDraft } = require("../server/jianying/draft.cjs");
const { writeExportArchive } = require("../server/export-archive.cjs");
const { publicMessage } = require("../server/errors.cjs");
const { presentProject } = require("../server/present.cjs");
const fs = require("node:fs");

function backoff(attempt) {
  const base = Math.min(60000, 1000 * 2 ** Math.min(Math.max(attempt, 1), 6));
  return new Date(Date.now() + base + Math.floor(Math.random() * base * 0.2)).toISOString();
}

function createScheduler({ repos, providers, owner = "worker", db, media, imageConcurrency = 3, timers = { setInterval, clearInterval } }) {
  const imageLimit = Math.max(1, Math.min(20, Math.floor(Number(imageConcurrency)) || 3));
  const images = new Map();
  function settle(job, result) {
    if (result.accounting) job = repos.jobs.commitJob(job, {
      result_json: JSON.stringify({...JSON.parse(job.resultJson || "{}"), ...result.accounting}),
    });
    if (result.outcome === "remote") {
      return repos.jobs.commitJob(job, {
        status: "remote_running",
        remote_task_id: result.remoteTaskId,
        queue_note: result.queueNote || "",
        error_message: "",
        next_run_at: new Date(Date.now() + 3000).toISOString(),
        lease_owner: null,
        lease_until: null,
      });
    }
    if (result.outcome === "succeeded") return repos.jobs.succeedWithMedia(job, result.mediaId);
    if (result.outcome === "download") {
      return repos.jobs.commitJob(job, {
        status: "downloading",
        attempt: 0,
        remote_task_id: result.remoteTaskId || job.remoteTaskId,
        lease_owner: null,
        lease_until: null,
        next_run_at: null,
      });
    }
    if (result.outcome === "pending" || result.outcome === "retry") {
      return repos.jobs.commitJob(job, {
        status: result.outcome === "retry" && job.status === "submitting" ? "queued" : job.status,
        queue_note: result.queueNote || "",
        error_message: publicMessage(result.message || ""),
        next_run_at: backoff(job.attempt),
        lease_owner: null,
        lease_until: null,
      });
    }
    if (result.outcome === "unknown") {
      return repos.jobs.commitJob(job, {
        status: "submit_unknown",
        error_code: "submit_unconfirmed",
        error_message: publicMessage(result.message || "提交待确认"),
        lease_owner: null,
        lease_until: null,
      });
    }
    if (result.outcome === "auth") {
      if (job.accountId && job.provider === "dreamina_global_canvas") db.prepare("UPDATE global_accounts SET authorized=0,error=?,updated_at=? WHERE id=?").run(publicMessage(result.message),new Date().toISOString(),job.accountId);
      else if (job.accountId) db.prepare("UPDATE jimeng_accounts SET authorized=0, permission='denied', message=?, updated_at=? WHERE id=?").run(publicMessage(result.message), new Date().toISOString(), job.accountId);
      return repos.jobs.commitJob(job, {
        status: "auth_expired",
        error_code: "auth_expired",
        error_message: publicMessage(result.message || "授权失效"),
        lease_owner: null,
        lease_until: null,
      });
    }
    if (result.outcome === "download_failed") {
      return repos.jobs.commitJob(job, {
        status: "download_failed",
        error_code: "download_failed",
        error_message: publicMessage(result.message || "下载失败"),
        next_run_at: backoff(job.attempt),
        lease_owner: null,
        lease_until: null,
      });
    }
    return repos.jobs.commitJob(job, {
      status: "failed",
      error_code: "failed",
      error_message: publicMessage(result.message || "生成失败"),
      lease_owner: null,
      lease_until: null,
    });
  }

  async function step(job) {
    const provider = providers[job.provider];
    try {
      if (!provider) throw new Error("未注册的生成渠道");
      if (job.status === "preparing") {
        await provider.prepare(job);
        job = repos.jobs.commitJob(job, { status: "submitting" });
      }
      if (job.status === "submitting") return settle(job, await provider.submit(job));
      if (job.status === "remote_running") return settle(job, await provider.query(job));
      if (job.status === "downloading" || job.status === "download_failed") {
        if (job.attempt > 8) {
          return repos.jobs.commitJob(job, { status: "failed", error_code: "download_failed", error_message: "下载多次失败", lease_owner: null, lease_until: null });
        }
        return settle(job, await provider.download(job));
      }
      return job;
    } catch (error) {
      const unknown = job.status === "submitting" && !job.remoteTaskId;
      return repos.jobs.commitJob(job, {
        status: unknown ? "submit_unknown" : "failed",
        error_code: unknown ? "submit_unconfirmed" : "failed",
        error_message: publicMessage(error.message),
        lease_owner: null,
        lease_until: null,
      });
    }
  }

  async function exportOne() {
    const row = repos.accounts.nextExport();
    if (!row || !media) return;
    let videoTemp;
    async function publishArchive(storageKey, files) {
      const file = media.locate(storageKey);
      await writeExportArchive(file, files);
      if (await media.mirrorLocalFile(storageKey, "application/zip")) {
        await fs.promises.unlink(file).catch(error => console.error(publicMessage(error.message)));
      }
    }
    try {
      const project = presentProject(repos.content.graph(row.project_id));
      const previous = JSON.parse(row.manifest_json || "{}");
      const files = [];
      let packedMedia = [];
      if (row.kind === "asset-images") {
        const plan = previous.plan || require('../server/asset-image-export.cjs').planAssetImageExport(project, db, media);
        if (!plan.files.length) throw new Error("当前项目没有可导出的资产图片");
        const storageKey = `exports/${row.id}.zip`;
        await publishArchive(storageKey, plan.files.map(file=>({name:file.file,sourcePath:media.locate(file.storageKey)})));
        repos.accounts.finishExport(row.id,{status:"succeeded",storageKey,manifest:{imageCount:plan.files.length,missing:plan.missing}});
        return;
      }
      if (row.kind === "videos" || row.kind === "jianying") {
        const plan = previous.plan || planVideoExport(project, db, media);
        if (!plan.clips.length) throw new Error("当前项目没有可导出的已完成分镜视频");
        const paths = new Map();
        for (const clip of plan.clips) {
          let source = media.locate(clip.storageKey);
          if (media.oss?.enabled && !fs.existsSync(source)) {
            videoTemp ||= await fs.promises.mkdtemp(media.locate("export-video-"));
            source = require("node:path").join(videoTemp, clip.mediaId);
            await media.oss.ensureLocal(clip.storageKey, source);
          }
          paths.set(clip.storageKey, source);
        }
        let manifest;
        if (row.kind === "jianying") {
          const draft = buildDraft(plan, clip => paths.get(clip.storageKey));
          files.push(...draft.files); manifest = draft.manifest;
        } else {
          for (const clip of plan.clips) files.push({ name: clip.file, sourcePath: paths.get(clip.storageKey) });
          manifest = { kind: "storydock-video-pack", schemaVersion: 1, missing: plan.missing, clips: plan.clips.map(({storageKey,...clip})=>clip) };
        }
        files.push({ name: "manifest.json", data: Buffer.from(JSON.stringify(manifest, null, 2)) });
        const storageKey = `exports/${row.id}.zip`;
        await publishArchive(storageKey, files);
        repos.accounts.finishExport(row.id, { status: "succeeded", storageKey, manifest });
        return;
      } else {
        files.push({ name: "project.json", data: Buffer.from(JSON.stringify(project, null, 2)) });
        const mediaRows = db.prepare("SELECT * FROM media WHERE project_id=?").all(project.id);
        packedMedia = mediaRows.map(m => ({id:m.id,file:`media/${m.storage_key}`}));
        for (const stored of mediaRows) {
          const name = `media/${stored.storage_key}`;
          const sourcePath = media.locate(stored.storage_key);
          if (fs.existsSync(sourcePath) || !media.oss?.enabled) {
            files.push({ name, sourcePath });
          } else {
            files.push({
              name,
              size: stored.bytes,
              async openStream() {
                const response = await fetch(media.oss.signedUrl(stored.storage_key), {
                  signal: AbortSignal.timeout(15 * 60 * 1000),
                });
                if (!response.ok || !response.body) {
                  await response.body?.cancel();
                  throw new Error(`备份读取 OSS 媒体失败（HTTP ${response.status}）`);
                }
                return response.body;
              },
            });
          }
        }
      }
      const manifest = { kind: row.kind === "videos" ? "storydock-video-pack" : "storydock-backup", schemaVersion: 1, media: packedMedia, missing: previous.missing || [], files: files.map((file) => file.name) };
      files.push({ name: "manifest.json", data: Buffer.from(JSON.stringify(manifest, null, 2)) });
      const storageKey = `exports/${row.id}.zip`;
      await publishArchive(storageKey, files);
      repos.accounts.finishExport(row.id, { status: "succeeded", storageKey, manifest });
    } catch (error) {
      repos.accounts.finishExport(row.id, { status: "failed", errorMessage: publicMessage(error.message), manifest: {} });
    } finally {
      if (videoTemp) await fs.promises.rm(videoTemp, {recursive:true,force:true});
    }
  }

  function launchImage(job) {
    // Extend only the lease, keeping the optimistic job version stable while HTTP waits.
    const timer = timers.setInterval(() => {
      db.prepare("UPDATE jobs SET lease_until=? WHERE id=? AND lease_owner=?")
        .run(new Date(Date.now() + 180000).toISOString(), job.id, owner);
    }, 30000);
    timer.unref();
    const task = step(job).catch(error => console.error(publicMessage(error.message))).finally(() => {
      timers.clearInterval(timer);
      images.delete(job.id);
    });
    images.set(job.id, task);
  }

  async function tick({ backgroundImages = false } = {}) {
    repos.accounts.setRuntime("worker", { ok: true, owner });
    await exportOne();
    do {
      const job = repos.jobs.claimJob(owner, 180000, { excludeImages: backgroundImages && images.size >= imageLimit });
      if (!job) return;
      if (backgroundImages && job.provider === "image") launchImage(job);
      else { await step(job); return; }
    } while (images.size < imageLimit);

  }

  return { tick, step, backoff, drain: () => Promise.allSettled([...images.values()]) };
}

module.exports = { createScheduler, backoff };
