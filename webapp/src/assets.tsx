import { AssetImageExport } from "./asset-image-export";
import {ProjectStyle} from './project-style';
import { useEffect, useRef, useState } from "react";
import {
  App,
  Button,
  Card,
  Checkbox,
  Drawer,
  Form,
  Image,
  Input,
  Modal,
  Pagination,
  Popconfirm,
  Select,
  Segmented,
  Space,
  Tag,
  Typography,
  Upload,
} from "antd";
import { readAssetPages, type AssetPage } from "./asset-reads";
import {
  PlusOutlined,
  ImportOutlined,
  LockOutlined,
  UnlockOutlined,
  DeleteOutlined,
  SettingOutlined,
  UploadOutlined,
  PlayCircleOutlined,
} from "@ant-design/icons";
import { api, upload } from "./api";
import { useWorkspace } from "./context";
import { Action, Blank, FileUpload, Thumb } from "./common";
import { Importer } from "./importer";
import { Generation } from "./generation";
import { ProjectReferences } from "./project-references";
import type { Asset } from "./types";
const audioAccept = ".wav,.mp3,audio/wav,audio/mpeg";

function VoicePreview({ url }: { url?: string }) {
  return url ? <audio aria-label="试听音色" controls preload="none" src={url} style={{ width: "100%" }} />
    : <Blank text="待上传音频" />;
}

