# PointHereAr documentation · 项目文档

[English overview](../README.md) · [中文介绍](../README.zh-CN.md) · [Live demo · 在线体验](https://ar.tingyangxie.com)

## Start here · 推荐阅读

- [Architecture · 技术框架](engineering/技术框架.md) and [API · 接口文档](engineering/接口文档.md)
- [December regression results · 12 月回归结果](testing/2026-12-13-retest/README.md)
- [Performance analysis · 性能优化报告](reports/性能优化报告-2026-12-12.md) and [WebRTC loopback measurements · 本机回环实验](testing/2026-12-13-resume/README.md)

The loopback experiment measures video recovery on one machine. Cross-network performance still depends on the devices and network.

回环实验测量同一台电脑上的视频恢复时间。跨网络表现还取决于设备和网络条件。

## Product · 产品

- [功能文档](product/功能文档.md)
- [需求文档](product/需求文档.md)
- [需求调研](product/需求调研.md)

## Engineering · 工程

- [技术框架](engineering/技术框架.md)
- [接口文档](engineering/接口文档.md)
- [部署文档](engineering/部署文档.md)

## Test reports · 测试与性能报告

- [完整测试报告与手工验收清单-2026-11-15](reports/完整测试报告与手工验收清单-2026-11-15.md)
- [性能优化报告-2026-12-12](reports/性能优化报告-2026-12-12.md)
- [测试报告-2026-11-12](reports/测试报告-2026-11-12.md)
- [测试补充报告-2026-11-15](reports/测试补充报告-2026-11-15.md)
- [白盒测试报告-2026-11-12](reports/白盒测试报告-2026-11-12.md)
- [联合测试报告-2026-11-12](reports/联合测试报告-2026-11-12.md)
- [联合测试清单与待验收项](reports/联合测试清单与待验收项.md)
- [联合测试问题记录-2026-11-12](reports/联合测试问题记录-2026-11-12.md)
- [黑盒测试补充报告-2026-11-12](reports/黑盒测试补充报告-2026-11-12.md)
- [黑盒补充用例与真机验收](reports/黑盒补充用例与真机验收.md)

## Course · 课程材料

- [开发任务](course/开发任务.md)
- [答辩分工](course/答辩分工.md)

## Running tests · 运行测试

Run `npm run build` followed by `npm test -- --prod` with Playwright Chromium installed. See [setup instructions](../README.md#tests-and-device-limits).

安装 Playwright Chromium 后运行 `npm run build` 和 `npm test -- --prod`。以下三组测试需要单独运行。

| Command · 命令 | Requirements · 条件 |
| --- | --- |
| `npm run integration:real-time` | 15 minutes for real deadlines · 验证标注锁、重连和邀请的实际过期时间 |
| `npm run integration:proxy` | Production build, OpenSSL and Caddy · 构建后用 `CADDY_BIN` 指定 Caddy 可执行文件路径 |
| `npm run integration:turn` | Windows, WSL and coturn · `TURN_TEST_DISTRO` 指定 WSL 发行版（默认 Ubuntu-22.04），`TURN_TEST_ROOT` 指定含 `usr/bin/turnserver` 和依赖库的 Linux 目录 |

## Original materials · 原始资料

- [Demo and diagrams · 演示及架构图](assets/)
- [Dated test evidence · 按日期存档的截图、日志与实验数据](testing/)

Historical logs and patches retain the file paths from each run.

原始日志与补丁保留测试当时的文件路径。
