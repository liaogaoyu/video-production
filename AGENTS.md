# StoryDock 开发入口

开始改 StoryDock 之前，先读[分支管理规范](docs/branch-management.md)，并核对当前分支、提交号和未提交改动。开发基线是 `liaogaoyu/video-production` 的 `master`。小改动直接在 `master` 上做，大改动从最新 `master` 开临时开发分支，验证后合回 `master`。

列表页面按需加载。列表接口在服务端筛选、排序和分页，显式限制单页条数。列表只返回当前页渲染所需的字段，统计返回汇总值，预览、导出及编辑详情在对应操作时获取。涉及大项目的改动需验证首屏、翻页和轮询的请求及响应大小。
