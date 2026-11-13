# 部署与合并检查（2026-11-13，新加坡时间）

## 合并状态

`52bf1db` 提交说明中的 `# Conflicts: README.md, package.json` 是历史记录。实际索引不存在未合并文件，仓库内没有冲突标记；双方测试脚本均保留，依赖及锁文件一致。README 的旧测试组数说明已更新。

合并后的部分测试仍使用旧流程，已对齐双 CTA 首页、访客填写名字和可配置的逐人审批。测试断言继续验证相同功能，没有跳过检查。

## 部署

- 地址：`https://45.77.32.69`。
- 服务器目录：`/opt/pointhere`；沿用 Docker Compose 的 `pointhere` 项目和原账号数据卷。
- 先备份 SQLite、环境配置及旧镜像，再构建新镜像并用独立临时容器检查 `/api/health`、`/join`、`/phone.html`。
- 仅重建应用容器，Caddy 和 coturn 保持运行。应用健康检查及公网 HTTPS `/api/health` 均正常。
- 部署前备份：服务器上的 `/opt/pointhere-backups/20261113-183242/`。旧镜像：`pointhere-app:rollback-20261113-183242`。
- 初次修复版本：`e02b595`。后续修正结束房间时的重复提示，防止自动化测试产生歧义。

## 公网验证

用临时账号通过真实 Caddy HTTPS/WSS 完成建房、邀请、角色选择、手机共享审批、按钮点击及结束房间，验证登录 Cookie 带 Secure 和 HttpOnly。媒体使用浏览器测试设备及复现 SDK DOM 行为的测试替身。测试账号及房间已删除，独立候选容器已移除。

截图保存在本地 `test-results/deployment-phone-390.png`。

## GitHub 红叉原因

- `52bf1db`：首页有两组同名入口，旧黑盒测试按全页面文本定位，触发 Playwright strict mode violation。
- `e02b595`：结束房间后大厅说明和状态栏重复显示相同原因，管理员 UI 测试也触发 strict mode violation。
- 两次失败均发生于测试步骤，安装、类型检查及生产构建成功。后续通过明确定位区域和移除重复提示解决；保留全部测试，不通过关闭 CI 消除红叉。

历史提交的失败记录会保留，后续新提交的检查结果独立显示。
