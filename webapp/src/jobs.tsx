import { money, billingSource } from "./money";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  Alert,
  App,
  Button,
  Card,
  Input,
  Modal,
  Pagination,
  Popconfirm,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from "antd";
import {
  DownloadOutlined,
  ReloadOutlined,
  PauseCircleOutlined,
} from "@ant-design/icons";
import { api, labels, time } from "./api";
import { useWorkspace } from "./context";
import { Action, Blank, Thumb } from "./common";
import { ProjectExport } from "./project-export";
import type { Job } from "./types";
import {Generation} from './generation';
export function JobsPage() {
  const { project,user } = useWorkspace(),
    projectId = project!.id,
    [kind, setKind] = useState("all"),
    [status, setStatus] = useState("all"),
    [page, setPage] = useState(1),
    [pageSize, setPageSize] = useState(20),
    [query, setQuery] = useState(""),
    [preview, setPreview] = useState<Job | null>(null),
    [exporting, setExporting] = useState(false),
    [regenerate,setRegenerate]=useState<Job|null>(null),
    { message, modal } = App.useApp();
  const [search,setSearch]=useState("");
  const [result,setResult]=useState<{jobs:Job[];page:number;total:number;stats:{all:number;active:number;done:number}}>();
  const [error,setError]=useState("");
  const sequence=useRef(0);
  const listRef=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const timer=setTimeout(()=>{setSearch(query);setPage(1);},250);
    return ()=>clearTimeout(timer);
  },[query]);
  const refreshPage=useCallback(async()=>{
    const version=++sequence.current;
    const params=new URLSearchParams({view:"page",page:String(page),pageSize:String(pageSize),kind,status,q:search});
    try {
      const next=await api<NonNullable<typeof result>>(`projects/${projectId}/jobs?${params}`);
      if(version!==sequence.current)return;
      setResult(next);setError("");
      if(next.page!==page)setPage(next.page);
    } catch(e) {if(version===sequence.current)setError((e as Error).message);}
  },[projectId,page,pageSize,kind,status,search]);
  useEffect(()=>{
    setResult(undefined);
    void refreshPage();
    return ()=>{sequence.current++;};
  },[refreshPage]);
  const active=result?.stats.active;
  useEffect(()=>{
    const poll=()=>{if(!document.hidden)void refreshPage();};
    const timer=setInterval(poll,active?15000:60000);
    document.addEventListener("visibilitychange",poll);
    return ()=>{clearInterval(timer);document.removeEventListener("visibilitychange",poll);};
  },[refreshPage,active]);
  const retry = async (j: Job) => {
    if(user&&j.status==='submit_unknown'){message.warning('原提交结果尚未确认，请联系管理员核对，暂不重新生成');return;}
    if(user&&j.status!=='download_failed'){setRegenerate(j);return;}
    await api("jobs/" + j.id + "/retry", "POST", { confirm: true });
    await refreshPage();
    message.success(
      j.status === "download_failed" ? "已安排重新下载" : "任务已重新提交",
    );
  };
  const exportPack = async (kind: string) => {
    setExporting(true);
    try {
      const r = await api(`projects/${project!.id}/exports`, "POST", { kind });
      if (r.missing?.length)
        message.info(`${r.missing.length} 个分镜还没有视频，将导出已完成部分`);
      for (let i = 0; i < 180; i++) {
        const status = await api("exports/" + r.exportId);
        if (status.status === "succeeded") {
          location.assign(`/api/v1/exports/${r.exportId}/download`);
          message.success("导出完成");
          return;
        }
        if (status.status === "failed")
          throw Error(status.errorMessage || "导出失败");
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      throw Error("归档仍在处理中，请稍后重试下载");
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setExporting(false);
    }
  };
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>生成队列</h1>
          <Typography.Text type="secondary">
            服务器持续执行，关闭页面不影响生成
          </Typography.Text>
        </div>
        <Space>
          <Action icon={<ReloadOutlined />} run={refreshPage}>
            刷新
          </Action>
          <ProjectExport />
          <Button loading={exporting} onClick={() => exportPack("backup")}>
            备份项目
          </Button>
        </Space>
      </div>
      <div className="stats-grid">
        {[
          ["全部任务", result?.stats.all ?? "…"],
          ["已完成", result?.stats.done ?? "…"],
          ["进行中", result?.stats.active ?? "…"],
        ].map(([name, value]) => (
          <Card key={name}>
            <Typography.Text type="secondary">{name}</Typography.Text>
            <div className="stat-value">{value}</div>
          </Card>
        ))}
      </div>
      <div className="toolbar">
        <Space>
          <Input.Search
            placeholder="搜索任务"
            value={query}
            allowClear
            onChange={(e) => { setQuery(e.target.value); }}
          />
          <Select
            value={kind}
            onChange={(value) => { setKind(value); setPage(1); }}
            options={[
              { value: "all", label: "全部类型" },
              { value: "asset", label: "资产图片" },
              { value: "shot", label: "分镜视频" },
            ]}
          />
          <Select
            value={status}
            onChange={(value) => { setStatus(value); setPage(1); }}
            style={{ width: 160 }}
            options={[
              { value: "all", label: "全部状态" },
              ...Object.entries(labels).map(([value, label]) => ({
                value,
                label,
              })),
            ]}
          />
        </Space>
        <Action
          icon={<PauseCircleOutlined />}
          run={async () => {
            await api(`projects/${projectId}/jobs/pause-queued`,"POST",{});
            await refreshPage();
            message.success("已暂停尚未提交的任务");
          }}
        >
          暂停待提交任务
        </Action>
      </div>
      <div className="job-list" ref={listRef}>
        {result?.jobs.map((j) => {
          const failed = [
              "failed",
              "auth_expired",
              "download_failed",
              "submit_unknown",
            ].includes(j.status);
          return (
            <article className="job-card" key={j.id}>
              <div
                className="job-thumb"
                onClick={() => (j.image || j.video ? setPreview(j) : undefined)}
              >
                <Thumb url={j.image || j.video} video={!!j.video} />
              </div>
              <div className="job-body">
                <strong>{j.title || "生成任务"}</strong>
                <p className="muted">
                  {j.model || "Seedance"} ·{" "}
                  {j.kind === "asset" ? "资产图片" : "分镜视频"}
                  {j.queueNote ? " · " + j.queueNote : ""}
                </p>
                {j.billing&&<p className="muted">费用：{j.billing.status==='settled'?`实际 ${money(j.billing.actualAmount)} · 已付 ${money(j.billing.charged)}`:j.billing.status==='refunded'?'已退款':j.billing.status==='due'?`实际 ${money(j.billing.actualAmount)} · 待补 ${money(j.billing.due)}`:`已预扣 ${money(j.billing.reserved)} · 待结算`} · {billingSource(j.billing.basis)}</p>}
                {j.error && <p className="job-error">{j.error}</p>}
                <div className="job-times">
                  <span>提交 {time(j.submittedAt || j.createdAt)}</span>
                  {j.completedAt && <span>完成 {time(j.completedAt)}</span>}
                  {j.failedAt && <span>失败 {time(j.failedAt)}</span>}
                </div>
              </div>
              <div className="job-actions">
                <Tag
                  color={
                    j.status === "done" ? "green" : failed ? "red" : "blue"
                  }
                >
                  {labels[j.status] || j.status}
                </Tag>
                <Space>
                  {j.status==='queued'&&<Popconfirm title="取消此任务并退回预扣费用？" onConfirm={async()=>{await api('jobs/'+j.id+'/cancel','POST',{});await refreshPage();window.dispatchEvent(new Event('billing-changed'));}}><Button>取消任务</Button></Popconfirm>}
                  {failed && (
                    <Action
                      run={async () => {
                        if (
                          !user && j.status === "submit_unknown" &&
                          j.provider !== "dreamina_web_api"
                        ) {
                          modal.confirm({
                            title: "提交结果尚未确认",
                            content:
                              "确认官网未生成后再重新提交，避免重复消耗积分。",
                            onOk: () => retry(j),
                          });
                          return;
                        }
                        await retry(j);
                      }}
                    >
                      {j.status === "download_failed" ? "重试下载" : "重新提交"}
                    </Action>
                  )}
                  {(j.image || j.video) && (
                    <>
                      <Button onClick={() => setPreview(j)}>预览</Button>
                      <Button
                        href={j.image || j.video}
                        download
                        icon={<DownloadOutlined />}
                      />
                    </>
                  )}
                </Space>
              </div>
            </article>
          );
        })}
      </div>
      {result && result.total > 0 && (
        <div className="list-pagination">
          <Pagination current={result.page} pageSize={pageSize} total={result.total}
            showSizeChanger pageSizeOptions={[10, 20, 50, 100]} showQuickJumper
            showTotal={(total, range) => `第 ${range[0]}–${range[1]} 条，共 ${total} 条`}
            onChange={(nextPage, nextSize) => {
              setPage(nextSize === pageSize ? nextPage : 1);
              setPageSize(nextSize);
              listRef.current?.scrollIntoView({ block: "start" });
            }}
          />
        </div>
      )}
      {error && <Alert type="error" message={error} />}
      {!result && !error && <Spin />}
      {result?.total===0 && <Blank text="暂无任务" />}
      {regenerate&&<Generation kind={regenerate.kind==='asset'?'image':'video'} sourceIds={[regenerate.sourceId]} retryJobId={regenerate.id} onClose={()=>{setRegenerate(null);void refreshPage();}}/>}
      <Modal
        title={preview?.title || "预览"}
        open={!!preview}
        onCancel={() => setPreview(null)}
        footer={null}
        width={960}
        destroyOnHidden
      >
        {preview && (
          <Thumb
            url={preview.image || preview.video}
            video={!!preview.video}
            large
          />
        )}
      </Modal>
    </>
  );
}
