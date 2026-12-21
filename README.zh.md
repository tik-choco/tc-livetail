# Livetail

[English](README.md) · [日本語](README.ja.md) · [简体中文](README.zh.md)

Livetail 持续读取本地 JSONL 事件日志，并通过端到端加密将事件发送到已配对的浏览器。Rust CLI 读取文件，基于 Preact 和 TypeScript 的仪表板显示进行中的作业及其当前阶段、耗时、事件频率和最新事件。Livetail 使用 mistlib 的 `nostr_auto` 信令模式，仪表板可作为静态网站部署。

## 安装与构建

CLI 需要类 Unix 系统和 Rust 1.89 或更高版本。仪表板需要 Node.js 22.13 及以上的 22.x 或 Node.js 24 及以上及 npm。在仓库根目录运行以下命令。

```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo build --manifest-path cli/Cargo.toml --locked
cargo install --path cli --locked

npm ci
npm run build
```

仓库的锁文件固定了通信组件的版本。原生端使用 `mistlib-native` **0.7.3-beta.6**，浏览器端使用 `@tik-choco/mistlib-web` **0.3.1-beta.5** 和 `@tik-choco/mistlib` **0.7.3-beta.6**。浏览器 DID 使用 `@tik-choco/mistseed` **0.2.0**。