export function AssetsPage() {
  const { project, refreshProject } = useWorkspace(),
    [asset, setAsset] = useState<Asset>(),
    [assetPaging,setListing] = useState<AssetPage>({items:[],page:1,pageSize:24,total:0,totalPages:1}),
    [query, setQuery] = useState(""),
    [type, setType] = useState("all"),
    [status, setStatus] = useState("all"),
    [selected, setSelected] = useState<string[]>([]),
    [editor, setEditor] = useState<string | null | undefined>(),
    [drawerOpen, setDrawerOpen] = useState(false),
    [commonOpen, setCommonOpen] = useState(false),
    [importing, setImporting] = useState(false),
    [generating, setGenerating] = useState<string[] | null>(null),
    [form] = Form.useForm(),
    [pendingReferences, setPendingReferences] = useState<{uid: string; file: File}[]>([]),
    [creationMode, setCreationMode] = useState<"generate" | "upload" | "voice">("generate"),
    [localFile, setLocalFile] = useState<File | null>(null),
    [saving, setSaving] = useState(false),
    [page, setPage] = useState(1),
    [pageSize, setPageSize] = useState(24),
    gridTopRef = useRef<HTMLDivElement>(null),
    { message, modal } = App.useApp();
  const counts = project!.data.assetCounts || [];
  const assetCount = counts.reduce((sum,r)=>sum+r.total,0);
  const pagedAssets = assetPaging.items;
  const known = useRef(new Map<string,Asset>());
  const readDetail = (id:string)=>api<{asset:Asset}>(`projects/${project!.id}/asset-detail/${id}`);
  useEffect(()=>{
    let live=true;
    if (editor && drawerOpen) readDetail(editor).then(r=>{if(live)setAsset(r.asset);}).catch(e=>{if(live)message.error(e.message);});
    return ()=>{live=false;};
  },[editor,drawerOpen,project]);
  useEffect(()=>{
    let live=true, busy=false, revision="";
    const params = new URLSearchParams({q:query,type,status,page:String(page),pageSize:String(pageSize)});
    const load=async()=>{
      if(busy || !live || document.hidden)return;
      busy=true;
      try {
        params.set("since",revision);
        const result=await api<AssetPage>(`projects/${project!.id}/asset-page?${params}`);
        if(!live || !result.items)return;
        revision=result.revision || "";
        for(const a of result.items)known.current.set(a.id,a);
        setListing(result);
        if(result.page!==page)setPage(result.page);
      } catch(e){if(live)message.error((e as Error).message);} finally {busy=false;}
    };
    const initial=setTimeout(load,100), timer=setInterval(load,30000);
    document.addEventListener("visibilitychange",load);
    return ()=>{live=false;clearTimeout(initial);clearInterval(timer);document.removeEventListener("visibilitychange",load);};
  },[project,page,pageSize,type,status,query]);
  async function selectFiltered(missing:boolean) {
    try {
      const rows=await readAssetPages(project!.id,new URLSearchParams({q:query,type,status,missing:missing?"1":"0",fields:"selection"}));
      for(const a of rows) known.current.set(a.id,a);
      setSelected(ids=>[...new Set([...(missing?[]:ids),...rows.map(a=>a.id)])]);
    } catch(e){message.error((e as Error).message);}
  }
  const isVoice = asset ? asset.type === "音色" : creationMode === "voice";
  const selectedImages = selected.filter((id) => known.current.has(id) && known.current.get(id)?.type !== "音色");
  const edit = async (a?: Asset, mode: "generate" | "upload" | "voice" = "generate") => {
    try { if(a) a=(await readDetail(a.id)).asset; } catch(e){message.error((e as Error).message);return;}
    setAsset(a);
    setCreationMode(mode);
    setLocalFile(null);
    setPendingReferences([]);
    setEditor(a?.id || null);
    setDrawerOpen(true);
    form.setFieldsValue(
      a || { name: "", type: mode === "voice" ? "音色" : "角色", description: "", prompt: "" },
    );
  };
  const pagedIds = pagedAssets.map((a) => a.id);
  const allPageSelected = pagedAssets.length > 0 && pagedIds.every((id) => selected.includes(id));
  const somePageSelected = pagedIds.some((id) => selected.includes(id)) && !allPageSelected;
  const lock = async (a: Asset, value: boolean) => {
    if (value && !a.selectedVersionId) throw Error("请先上传或生成素材");
    await api(`assets/${a.id}/locked-version`, "PUT", {
      versionId: value ? a.selectedVersionId : null,
    });
  };
  const save = async (v: any) => {
    if (!asset && creationMode !== "generate" && !localFile) {
      message.error(isVoice ? "请先选择 WAV 或 MP3 音色文件" : "请先选择要上传的资产图片"); return;
    }
    setSaving(true);
    try {
      const saved = await api(
        editor ? "assets/" + editor : `projects/${project!.id}/assets`,
        editor ? "PATCH" : "POST",
        { ...v, ...(!asset && creationMode === "upload" ? {prompt: "", description: ""} : {}), ...(asset ? { revision: asset.revision } : {}) },
      );
      const assetId = editor || saved.id;
      if (localFile || pendingReferences.length) {
        // Keep the created asset ID so an upload retry never creates a duplicate.
        setEditor(assetId);
        await refreshProject();
        if (localFile) {
          await upload(`assets/${assetId}/versions`, localFile);
          setLocalFile(null);
        }
        for (const reference of pendingReferences) {
          await upload(`assets/${assetId}/references`, reference.file);
          setPendingReferences((items) => items.filter((item) => item.uid !== reference.uid));
        }
      }
      await refreshProject();
      if (!editor) setPage(1);
      setDrawerOpen(false);
      message.success(pendingReferences.length ? "资产及生图参考图已保存" : "资产已保存");
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>资产库</h1>
          <Typography.Text type="secondary">
            {assetCount} 个资产 · {counts.reduce((sum,r)=>sum+r.locked,0)}{" "}
            个已固定
          </Typography.Text>
        </div>

      </div>
      <button className="asset-project-settings" onClick={() => setCommonOpen(true)}>
        <span className="asset-settings-icon"><SettingOutlined /></span>
        <span className="asset-settings-copy"><strong>项目公共设置</strong><span>统一资产的风格与参考图，应用于后续生图</span></span>
        <span className="asset-settings-summary">{project!.assetCommonPrompt ? "已设置公共风格" : "未设置公共风格"} · {project!.data.projectReferences?.length || 0} 张参考图</span>
        <span className="asset-settings-link">设置 →</span>
      </button>
      <section className="asset-workbench" aria-label="资产列表操作">
        <div className="asset-toolbar-row">
          <Segmented aria-label="资产分类" value={type} onChange={(v) => { setType(String(v)); setPage(1); }}
            options={["all", "角色", "场景", "道具", "音色"].map((v) => ({value: v,
              label: `${v === "all" ? "全部" : v} ${v === "all" ? assetCount : counts.find(r=>r.type===v)?.total || 0}`,
            }))} />
          <Space wrap>
            <AssetImageExport />
            <Button icon={<ImportOutlined />} onClick={() => setImporting(true)}>导入资产</Button>
            <Button icon={<UploadOutlined />} onClick={() => edit(undefined, "upload")}>上传资产</Button>
            <Button icon={<UploadOutlined />} onClick={() => edit(undefined, "voice")}>上传音色</Button>
            <Button icon={<PlusOutlined />} onClick={() => edit()}>新建资产</Button>
          </Space>
        </div>
        <div className="asset-toolbar-row asset-search-row">
          <Input.Search aria-label="搜索资产" placeholder="搜索资产名称或描述" allowClear value={query}
            onChange={(e) => { setQuery(e.target.value); setPage(1); }} className="asset-search" />
          <Select aria-label="资产状态" value={status} onChange={(v) => { setStatus(v); setPage(1); }} style={{minWidth: 128}}
            options={[
              {value: "all", label: "全部状态"}, {value: "missing", label: "待生成"},
              {value: "unfixed", label: "待固定"}, {value: "locked", label: "已固定"},
            ]} />
          <Typography.Text type="secondary" className="asset-results-count">
            {assetPaging.total
              ? `共 ${assetPaging.total} 个资产 · 第 ${assetPaging.page}/${assetPaging.totalPages} 页`
              : "显示 0 个资产"}
          </Typography.Text>
        </div>
        <div className={"asset-selection-row" + (selected.length ? " has-selection" : "")}>
          <Space wrap size={12}>
            <Checkbox aria-label="选择当前页全部资产" disabled={!pagedAssets.length}
              checked={allPageSelected}
              indeterminate={somePageSelected}
              onChange={(e) => setSelected((ids) => e.target.checked
                ? [...new Set([...ids, ...pagedIds])]
                : ids.filter((id) => !pagedIds.includes(id)))}>
              {assetPaging.totalPages > 1 ? "全选本页" : "全选当前结果"}
            </Checkbox>
            {assetPaging.totalPages > 1 && (
              <Button type="link" size="small"
                onClick={() => void selectFiltered(false)}>
                全选筛选结果 ({assetPaging.total})
              </Button>
            )}
            <Button type="link" size="small" disabled={!assetPaging.total}
              onClick={() => void selectFiltered(true)}>选择待生成</Button>
            {selected.length > 0 && <>
              <span className="asset-selection-count">已选 {selected.length} 项</span>
              <Button type="text" size="small" onClick={() => setSelected([])}>取消选择</Button>
            </>}
          </Space>
          <Space wrap>
            {selected.length > 0 && <>
              <Action icon={<LockOutlined />} run={async () => {
                const targets = selected.map(id=>known.current.get(id)!);
                if (targets.some((a) => !a.selectedVersionId)) throw Error("所选资产中有未上传或生成素材的资产");
                for (const a of targets) await lock(a, true);
                await refreshProject();
              }}>批量固定</Action>
              <Button type="text" danger icon={<DeleteOutlined />} onClick={() => modal.confirm({
                title: `删除所选 ${selected.length} 个资产？`,
                onOk: async () => {
                  for (const a of selected) await api("assets/" + a, "DELETE");
                  setSelected([]); await refreshProject();
                },
              })}>删除</Button>
            </>}
            <Button type="primary" icon={<PlayCircleOutlined />} disabled={!selectedImages.length}
              onClick={() => setGenerating(selectedImages)}>{selectedImages.length ? `生成所选 ${selectedImages.length} 项` : "选择资产后生成"}</Button>
          </Space>
        </div>
      </section>
      <Drawer title="项目公共设置" open={commonOpen} onClose={() => setCommonOpen(false)} width={680}>
        <Typography.Paragraph type="secondary">设置统一的美术风格与参考图，后续生成时自动带入。已提交任务保持不变。</Typography.Paragraph>
        <ProjectStyle />
        <ProjectReferences />
      </Drawer>
      <div ref={gridTopRef} className="asset-grid asset-library-grid">
        {pagedAssets.map((a) => (
          <Card
            key={a.id}
            className={
              "asset-card " + (selected.includes(a.id) ? "is-selected" : "")
            }
            styles={{ body: { padding: 16 } }}
            cover={
              <div className="asset-cover">
                <div
                  onClick={() => edit(a)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => e.key === "Enter" && edit(a)}
                >
                  {a.type === "音色" ? <Blank text="参考音色" /> : <Thumb url={a.image} />}
                </div>
                <Checkbox
                  aria-label={`选择资产 ${a.name}`}
                  className="asset-check"
                  checked={selected.includes(a.id)}
                  onChange={(e) =>
                    setSelected((ids) =>
                      e.target.checked
                        ? [...ids, a.id]
                        : ids.filter((i) => i !== a.id),
                    )
                  }
                />
                <Tag
                  className="asset-state"
                  icon={a.locked ? <LockOutlined /> : undefined}
                  color={a.locked ? "blue" : undefined}
                >
                  {a.locked ? "已固定" : (a.image || a.audio) ? "待固定" : a.type === "音色" ? "待上传" : "待生成"}
                </Tag>
              </div>
            }
          >
            <div className="card-title">
              <strong onClick={() => edit(a)}>{a.name}</strong>
              <Tag>{a.type}</Tag>
            </div>
            <p className="asset-description">{a.description || a.prompt}</p>
            {a.audio && <VoicePreview url={a.audio} />}
            <Space wrap size={6} className="asset-card-actions">
              {a.type !== "音色" && <Button size="small" icon={<PlayCircleOutlined />} onClick={() => setGenerating([a.id])}>生成</Button>}
              <Button size="small" onClick={() => edit(a)}>
                编辑
              </Button>
              <FileUpload url={`assets/${a.id}/versions`} onDone={refreshProject}
                label="上传" accept={a.type === "音色" ? audioAccept : undefined} disabled={a.locked} />
              {a.audio && <Button size="small" href={a.audio + "?download=1"}>下载音频</Button>}
              {(a.image || a.audio) && (
                <Action
                  size="small"
                  run={async () => {
                    await lock(a, !a.locked);
                    await refreshProject();
                  }}
                >
                  {a.locked ? "解除固定" : "固定版本"}
                </Action>
              )}
            </Space>
          </Card>
        ))}
      </div>
      {assetPaging.total > 0 && (
        <div className="list-pagination">
          <Pagination
            current={assetPaging.page}
            pageSize={assetPaging.pageSize}
            total={assetPaging.total}
            showSizeChanger
            pageSizeOptions={[12, 24, 48, 96]}
            showQuickJumper
            showTotal={(total, range) => `第 ${range[0]}-${range[1]} 项，共 ${total} 项`}
            onChange={(nextPage, nextSize) => {
              if (nextSize && nextSize !== pageSize) {
                setPageSize(nextSize);
                setPage(1);
              } else {
                setPage(nextPage);
              }
              gridTopRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
          />
        </div>
      )}
      {!assetPaging.total && (
        <Blank
          text={
            assetCount
              ? "没有符合条件的资产"
              : "暂无资产，导入清单或新建资产"
          }
        />
      )}
      <Drawer
        title={asset?.name || (isVoice ? "上传音色" : "新建资产")}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        afterOpenChange={(open) => {
          if (!open) setEditor(undefined);
        }}
        width={720}
        extra={
          <Action
            disabled={!asset}
            danger
            run={async () => {
              await api("assets/" + asset!.id, "DELETE");
              setDrawerOpen(false);
              await refreshProject();
            }}
          >
            删除
          </Action>
        }
        destroyOnHidden
      >
        {!asset && !isVoice && <div className="asset-creation-mode spaced">
          <Typography.Paragraph strong>选择创建方式</Typography.Paragraph>
          <Segmented block value={creationMode} aria-label="资产创建方式"
            disabled={saving} options={[{value: "generate", label: "AI 生成"}, {value: "upload", label: "上传图片"}]}
            onChange={(value) => {setCreationMode(value as "generate" | "upload"); setLocalFile(null); setPendingReferences([]);}} />
          <Typography.Paragraph type="secondary" style={{marginTop: 10, marginBottom: 0}}>
            {creationMode === "upload" ? "上传已有图片，保存后直接作为资产使用。" : "填写提示词，可添加参考图，再生成资产图片。"}
          </Typography.Paragraph>
        </div>}
        {!asset && creationMode !== "generate" && <div className="spaced">
          <Upload.Dragger accept={isVoice ? audioAccept : "image/png,image/jpeg,image/webp"} maxCount={1}
            disabled={saving} fileList={localFile ? [{uid: "local-image", name: localFile.name, status: "done"}] : []}
            beforeUpload={(file) => {
              if (isVoice && (!/\.(wav|mp3)$/i.test(file.name) || file.size > 15_000_000)) {
                message.error("请选择 15 MB 以内的 WAV 或 MP3"); return Upload.LIST_IGNORE;
              }
              if (!isVoice && !["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
                message.error("请选择 PNG、JPG 或 WebP 图片"); return Upload.LIST_IGNORE;
              }
              setLocalFile(file);
              if (!form.getFieldValue("name")) form.setFieldValue("name", file.name.replace(/\.[^.]+$/, "").slice(0,80));
              return false;
            }} onRemove={() => {setLocalFile(null); return true;}}>
            <p><UploadOutlined style={{fontSize: 26, color: "#3366ff"}} /></p>
            <p>{isVoice ? "点击或拖入参考音频" : "点击或拖入资产图片"}</p>
            <Typography.Text type="secondary">{isVoice ? "WAV / MP3，最大 15 MB。固定版本后，在分镜中用 @资产名引用，由 Seedance API 作为参考音频提交。" : "PNG / JPG / WebP，可直接作为资产使用，无需生成"}</Typography.Text>
          </Upload.Dragger>
        </div>}
        {asset && (
          <>
            <div className="asset-preview">
              {isVoice ? <VoicePreview url={asset.audio} /> : <Thumb url={asset.image} large />}
            </div>
            <div className="version-strip">
              {asset.versions.map((v, index) => (
                <Button
                  key={v.id}
                  className={
                    "version-item " +
                    (v.id === asset.selectedVersionId ? "active" : "")
                  }
                  disabled={asset.locked}
                  onClick={async () => {
                    try {
                      await api("assets/" + asset.id, "PATCH", {
                        revision: asset.revision,
                        selectedVersionId: v.id,
                      });
                      await refreshProject();
                    } catch (e) {
                      message.error((e as Error).message);
                    }
                  }}
                >
                  {isVoice ? `音频版本 ${index + 1}` : <img src={v.image} alt="图片版本" />}
                </Button>
              ))}
            </div>
            <Space className="form-toolbar">
              <FileUpload
                url={`assets/${asset.id}/versions`}
                onDone={refreshProject}
                label={isVoice ? "上传音频版本" : "上传图片版本"}
                accept={isVoice ? audioAccept : undefined}
                disabled={asset.locked}
              />
              <Action
                icon={asset.locked ? <UnlockOutlined /> : <LockOutlined />}
                run={async () => {
                  await lock(asset, !asset.locked);
                  await refreshProject();
                }}
              >
                {asset.locked ? "解锁编辑" : "固定当前版本"}
              </Action>
            </Space>
          </>
        )}
        <Form
          form={form}
          layout="vertical"
          disabled={asset?.locked}
          onFinish={save}
        >
          <Form.Item name="name" label="资产名称" rules={[{ required: true }]}>
            <Input maxLength={80} />
          </Form.Item>
          <Form.Item name="type" hidden={isVoice} label="类型" rules={[{ required: true }]}>
            <Select
              options={["角色", "场景", "道具"].map((v) => ({
                value: v,
                label: v,
              }))}
            />
          </Form.Item>
          {(asset || isVoice || creationMode === "generate") && (
          <Form.Item name="description" label="描述">
            <Input.TextArea rows={2} />
          </Form.Item>
          )}
          {!isVoice && (asset || creationMode === "generate") && <>
          {(!asset || pendingReferences.length > 0) && <Form.Item label="生图参考图"
            extra={`仅用于引导 AI 生图，不会直接成为资产图片。自动继承 ${project!.data.projectReferences?.length || 0} 张公共参考图。`}>
            <Upload accept="image/png,image/jpeg,image/webp" multiple listType="picture"
              disabled={saving}
              fileList={pendingReferences.map((r) => ({uid: r.uid, name: r.file.name, status: "done", originFileObj: r.file as any}))}
              beforeUpload={(file) => {
                if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
                  message.error("请选择 PNG、JPG 或 WebP 参考图"); return Upload.LIST_IGNORE;
                }
                setPendingReferences((items) => {
                  const limit = Math.max(0, 15 - (asset?.references.length || 0) - (project!.data.projectReferences?.length || 0));
                  if (items.length >= limit) return items;
                  return [...items, {uid: file.uid, file}];
                });
                return false;
              }} onRemove={(file) => {setPendingReferences((items) => items.filter((r) => r.uid !== file.uid)); return true;}}>
              <Button icon={<PlusOutlined />} disabled={saving || pendingReferences.length + (asset?.references.length || 0) + (project!.data.projectReferences?.length || 0) >= 15}>添加生图参考图</Button>
            </Upload>
            <Typography.Text type="secondary">最多合计 15 张，保存资产时上传；可移除后重新选择。</Typography.Text>
          </Form.Item>}
          <Form.Item
            name="prompt"
            label="图片生成提示词"
            rules={[{ required: !localFile && !asset?.image, message: "请填写生图提示词，或上传资产图片" }]}
          >
            <Input.TextArea placeholder="上传图片直接使用时可不填；需要 AI 生图时填写" rows={8} />
          </Form.Item>
          </>}
          <Button type="primary" htmlType="submit" loading={saving}>
            保存资产
          </Button>
        </Form>
        {asset && !isVoice && (
          <section className="drawer-section">
            <div className="section-heading">
              <h3>资产专属参考图</h3>
              <FileUpload
                url={`assets/${asset.id}/references`}
                onDone={refreshProject}
                label="添加参考图"
              />
            </div>
            <Typography.Paragraph type="secondary">
              自动继承项目公共参考图{" "}
              {project!.data.projectReferences?.length || 0}{" "}
              张，以下图片仅用于此资产。
            </Typography.Paragraph>
            <div className="reference-strip">
              {asset.references.map((r) => (
                <div key={r.id}>
                  <Image src={r.url} alt="参考图" width={100} />
                  <Action
                    size="small"
                    type="text"
                    danger
                    icon={<DeleteOutlined />}
                    run={async () => {
                      await api(
                        `assets/${asset.id}/references/${r.id}`,
                        "DELETE",
                      );
                      await refreshProject();
                    }}
                  />
                </div>
              ))}
            </div>
          </section>
        )}
      </Drawer>
      {importing && (
        <Importer kind="assets" onClose={() => setImporting(false)} />
      )}{" "}
      {generating && (
        <Generation
          kind="image"
          sourceIds={generating}
          onClose={() => setGenerating(null)}
        />
      )}
    </>
  );
}
