# aike-file-link

**版本 0.1.0 · Apache-2.0**

一个零第三方运行时依赖的 Node.js 通用文件关联工具包：用**持久化唯一 ID** 将文件关联到任意业务实体，支持**幂等关联**、**SHA-256 去重**、**可恢复撤回**、**默认拒绝访问控制**与**追加式审计**。

本项目是通用化、脱敏后的独立开源实现，不包含内部业务界面、客户资料、内部权限模型、报价算法或真实工程文件；所有示例文件均由本地合成生成器产生。

English README: [README.md](README.md)

---

## 功能概览

| 能力 | 说明 |
|---|---|
| 持久化标识 | 业务实体与文件资产均使用稳定 UUID（`entity.id`、`fileUid`），关联不依赖名称匹配。 |
| 关联已有索引（不复制） | 在只读 `indexedRoot` 中登记已有文件路径并关联；不复制、不修改、不删除原件。 |
| 受管理副本导入 | 上传内容写入 `managed/imports/` 下的受管理副本，与源文件分离。 |
| SHA-256 去重 | 相同内容重复上传时复用已有活跃副本（`reusedCopy: true`），不产生重复副本。 |
| 封面/主图 | 图片资产可设为主图；解除或改挂主图后自动选择下一张图片。 |
| 撤回与恢复 | 撤回图片时检查其他引用；仅最后一个引用会将受管理副本移入 `managed/trash/<fileUid>/`，管理员可恢复。 |
| 错误归属纠正 | `rebind` 在实体之间移动关联，自动去重并写入审计。 |
| 文件移动/失效检测 | 文件移动或丢失后 presence 返回 `missing`，内容接口返回 `file_missing`，**不按同名文件兜底**。 |
| 默认拒绝访问 | 匿名请求一律拒绝；普通成员默认无任何权限，仅通过显式实体授权或全局授权获得能力；未关联文件默认拒绝。 |
| 审计记录 | 追加式记录实体、资产、关联、封面、撤回、隔离、恢复、改挂与授权操作。 |
| 合成演示数据 | 确定性生成 ASCII STL、占位 STEP/PRT/PDF、SVG 图片与文本；零框架演示界面支持本地预览和“保存并关联/取消”。 |

---

## 快速开始

要求：**Node.js ≥ 20**（仅使用内置模块，无需 `npm install`）。

```bash
node --version

# 运行全部单元与 HTTP 集成测试（node:test）
npm test

# 语法检查、合成数据生成、敏感信息扫描
npm run check
npm run synthetic
npm run scan:sensitive
```

### 启动本地演示（合成数据）

```bash
# 只初始化演示数据与令牌并退出（快速自检）
npm run demo -- --check

# 启动演示服务（默认 127.0.0.1:8787，并打印演示用 admin/member 令牌）
npm run demo
```

打开 `http://127.0.0.1:8787/`，将打印的令牌粘贴到 **Bearer token** 输入框，选择目标实体，拖入文件或按 `Ctrl+V` 进行本地临时预览；确认后点击 **Save & link**，或点击 **Cancel** 取消。确认之前不会上传任何内容。

演示数据会创建“客户 → 项目 → 零件”层级与少量合成文件，并仅给 `demo-member` 令牌授予其中一个项目的权限；另一个项目与未关联文件保持默认拒绝。

### 直接启动 API 服务

```bash
# 本地生成密钥，勿写入源码或提交
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"

export FILE_LINK_TOKEN_SECRET="<粘贴密钥>"
export PORT=8787
export HOST=127.0.0.1
export FILE_LINK_DATA_DIR=./runtime/data
export FILE_LINK_INDEXED_ROOT=./runtime/indexed

# 签发令牌（仅输出令牌）
npm run token -- --sub admin --name Admin --roles admin --ttl 3600
npm start
```

通过 `GET /api/health` 检查服务。完整接口见 [docs/API.md](docs/API.md)。

---

## 安全模型概要