仪表板构建输出位于 `dist/`，基础路径为 `/tc-livetail/`。可打开 [GitHub Pages 上的仪表板](https://tik-choco.github.io/tc-livetail/)。实时连接需要安全上下文，例如 HTTPS 或 localhost 上的 HTTP。

## 跟踪日志与配对

文件中的每行应包含一个 JSON 对象。

```sh
livetail serve --file events.jsonl
```

可以重复指定 `--file`，例如 `livetail serve --file events.jsonl --file changes.jsonl --file usage.jsonl`。多个文件共用同一事件流。CLI 将文件名去掉最后一个扩展名后写入 `file`，原事件已有 `file` 时使用 `_file`。来源字段在应用 `--fields` 后添加。初始历史按事件时间合并，历史限制适用于整个流。

运行 `livetail serve --file events.jsonl --inbox requests.jsonl`，即可让已配对的浏览器提交请求。CLI 将请求追加到单独的私有 JSONL 文件中，收件文件与 `--file` 输入必须分开。默认关闭提交功能，共享链接仅供查看。

可以粘贴、拖放或通过附件按钮选择图片、ZIP 压缩包和其他文件。每条请求最多可附加 10 个文件，默认每个文件上限为 25 MiB。CLI 在 `requests.jsonl.files/` 中只保存一份相同内容的文件，并将元数据和绝对路径写入收件文件。使用 `--attachments DIR` 指定私有存储目录，使用 `--attachment-max-mb N` 设置单个文件的大小上限（MiB）。详见[附件协议](docs/protocol.md#request-attachments)。

```jsonl
{"timestamp":"2026-01-26T17:00:56.250Z","type":"started","id":"job-001","service":"export"}
```

默认时间戳字段是 `timestamp`，接受 RFC 3339 字符串和非负整数 Unix 时间。低于 1000 亿的整数按秒处理，其余整数按毫秒处理。时间戳缺失或无效时，初次读取优先使用文件修改时间，其他情况使用读取时间。用 `--fields type,id,service` 限制转发的顶层字段。`string_chars` 限制字符串值的长度，包括嵌套字符串，默认为 8192 个字符。可以用 `--max-string-chars 128` 等选项覆盖设置。截断后添加的 `…` 也计入长度上限。CLI 在筛选字段前读取时间戳。

使用同一账号在另一个终端运行以下命令。

```sh
livetail pair
```

1. 在仪表板点击 **连接**，输入 CLI 显示的配对码，再点击 **查找主机**。
2. 核对终端与浏览器上的六位确认码和指纹。确认一致后，在浏览器点击 **批准**，并在终端输入 `y`。
3. 配对后，仪表板会打开私有事件流。稍后可从 **已配对的主机** 列表重新连接。

新配对使用 mistseed 的 Ed25519 身份。在设备上运行 `mistl key pair`，在浏览器的 **设置 → 与 mistl 配对** 中输入配对码，并在设备上批准以获取委托。CLI 会在主机配对时显示已验证的 root DID，并将其记录在配对列表内。`allow_roots` 中列出的 root 会标记为受信任。Livetail 配对仍需双方核对确认码并批准。浏览器会自动使用同源存储中与其 DID 匹配的有效委托。已有配对可继续使用原来的浏览器密钥。

请同时升级 CLI 和仪表板。旧版和新版的发现命名空间不同，彼此无法发现。同一浏览器来源下保存的配对与密钥会迁移。

可用列表中的 leaf DID 撤销配对。

```sh
livetail peers list
livetail peers revoke '<browser-did>'
```

## 配置

将 `config.toml` 保存到 `${XDG_CONFIG_HOME:-$HOME/.config}/livetail/`。目录应仅允许当前用户访问。新安装时可用 `mkdir -p -m 700 "${XDG_CONFIG_HOME:-$HOME/.config}/livetail"` 创建目录。

```toml
allow_roots = []
timestamp_field = "timestamp"
history_hours = 6
history_events = 10000
pair_seconds = 120
peer_days = 30
string_chars = 8192

view = '''
{
  "typeField": "type",
  "time": "timestamp",
  "window": "6h",
  "entity": {
    "id": ["jobId", "runId"],
    "label": "title",
    "fields": ["repo", "pipeline"],
    "stages": [
      {"name": "queued", "on": ["enqueued"]},
      {"name": "running", "on": ["started"]},
      {"name": "review", "on": ["review_ready"]},
      {"name": "merging", "on": ["merge_started"]}
    ],
    "done": {"succeeded": ["merged"], "failed": ["failed"], "parked": ["parked"]},
    "staleAfterMinutes": 30
  },
  "panels": [
    {"kind": "active", "columns": ["label", "stage", "repo", "elapsed", "total"], "sort": "elapsed"},
    {"kind": "stages"},
    {"kind": "timeline", "laneBy": "repo", "hours": 6},
    {"kind": "rate", "by": "type", "bucketMinutes": 5},
    {"kind": "breakdown", "by": "error.category", "filter": {"type": ["failed"]}, "top": 10},
    {"kind": "latest", "columns": ["at", "type", "repo", "title"]}
  ]
}
'''
```

### 仪表板视图（架构 v2）

`view` 是存放在 TOML 字符串中的 JSON 对象。面板按数组顺序显示。`title` 可以是字符串，也可以按 `en`、`ja`、`zh` 提供翻译，依次使用当前语言、英语和任一可用翻译。省略时使用默认标题。没有可用的面板配置时使用标准布局。旧版 `groupBy`、`duration` 和 `failures` 仍可为默认布局提供设置。

- `typeField` 指定事件类型字段，默认为 `type`。也可以给出 `["type", "action"]` 这样的数组，使用第一个存在的值。`time` 可指定 RFC 3339 或 Unix 时间戳字段。缺失或无效时使用 CLI 附带的时间戳。
- `window` 设置仪表板的初始时间范围，可选 `5m`、`30m`、`1h`、`6h` 或 `24h`，默认值为 `30m`。浏览器优先使用用户已保存的选择。
- `entity.id` 按优先顺序列出标识字段，首个存在的标识用于新作业。一个事件携带多个标识时，这些标识会被关联，即使它们已分别指向两个作业。标识按字段区分。`label` 和 `fields` 保留最新的非空标量值。
- `entity.stages` 为每个阶段指定进入事件。各阶段可以用 `title` 设置显示名称，和面板一样支持字符串或多语言对象。同一阶段的重复事件保留原进入时间。`done` 按结果指定结束事件，优先于阶段匹配。不同运行应使用唯一标识。按事件时间处理，时间相同则按接收顺序。
- `active` 显示保留历史中的进行中作业。`columns` 和 `sort` 可配置。内置列有 `id`、`label`、`stage`、`elapsed`（当前阶段用时）、`total`（首次进入阶段以来的用时）和 `entered`。当前阶段用时达到 `staleAfterMinutes` 时标记为可能卡住。
- `stages` 显示各阶段的当前作业数、最老作业的阶段用时，以及所选时间范围内结束的阶段访问次数、耗时中位数和第 90 百分位。当前作业数乘以最老作业的阶段用时，乘积最大的阶段标记为瓶颈。
- `graph` 展示进行中的作业以及所选时间范围内最近结束的作业经过的阶段。例如，`{"kind":"graph","groupBy":"repo","recent":8}` 显示作业的仓库，并最多列出 8 个已结束的作业。两个选项均可省略，`recent` 的范围为 1–50。
- `timeline` 使用 `hours` 指定的时间范围，按 `laneBy` 字段分组。聚焦或悬停在阶段上可查看详情。
- `rate` 按 `by` 分组统计每个 `bucketMinutes` 分钟时间桶中的事件数。`breakdown` 显示 `by` 中频率最高的 `top` 项。`latest` 支持搜索和自定义 `columns`。`at` 是实际采用的时间戳，`type` 是事件类型，`data` 是完整转发事件。
- 以上三个事件面板使用所选时间范围，支持 `filter`，格式为 `{字段: [允许值]}`。所有字段都必须匹配。同一字段只需精确匹配一个值，包括 JSON 类型。事件字段支持点号路径，可用 `type` 引用 `typeField`。
- 选择任务行或时间线区段即可打开详情，查看阶段记录、ID 别名、计量值和来自多个输入文件的关联事件。详情还可展开事件的 JSON 并打开 HTTP 或 HTTPS 链接。`entity.detail.fields` 可指定概览字段及其顺序。
- 将 `entity.actor` 设置为 `["family", "model", "effort", "role"]` 等字段，即可在进行中的任务行和详情中显示执行方。让事件记录 `repo`，并将它加入 `active.columns`，即可看到各仓库中运行任务的智能体及模型。
- `entity.flags` 为每个标记定义可本地化的 `title` 和事件 `filter`。任一关联事件符合条件时，任务就会获得该标记。`active.columns` 中的 `flags` 可添加专用列。`outcomes` 和 `kpi` 可用 `"by": "flag:reviewed"` 按是否带标记分组，也可用 `"filter": {"flag:reviewed": [true]}` 筛选。
- `kpi.tiles` 的 `metric` 可用 `successRate`、`closed`、`medianDuration`、`measurePerSuccess` 或 `eventCount`。各指标与前一个等长的时间窗口比较，`better` 可设为 `higher` 或 `lower`。完整示例见[英文配置](README.md#configuration)。
- `entity.measures` 可用 `{"tokens":"total"}` 这样的配置汇总实体所关联事件中的数值。`active` 的列和 `timeline` 的详情可以显示这些指标。`rate` 和 `breakdown` 可用 `sum` 指定要汇总的数值字段。
- 在 `entity.expireAfterMinutes` 内未收到关联事件的进行中作业会标为 `lost`。`stages` 仅汇总有实体的结果。`outcomes` 按 `by` 分组，每组一行，省略所有组均为零的结果列，缺少分组值的实体列在最后一组。每项指标显示总量、成功实体的平均值，以及失败、搁置和缺失结束记录的实体用量总和。
- `versions` 按首次观测时间从新到旧排列，显示观测时间、变更、备注、实体数、成功率、耗时、每次成功的平均用量和主要失败原因。长度至少为七个字符的前缀能唯一匹配较长 ID 时，会合并为同一个版本。备注仅作说明，变更事件可计为观测。将 `timeline` 的 `versionMarks` 设为 `true` 可以显示首次观测和变更标记。配置示例见[英文文档](README.md#configuration)。

CLI 运行时约每两秒检查一次 `config.toml`。视图更新有效时，已连接的浏览器会用其重新处理已有事件。无效更新会记入日志，并保留上一次有效视图。其他 CLI 设置在重启后生效。

使用 `--fields` 时，请包含标识、事件类型、时间、标签以及显示或筛选所需的所有顶层字段。上例可使用 `--fields timestamp,type,jobId,runId,title,repo,pipeline,error`。`history_hours` 限制初次连接及重连时回放的历史范围。设为 `0` 可在初次读取时跳过文件中的现有内容。

CLI 和浏览器会优先尝试配置或中继列表中的 localhost 中继。没有可用的 localhost 中继时，两端会改用公共中继。两端公开的发现配置为 `tik-choco-v1` 和 `tik-choco-public-v1`。

## 仪表板开发

```sh
npm ci
npm run dev
```

打开 `http://localhost:5173/tc-livetail/?demo` 查看内置示例。也可点击 **加载 JSONL** 或将文件拖入页面，在本地查看数据。去掉 `?demo` 即可使用实时连接。在 **设置** 中可切换英语、日语或简体中文，以及浅色或深色主题。界面会保存选择，并遵循系统的减少动态效果设置。

打开 `http://localhost:5173/tc-livetail/?demo#entity=job-012` 可直接查看示例任务。详情将在历史事件加载后显示。

## 测试

在仓库根目录运行以下命令。

```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo test --manifest-path cli/Cargo.toml --locked
npm run typecheck
npm run lint
npm test
npm run build
```

当 `PATH` 中有 Cargo 时，协议测试会从 Rust fixture 生成测试向量，验证两个方向的互操作，包括带 mistl 委托的浏览器证明。没有 Cargo 时也可以运行仪表板测试。运行 `LIVETAIL_REQUIRE_RUST=1 npm test` 可像 CI 一样强制执行 Rust 互操作测试。

[Playwright 冒烟测试脚本](scripts/smoke.mjs)可以检查实时配对和演示模式。请先启动 Vite，再从仓库根目录运行以下命令。

```sh
export PATH="$HOME/.cargo/bin:$PATH"
cargo build --manifest-path cli/Cargo.toml --locked
smoke_deps=$(mktemp -d)
npm install --prefix "$smoke_deps" --no-save playwright-core
"$smoke_deps/node_modules/.bin/playwright-core" install chromium
NODE_PATH="$smoke_deps/node_modules" node scripts/smoke.mjs live
NODE_PATH="$smoke_deps/node_modules" node scripts/smoke.mjs demo
```

实时测试使用独立配置和合成日志启动 CLI，核对配对信息，并确认新增事件显示在仪表板上。两种模式的第二个参数都可指定仪表板地址。演示测试的第三个参数可指定截图路径，默认将 `livetail-demo.png` 保存到系统临时目录。

## 安全

- 请妥善保管配对码，并在核对确认码和指纹后批准配对。
- 请使用可信的仪表板。同源脚本可读取配对记录并使用签名密钥。mistseed 将新身份的 PKCS#8 私钥保存在 localStorage 中，同源脚本或浏览器配置文件的副本可以提取密钥。
- 请按接收方的权限选择转发字段。撤销配对会阻止后续访问，接收方仍可保留已收到的数据。
- Nostr 中继用于发现和信令。端到端加密保护 Livetail 消息内容，连接元数据和可用性取决于通信路径。

握手、兼容性和威胁模型见 [协议 v1](docs/protocol.md)。项目采用 [MPL 2.0](LICENSE) 许可证。
