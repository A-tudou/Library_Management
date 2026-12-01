# 图书管理系统 · Library Management System

> 一套面向中小型单馆的全流程图书借阅系统——**零依赖、零服务器、克隆即运行**。

[![Node](https://img.shields.io/badge/Node-%E2%89%A522.5-43853D?logo=node.js&logoColor=white)](#-快速开始)
[![SQLite](https://img.shields.io/badge/Database-SQLite-003B57?logo=sqlite&logoColor=white)](server/db.js)
[![License](https://img.shields.io/badge/License-MIT-green)](#-许可证)
[![Zero Deps](https://img.shields.io/badge/dependencies-0-success)](#-快速开始)

在线演示（Cloudflare 部署版，功能一致）：**https://tboring.cn**

---

## ✨ 特性

| 模块 | 能力 |
|------|------|
| **图书管理** | 新增 / 编辑 / 上下架、按分类与关键词检索 |
| **借阅办理** | 借书、还书、续借，逾期自动计费，库存与借阅记录联动 |
| **读者管理** | 读者建档（借书证）、借阅历史与逾期统计 |
| **预约与通知** | 预约排队、到号自动转待领、站内消息中心 |
| **统计报表** | 馆藏总量、在借与逾期、分类分布、借阅排行 |
| **系统与账号** | 登录鉴权、角色管理、个人信息 |
| **响应式** | PC 与手机浏览器自适应，无需安装客户端 |

---

## 🧱 技术栈

主打**零外部依赖**，仅使用 Node.js 标准库：

| 层次 | 技术 | 说明 |
|------|------|------|
| 后端 | [`node:http`](server/server.js) | 原生 HTTP 服务，无需 Express 等框架 |
| 数据库 | [`node:sqlite`](server/db.js) | Node 内置 SQLite，单文件、零配置 |
| 密码 | `node:crypto` | scrypt 哈希，绝不存明文 |
| 会话 | 内存 Map + 随机令牌 | 无状态设计，重启后需重新登录 |
| 前端 | 单文件 HTML / CSS / 原生 JS | 见 [`web/index.html`](web/index.html)，免构建 |

> 另有一套基于 **Cloudflare Workers + D1 + KV** 的部署版本，见文末 [附录](#-附录部署到-cloudflare-workers)。

---

## 🚀 快速开始

仅需 **Node.js ≥ 22.5**（`node:sqlite` 在 22.5 起稳定），**无需 `npm install`**。

```bash
# 1. 克隆
git clone https://github.com/<your-username>/<your-repo>.git
cd <your-repo>

# 2. 启动（数据库会自动创建并播种演示数据）
node server/server.js
# 或：npm start

# 3. 打开
# http://localhost:3000
```

启动时终端会打印演示账号，也可直接使用：

| 角色 | 账号 | 密码 |
|------|------|------|
| 超级管理员 | `admin` | `admin123` |
| 馆员 | `lib` | `lib123` |
| 读者 | `zhang` | `123456` |

> 数据库文件位于 `server/data.sqlite`（已被 `.gitignore` 忽略，不会提交）。仓库内置了一份 [`server/data.example.sqlite`](server/data.example.sqlite) 作为开箱即用的示例；若想从干净状态开始，删除 `server/data.sqlite` 后重启即可自动播种。

---

## 📦 项目结构

```
图书管理系统/
├── server/                  # 后端（零依赖 Node 服务）
│   ├── server.js            # HTTP 入口：路由、会话、鉴权、权限校验
│   ├── db.js                # 数据层：建表、业务函数、自动播种
│   ├── data.example.sqlite  # 示例数据库（提交到仓库）
│   └── data.sqlite          # 运行时数据库（自动生成，已忽略）
├── web/
│   └── index.html           # 单文件前端（内嵌 CSS + JS）
├── cloudflare/              # 【附录】Cloudflare Workers 部署版本
│   ├── worker/              #   Worker 源码（D1 + KV 实现）
│   ├── assets/              #   前端静态资源
│   └── wrangler.toml        #   部署配置
├── library-prd/             # 产品需求文档
├── library-system-analysis/ # 系统分析报告（含架构图 / ER 图 / DFD）
├── ppt-assets/              # 设计图表与截图素材
├── package.json             # 根脚本（npm start）
├── .gitignore
├── LICENSE
└── README.md
```

---

## 🔌 API 概览

所有接口返回 JSON。**成功**时直接返回业务数据对象（如 `{"books":[...]}`、`{"token":...,"user":...}`、`{"ok":true}`）；**失败**时返回 `{ "error": "错误描述" }` 并携带对应 HTTP 状态码（400 / 401 / 403 / 404）。

需要登录的接口在请求头携带：`Authorization: Bearer <token>`（token 由 `/api/login` 登录成功后返回）。

> 列表接口当前返回全部数据，暂未实现分页。

| 方法 | 路径 | 权限 | 说明 |
|------|------|------|------|
| POST | `/api/login` | 公开 | 登录，返回 `{token, user}` |
| GET | `/api/me` | 登录用户 | 当前用户信息 |
| POST | `/api/logout` | 登录用户 | 退出登录 |
| GET | `/api/books` | 公开 | 全部图书列表 |
| POST | `/api/books` | 馆员+ | 新增图书 |
| PUT | `/api/books/:id` | 馆员+ | 编辑图书 |
| POST | `/api/books/:id/toggle` | 馆员+ | 上下架切换 |
| GET | `/api/readers` | 馆员+ | 读者列表（含在借 / 逾期统计） |
| POST | `/api/readers` | 馆员+ | 新建读者（借书证） |
| GET | `/api/borrows` | 登录用户 | 借阅记录（读者强制仅看本人） |
| POST | `/api/borrows` | 登录用户 | 借书（读者自动用本人 readerId） |
| POST | `/api/borrows/:id/return` | 登录用户\* | 还书与滞纳金结算 |
| POST | `/api/borrows/:id/renew` | 登录用户\* | 续借顺延 |
| GET | `/api/reservations` | 读者 | 本人预约记录 |
| POST | `/api/reservations` | 读者 | 提交预约 |
| POST | `/api/reservations/:id/cancel` | 登录用户\* | 取消预约 |
| GET | `/api/notifications` | 读者 | 本人站内通知 |
| POST | `/api/notifications/:id/read` | 登录用户\* | 标记已读 |
| GET | `/api/stats` | 馆员+ | 统计报表 |
| GET | `/api/users` | 超管 | 账号列表 |
| POST | `/api/users/:id/role` | 超管 | 变更角色 |
| POST | `/api/reset` | 馆员+ | 重置为演示数据 |

> 角色简记：读者 `reader` / 馆员 `admin` / 超管 `super`。  
> 带 \* 的接口当前**仅校验登录态、未校验资源归属或角色**，存在越权操作他人记录的风险，详见「已知局限」。

---

## 📐 业务规则

所有规则集中为 [`server/db.js`](server/db.js) 顶部的常量，改规则不动逻辑：

| 规则 | 取值 |
|------|------|
| 借阅期限 | **30 天** |
| 每人在借上限 | **5 本** |
| 逾期滞纳金 | **0.1 元 / 天** |
| 续借顺延 | **30 天**（须未逾期），每本仅可续借 **1 次** |
| 借书前置校验 | 有逾期未还 / 已达 5 本上限 / 库存为 0 / 已下架 → 拒绝 |
| 续借前置校验 | 已逾期 / 已续借过 / 该书已被预约 → 拒绝 |
| 预约前置校验 | 该书当前可借 / 已预约过 → 拒绝 |
| 预约队列 | 先到先得，按提交时间排序 |
| 到号转借 | 图书归还后，首位预约自动转为「待领」 |
| 逾期催还 | 每次借阅列表查询时即时计算（Cloudflare 版由 Cron 每日扫描） |

---

## 🗃️ 数据库设计

单文件 SQLite（`server/data.sqlite`），共 6 张核心表：

```
users          账号表（认证主体，role: reader/admin/super，密码 scrypt 哈希）
readers        读者表（借书证档案，独立于账号）
books          图书表（馆藏主数据 + 可借库存 available）
borrows        借阅表（借出 / 应还 / 续借标记 / 归还 / 滞纳金；逾期即时计算，无催还标记列）
reservations   预约表（waiting / ready / done）
notifications  通知表（站内消息）
```

**关键关系**：
- `Readers 1:N Borrows` · `Books 1:N Borrows`
- `Readers 1:0..1 Users`（一个读者最多绑定一个账号，先建档后开号）
- `Readers 1:N Reservations` · `Books 1:N Reservations`
- `Users 1:N Notifications`

建表与播种逻辑见 [`server/db.js`](server/db.js) 的 `ensureSeeded()` / `reset()`，首次运行自动完成。

---

## 👥 角色与权限

| 功能 | 读者 | 馆员 | 超管 |
|------|:----:|:----:|:----:|
| 浏览、检索图书 | ✓ | ✓ | ✓ |
| 借书、还书办理 | — | ✓ | ✓ |
| 续借 | 仅本人 | ✓ | ✓ |
| 预约与到号领书 | ✓ | ✓ | ✓ |
| 图书建档 / 上下架 | — | ✓ | ✓ |
| 读者建档 / 创建账号 | — | ✓ | ✓ |
| 统计报表 | — | ✓ | ✓ |
| 账号与角色管理 | — | — | ✓ |

---

## 🛡️ 安全设计

- **密码存储**：`scrypt`（32 字节密钥、16 字节随机盐），落库格式 `salt:hash`，绝不存明文
- **会话令牌**：24 字节随机 token，存于服务端内存 Map，随请求 `Authorization: Bearer` 头校验
- **权限控制**：统一中间件验签取角色，业务层按角色判定
- **数据隔离**：读者的借阅 / 预约 / 通知查询均按本人 `reader_id` 过滤
- **注入防护**：全部使用参数化查询（`?` 占位符）

> ⚠️ 注意：会话存于内存，服务重启后所有用户需重新登录，且不适合多实例水平扩展。生产环境如需多实例，请改用持久化会话存储（如 Redis / 数据库会话表）。

---

## 📋 已知局限与路线图

### 当前局限
- ⚠️ **越权风险**：还书 / 续借 / 取消预约 / 标记已读等写操作仅校验登录态，未校验资源归属，登录用户可操作他人记录（P0 必修）
- 借 / 还 / 续借未用数据库事务包裹，异常中断可能导致库存与借阅记录不一致
- 库存扣减非原子，高并发下可能出现超借
- 会话为内存存储，重启失效、不可水平扩展
- 列表接口未实现分页，数据量大时性能下降
- Node 版暂未提供「创建账号」接口，账号目前由种子数据生成
- 缺少操作审计日志
- 登录无失败限流与账号锁定
- 预约无保留期，存在占位不领
- Node 版封面采用颜色标识，未存储封面图片

### 改进路线
| 优先级 | 内容 |
|--------|------|
| **P0** | 写操作补资源归属校验（修复越权）；借还续借加事务 + 带条件的原子库存更新；持久化会话；操作审计日志；登录失败限流 |
| **P1** | 列表分页；账号创建接口；预约保留期（3 天）+ 爽约记录；到期前 3 天预提醒 |
| **P2** | 图书副本表（支持多馆区）；封面图片上传与压缩；报表预聚合 |

---

## 📎 附录：部署到 Cloudflare Workers

仓库同时提供一套无服务器部署版本（[`cloudflare/`](cloudflare/)），适合不想自己维护服务器的场景。功能与 Node 版一致，数据存 D1、封面存 KV、催还由 Cron 驱动。

```bash
cd cloudflare
npm install        # 仅需 wrangler
npx wrangler login

# 创建资源
npx wrangler d1 create library-db
npx wrangler kv namespace create COVERS

# 编辑 wrangler.toml 填入 database_id / kv id
# 配置密钥：npx wrangler secret put TOKEN_SECRET

npx wrangler d1 execute library-db --remote --file=./worker/schema.sql
npm run deploy
```

---

## 🤝 贡献

欢迎提交 Issue 和 Pull Request！

1. Fork 本仓库
2. 创建特性分支：`git checkout -b feature/your-feature`
3. 提交改动：`git commit -m "Add your feature"`
4. 推送分支：`git push origin feature/your-feature`
5. 发起 Pull Request

---

## 📄 许可证

本项目采用 [MIT License](LICENSE) 开源协议——详见 [LICENSE](LICENSE) 文件。

你可以自由使用、修改、分发，但需保留原始版权声明。使用本项目产生的任何后果由使用者自行承担。

---

<div align="center">
  <sub>Built with ❤️ · 零依赖 Node.js 图书管理系统</sub>
</div>