- 仅 `GET /api/health` 与静态演示页公开。
- **其余 `/api/*` 全部要求 `Authorization: Bearer <token>`**；禁止在 URL 中携带令牌（返回 403）。
- `admin` 角色可管理实体/授权并访问全部数据。
- 普通成员**默认无任何权限**，必须显式授权：
  - 实体的 `read`（可被后代实体继承）：读取实体、已关联资产、内容与该实体审计
  - 实体的 `write`（可继承）：关联、导入、设置主图、解除关联、撤回、改挂
  - 全局 `content:read:unlinked`：读取未关联的索引文件及当前没有任何活跃关联的资产
- 资产没有任何活跃关联时，普通成员默认不可读，除非拥有上述全局权限。
- 令牌使用 HS256 签名，过期或被篡改返回 401；密钥最短 16 字符（实际使用建议 32+ 随机字节）。
- 详细安全说明见 [SECURITY.md](SECURITY.md)。

> **本项目未经额外安全加固，不适合直接部署至生产环境。**
> 本项目使用单进程 JSON 文档存储、内存缓冲上传（默认 32 MB 限制）、共享密钥 Bearer 令牌签发方式与最小演示界面；在暴露到任何不可信网络前请先阅读 [SECURITY.md](SECURITY.md)。

---

## 目录结构

```text
src/
  core/
    auth.mjs        HS256 令牌签发/校验
    errors.mjs      FileLinkError(status, code, message)
    policy.mjs      默认拒绝授权辅助
    service.mjs     实体/资产/关联/主图/撤回/恢复/改挂/审计逻辑
    storage.mjs     路径安全解析、imports/trash 移动
    store.mjs       单进程原子 JSON 文档存储
    synthetic.mjs   确定性合成工作区生成器
    util.mjs        路径、哈希、媒体类型
  server.mjs        HTTP 服务 + CLI（仅 Node 内置模块）
public/             演示界面（本地预览、显式保存/取消）
scripts/            令牌签发、演示启动、合成数据生成、语法/敏感扫描
tests/              node:test 单元与 HTTP 集成测试
docs/               架构、API、提取说明
demo/               已提交的合成演示工作区与清单
```

---

## 文档

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — 数据模型、流程、存储布局、权限矩阵、扩展点
- [docs/API.md](docs/API.md) — 接口、请求/响应、状态码、示例
- [docs/EXTRACTION-NOTES.md](docs/EXTRACTION-NOTES.md) — 通用化提取与脱敏说明
- [CHANGELOG.md](CHANGELOG.md) — 版本记录
- [CONTRIBUTING.md](CONTRIBUTING.md) — 贡献与评审流程
- [SECURITY.md](SECURITY.md) — 漏洞报告与安全要求
- [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) — 依赖与许可证说明

---

## 已知限制（v0.1.0）

- 存储为单进程 JSON 文档（`store.json`）与同步文件写入，仅适用于本地工具、演示与嵌入场景；**本项目未经额外安全加固，不适合直接部署至生产环境**，也不适用于多实例或高并发场景；生产使用需替换持久层并补充认证、限流、监控等安全加固。
- 上传内容在内存中缓冲，受 `FILE_LINK_MAX_UPLOAD_MB`（默认 32 MB）限制。
- 不包含断点续传、Range 下载、病毒扫描、图片缩略图生成或 CAD 渲染；演示界面仅预览图片并列出其他类型。
- 不包含用户目录/登录界面；令牌通过 CLI 或外部身份系统签发，撤销依赖过期时间或密钥轮换。
- 成员查询审计需要提供可读的 `entityId` 过滤条件；管理员可查询全部。
- 演示界面没有单独的审计事件列表页面（管理员可在演示页看到最近事件；以 API 为准）。
- 合成 STEP/PRT/PDF 为归档/演示占位文件，不是经过校验的工程/CAD 文件。

---

## 许可证

Apache License 2.0，见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。


演示在 --runtime 指定的父目录下创建独立子目录，默认父目录为 .demo-runtime。生成器默认新建目录，自定义 --out 必须为空。不会覆盖已有清单。请自行清理不再需要的演示子目录。
