import React, {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import {
  App as AntApp,
  Alert,
  Avatar,
  Button,
  ConfigProvider,
  Dropdown,
  Form,
  Input,
  Layout,
  Menu,
  Select,
  Space,
  Spin,
  Typography,
} from "antd";
import zhCN from "antd/locale/zh_CN";
import {
  AppstoreOutlined,
  FolderOutlined,
  VideoCameraOutlined,
  UnorderedListOutlined,
  SettingOutlined,
  LogoutOutlined,
  UserOutlined,
  ReadOutlined,
} from "@ant-design/icons";
import { api } from "./api";
import { WorkspaceContext, notifyWorkspace, publishWorkspace } from "./context";
import type { Job, Project, ProjectSummary, User } from "./types";
const ProjectsPage = lazy(() =>
  import("./projects").then((m) => ({ default: m.ProjectsPage })),
);
const AssetsPage = lazy(() =>
  import("./assets").then((m) => ({ default: m.AssetsPage })),
);
const ScriptPage = lazy(() =>
  import("./script").then((m) => ({ default: m.ScriptPage })),
);
const ShotsPage = lazy(() =>
  import("./shots").then((m) => ({ default: m.ShotsPage })),
);
const JobsPage = lazy(() =>
  import("./jobs").then((m) => ({ default: m.JobsPage })),
);
const SettingsPage = lazy(() =>
  import("./settings").then((m) => ({ default: m.SettingsPage })),
);
import "./style.css";
import "./editor-workspace.css";
import { Login } from "./login";
const WalletPage = lazy(() =>
  import("./account-ui").then((m) => ({ default: m.WalletPage })),
);
const CommercialAdminPage=lazy(()=>import('./commercial-admin').then(m=>({default:m.CommercialAdminPage})));
const BatchProductionPage = lazy(() => import("./batch-production"));

const pages: Record<string, string> = {
  projects: "我的项目",
  script: "剧本",
  assets: "资产库",
  shots: "分镜故事板",
  batch: "视频号生产台",
  jobs: "生成队列",
  settings: "模型与账号",
  wallet: "余额与账号",
  admin: "运营管理",
};
function route() {
  const [name, query = ""] = location.hash.replace(/^#\/?/, "").split("?");
  const params = new URLSearchParams(query);
  return {
    page: pages[name] ? name : "projects",
    project: params.get("project") || "",
    episode: params.get("episode") || "",
  };
}
function Workspace({
  user,
  setUser,
  onLogout,
}: {
  user: User | null;
  setUser: (u: User) => void;
  onLogout: () => void;
}) {
  const [where, setWhere] = useState(route),
    [projects, setProjects] = useState<ProjectSummary[]>([]),
    [detail, setDetail] = useState<Project>(),
    [loading, setLoading] = useState(true),
    [collapsed, setCollapsed] = useState(false),
    [failed, setFailed] = useState(""),
    { message } = AntApp.useApp();
  const refreshBusy = useRef(false);
  const go = useCallback(
    (page: string, project = where.project, episode = "") => {
      const params = new URLSearchParams();
      if (project) params.set("project", project);
      if (episode) params.set("episode", episode);
      const query = params.toString();
      location.hash = `/${page}${query ? "?" + query : ""}`;
    },
    [where.project],
  );
  const reload = useCallback(async () => {
    const r = await api<{ projects: ProjectSummary[] }>("projects?view=summary");
    setProjects(r.projects);
  }, []);
  const selected = projects.find(p => p.id === where.project);
  const detailId = ["projects","wallet","settings","admin"].includes(where.page) ? "" : where.project;
  const storyboard = where.page === "shots";
  const view = ({shots:"storyboard",jobs:"queue-header",assets:"asset-header",script:"script",batch:"queue-header"} as Record<string,string>)[where.page];
  const detailUrl = detailId && view ? "projects/"+detailId+"?view="+view+((storyboard || view==="script") ? "&episode="+encodeURIComponent(where.episode) : "") : "";
  const loadedUrl = useRef("");
  const currentUrl = useRef(detailUrl);
  currentUrl.current = detailUrl;
  const project = detail?.id === detailId && loadedUrl.current===detailUrl ? detail : undefined;
  const detailRequest = useRef(0);
  const jobsRevision = useRef("");
  const refreshProject = useCallback(async () => {
    if (!detailUrl || detailUrl!==currentUrl.current) return;
    const sequence = ++detailRequest.current;
    const r = await api<{ project: Project; jobsRevision:string }>(detailUrl);
    if (sequence === detailRequest.current) { loadedUrl.current=detailUrl; jobsRevision.current = r.jobsRevision; setDetail(r.project); }
  }, [detailUrl]);
  useEffect(() => {
    let active = true;
    setDetail(undefined);
    setFailed("");
    refreshProject().catch(e => { if (active) setFailed(e.message); });
    return () => { active = false; detailRequest.current++; };
  }, [refreshProject]);
  useEffect(() => {
    const onHash = () => setWhere(route());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    reload()
      .catch((e) => setFailed(e.message))
      .finally(() => setLoading(false));
  }, [reload]);
  useEffect(() => {
    if (
      !loading &&
      !where.project &&
      projects.length &&
      where.page !== "projects"
    )
      go(where.page, projects[0].id);
  }, [loading, where, projects, go]);
  useEffect(() => {
    if (!project || !storyboard) return;
    let alive = true;
    const poll = async () => {
      if (refreshBusy.current || document.hidden) return;
      refreshBusy.current = true;
      try {
        const since = jobsRevision.current;
        const sequence = detailRequest.current;
        const r = await api<{revision:string; reset?:boolean; jobs?:Job[]; removed?:string[]}>(
          "projects/" + project.id + "/jobs?view=changes&since=" + encodeURIComponent(since),
        );
        if (!alive || sequence !== detailRequest.current || !r.jobs) return;
        if (storyboard) {
          const visible = new Set(project.data.shots.map(s=>s.id));
          r.jobs = r.jobs.filter(j=>visible.has(j.sourceId));
        }
        if (r.jobs.some(j => j.status === "done" && !project.data.jobs.some(old => old.id === j.id && old.status === "done"))) {
          await refreshProject();
          return;
        }
        jobsRevision.current = r.revision;
        const changes = r.jobs;
        setDetail(p => {
          if (p?.id !== project.id) return p;
          const merged = new Map(p.data.jobs.map(j => [j.id,j]));
          for (const id of r.removed || []) merged.delete(id);
          for (const j of changes) merged.set(j.id,j);
          const jobs = r.reset ? changes : [...merged.values()].sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.id.localeCompare(b.id));
          return {...p,data:{...p.data,jobs}};
        });
      } catch {
      } finally {
        refreshBusy.current = false;
      }
    };
    const busy = project.data.jobs.some(j => ["queued","submitting","remote_running","downloading"].includes(j.status));
    const timer = setInterval(poll, busy ? 15000 : 60000);
    document.addEventListener("visibilitychange",poll);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange",poll);
    };
  }, [project?.id, project?.data.jobs, refreshProject]);
  const context = {
    projects,
    project,
    reload,
    refreshProject,
    go,
    episodeId: where.episode,
    user,
    setUser,
  };
  publishWorkspace(context);
  useEffect(() => {
    notifyWorkspace();
  }, [
    projects,
    project,
    reload,
    refreshProject,
    go,
    where.episode,
    user,
    setUser,
  ]);
  return (
    <WorkspaceContext.Provider value={context}>
      <Layout className="workspace">
        <Layout.Sider
          width={216}
          theme="light"
          breakpoint="lg"
          collapsedWidth={64}
          onCollapse={setCollapsed}
        >
          <div className="sidebar-head">
            <Select
              aria-label="切换项目"
              placeholder="选择项目"
              showSearch
              popupMatchSelectWidth={240}
              labelRender={({ label }) =>
                collapsed ? <FolderOutlined /> : label
              }
              optionFilterProp="label"
              value={selected?.id}
              options={projects.map((p) => ({ value: p.id, label: p.name }))}
              onChange={(id) => go(where.page, id)}
            />
          </div>
          <Menu
            mode="inline"
            selectedKeys={[where.page]}
            onClick={(e) => go(e.key, selected?.id || projects[0]?.id || "")}
            items={[
              { key: "projects", icon: <FolderOutlined />, label: "我的项目" },
              { key: "batch", icon: <VideoCameraOutlined />, label: "视频号生产台" },
              { key: "script", icon: <ReadOutlined />, label: "剧本" },
              { key: "assets", icon: <AppstoreOutlined />, label: "资产库" },
              {
                key: "shots",
                icon: <VideoCameraOutlined />,
                label: "分镜故事板",
              },
              {
                key: "jobs",
                icon: <UnorderedListOutlined />,
                label: "生成队列",
              },
            ]}
          />
          <div className="sidebar-bottom">
            <Menu
              mode="inline"
              selectedKeys={[where.page]}
              onClick={(e) => go(e.key)}
              items={[
                {
                  key: "settings",
                  icon: <SettingOutlined />,
                  label: "模型与账号",
                },
                {key:'admin',label:'运营管理',icon:<SettingOutlined/>},
                {key:'wallet',label:'余额与账号',icon:<UserOutlined/>},
              ].filter(i=>i.key==='wallet'||!user||user.role==='admin')}
            />
          </div>
        </Layout.Sider>
        <Layout>
          <Layout.Header className="topbar">
            <Space>
              <Typography.Text type="secondary">
                {project?.name || selected?.name || "工作台"}
              </Typography.Text>
              <span className="slash">/</span>
              <Typography.Text>{pages[where.page]}</Typography.Text>
            </Space>
            <Dropdown
              menu={{
                items: [
                  {
                    key: "account",
                    label: "账号设置",
                    icon: <SettingOutlined />,
                    onClick: () => go("wallet"),
                  },
                  {
                    key: "logout",
                    label: "退出登录",
                    icon: <LogoutOutlined />,
                    onClick: async () => {
                      try {
                        await api("auth/logout", "POST", {});
                        onLogout();
                      } catch (e) {
                        message.error((e as Error).message);
                      }
                    },
                  },
                ],
              }}
            >
              <Button type="text">
                <Avatar size="small" icon={<UserOutlined />} />
                {user?.username || "本地模式"}
              </Button>
            </Dropdown>
          </Layout.Header>
          <Layout.Content className="content">
            <PageBoundary key={where.page + ":" + (project?.id || "")}>
              <Suspense
                fallback={
                  <div className="page-loading">
                    <Spin />
                  </div>
                }
              >
                {loading ? (
                  <div className="page-loading">
                    <Spin size="large" />
                  </div>
                ) : failed ? (
                  <Alert
                    type="error"
                    title={failed}
                    action={
                      <Button
                        onClick={() => {
                          setFailed("");
                          Promise.all([reload(),refreshProject()]).catch((e) => setFailed(e.message));
                        }}
                      >
                        重试
                      </Button>
                    }
                  />
                ) : where.page === "projects" ? (
                  <ProjectsPage />
                ) : where.page === "wallet" ? (
                  <WalletPage />
                ) : where.page === "admin" ? (
                  user?.role==='admin'?<CommercialAdminPage/>:<Alert type="error" title="仅限管理员"/>
                ) : where.page === "settings" ? (
                  !user||user.role==='admin'?<SettingsPage />:<WalletPage/>
                ) : detailId && !project && projects.some(p => p.id === detailId) ? (
                  <Spin />
                ) : !project ? (
                  <Alert
                    type="info"
                    title="请先选择一个项目"
                    action={
                      <Button onClick={() => go("projects")}>我的项目</Button>
                    }
                  />
                ) : where.page === "script" ? (
                  <ScriptPage key={project.id} />
                ) : where.page === "assets" ? (
                  <AssetsPage key={project.id} />
                ) : where.page === "batch" ? (
                  <BatchProductionPage key={project.id} />
                ) : where.page === "shots" ? (
                  <ShotsPage key={project.id} />
                ) : (
                  <JobsPage key={project.id} />
                )}
              </Suspense>
            </PageBoundary>
          </Layout.Content>
        </Layout>
      </Layout>
    </WorkspaceContext.Provider>
  );
}
class PageBoundary extends React.Component<
  { children: React.ReactNode },
  { failed: boolean; message: string }
> {
  state = { failed: false, message: "" };
  static getDerivedStateFromError(error: unknown) {
    return {
      failed: true,
      message: error instanceof Error ? error.message : String(error || ""),
    };
  }
  componentDidCatch(error: unknown) {
    console.error("PageBoundary", error);
  }
  render() {
    return this.state.failed ? (
      <div className="page-loading">
        <Alert
          type="error"
          title="页面加载失败"
          description={
            this.state.message
              ? `${this.state.message}（已提交的任务不受影响，可刷新重试）`
              : "请刷新页面重试，已提交的任务不受影响。"
          }
          action={<Button onClick={() => location.reload()}>刷新页面</Button>}
        />
      </div>
    ) : (
      this.props.children
    );
  }
}
function Root() {
  const [session, setSession] = useState<{
      authenticated: boolean;
      user: User | null;
    } | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    api("auth/session")
      .then(setSession)
      .catch((e) => setError(e.message));
    const expired = () => setSession({ authenticated: false, user: null });
    window.addEventListener("session-expired", expired);
    return () => window.removeEventListener("session-expired", expired);
  }, []);
  if (error)
    return (
      <div className="login-page">
        <Alert
          type="error"
          title={error}
          action={<Button onClick={() => location.reload()}>重试</Button>}
        />
      </div>
    );
  if (!session)
    return (
      <div className="page-loading">
        <Spin size="large" />
      </div>
    );
  return session.authenticated ? (
    <Workspace
      user={session.user}
      setUser={(user) => setSession({ authenticated: true, user })}
      onLogout={() => setSession({ authenticated: false, user: null })}
    />
  ) : (
    <Login onLogin={(user) => setSession({ authenticated: true, user })} />
  );
}
createRoot(document.getElementById("root")!).render(
  <ConfigProvider
    locale={zhCN}
    theme={{
      token: {
        colorPrimary: "#3263e7",
        colorBgLayout: "#f7f8fa",
        borderRadius: 9,
        fontFamily:
          'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        controlHeight: 38,
      },
      components: {
        Layout: { headerBg: "#ffffff", siderBg: "#ffffff" },
        Menu: { itemHeight: 44 },
      },
    }}
  >
    <AntApp>
      <Root />
    </AntApp>
  </ConfigProvider>,
);
