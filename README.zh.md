# Livetail

[English](README.md) · [日本語](README.ja.md) · [简体中文](README.zh.md)

Livetail 持续读取本地 JSONL 事件日志，并通过端到端加密将事件发送到已配对的浏览器。Rust CLI 读取文件，基于 Preact 和 TypeScript 的仪表板采用工作台界面，包含任务树、流程图、聊天与请求、主机和配额读数以及计划视图。Livetail 使用 mistlib 的 `nostr_auto` 信令模式，仪表板可作为静态网站部署。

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

点击圆形按钮打开聊天。按钮位于右上角（小屏幕上位于面板切换栏旁）。在聊天顶部的 **搜索项目** 中输入名称的一部分，即可选择项目并向其发送请求。红色数字表示机器人的未读消息数。按 **Esc** 关闭后会保留草稿和附件。**回复** 会引用原消息的片段，并在有任务时关联到原任务的会话。通过回形针按钮添加文件。计划页聊天顶部的 **搜索对话** 可查找所有会话中的消息，并跳转到所选消息。在计划页点击 **添加目标** 开始会话，直接写下你想实现的事，机器人会整理并登记目标、关键结果、路线图事项和任务。讨论后可以点击 **将讨论结果加入计划**。

聊天消息连同引用最多可输入 30,000 个 Unicode 字符。长消息会分成最多 9 条编号请求依次发送，附件随最后一条发送。如果发送中断，重新发送输入框中保留的内容即可从失败处继续。计划页面的聊天在机器人支持长消息后同样最多可发送 30,000 个字符，在此之前最多 2,000 个字符。

可将图片、ZIP 等文件粘贴到输入框、拖到聊天区或通过 **附件** 添加。无法添加时，点击 **附件** 可查看原因。点击已发送的图片可放大查看。每条请求最多可附加 10 个文件，默认每个文件上限为 25 MiB。CLI 在 `requests.jsonl.files/` 中只保存一份相同内容的文件，并将元数据和绝对路径写入收件文件。使用 `--attachments DIR` 指定私有存储目录，使用 `--attachment-max-mb N` 设置单个文件的大小上限（MiB）。详见[附件协议](docs/protocol.md#request-attachments)。

```jsonl
{"timestamp":"2026-01-26T17:00:56.250Z","type":"started","task":"job-001","service":"export"}
```

默认时间戳字段是 `timestamp`，接受 RFC 3339 字符串和非负整数 Unix 时间。低于 1000 亿的整数按秒处理，其余整数按毫秒处理。时间戳缺失或无效时，初次读取优先使用文件修改时间，其他情况使用读取时间。用 `--fields type,task,service` 限制转发的顶层字段。`string_chars` 限制字符串值的长度，包括嵌套字符串，默认为 8192 个字符。可以用 `--max-string-chars 128` 等选项覆盖设置。截断后添加的 `…` 也计入长度上限。CLI 在筛选字段前读取时间戳。

使用同一账号在另一个终端运行以下命令。

```sh
livetail pair
```

1. 在仪表板点击 **菜单 → 连接**，输入 CLI 显示的配对码，再点击 **查找主机**。
2. 核对终端与浏览器上的六位确认码和指纹。确认一致后，在浏览器点击 **批准**，并在终端输入 `y`。
3. 配对后，仪表板会打开私有事件流。稍后可从 **已配对的主机** 列表重新连接。

新配对使用 mistseed 的 Ed25519 身份。在设备上运行 `mistl key pair`，在浏览器的 **菜单 → 设置 → 与 mistl 配对** 中输入配对码，并在设备上批准以获取委托。CLI 会在主机配对时显示已验证的 root DID，并将其记录在配对列表内。`allow_roots` 中列出的 root 会标记为受信任。Livetail 配对仍需双方核对确认码并批准。浏览器会自动使用同源存储中与其 DID 匹配的有效委托。已有配对可继续使用原来的浏览器密钥。Livetail 使用自己保存的身份副本，因此其 DID [可能与同源的其他应用不同](docs/protocol.md#shared-identity-record)。如果在其他应用中重新创建了 Livetail 正在使用的 DID，Livetail 会在重新加载后改用新的 DID。请与各主机和 mistl 重新配对，并在主机上撤销旧的 DID。

请同时升级 CLI 和仪表板。旧版和新版的发现命名空间不同，彼此无法发现。同一浏览器来源下保存的配对与密钥会迁移。配对一旦使用 X25519 与 ML-KEM-768 混合密钥交换连接过，就会拒绝不支持该方式的版本。若要退回这类版本，请重新配对。详见[兼容性规则](docs/protocol.md#compatibility-and-downgrade-rules)。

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
  "typeField": ["type", "action"],
  "time": "timestamp",
  "window": "6h",
  "entity": {
    "id": ["task", "runId"],
    "label": "title",
    "stages": [
      {"name": "queued", "on": ["enqueued"]},
      {"name": "working", "on": ["started"]},
      {"name": "review", "on": ["review_ready"]},
      {"name": "merging", "on": ["merge_started"], "title": {"en": "Merging", "ja": "マージ中", "zh": "合并中"}}
    ],
    "done": {"succeeded": ["merged"], "failed": ["failed"], "parked": ["parked"]},
    "staleAfterMinutes": 30,
    "expireAfterMinutes": 180
  }
}
'''
```

### 仪表板视图（架构 v2）

`view` 是存放在 TOML 字符串中的 JSON 对象，用于指定如何将事件归并为任务。界面布局是固定的。

- `typeField` 指定事件类型字段，默认为 `type`。也可以给出 `["type", "action"]` 这样的数组，使用第一个存在的值，包括显式的 JSON `null`。`time` 指定 RFC 3339 或 Unix 时间戳字段，默认为 `at`。缺失或无效时使用 CLI 附带的时间戳。
- `window` 设置初始时间范围，可选 `5m`、`30m`、`1h`、`6h` 或 `24h`，默认值为 `30m`。浏览器优先使用用户已保存的选择。
- `entity.id` 按优先顺序列出标识字段，默认为 `task`。首个存在的标识用于新任务。一个事件携带多个标识时，这些标识会被关联，即使它们已分别指向两个任务。标识按字段区分。
- `entity.label` 指定任务标题字段，默认为 `name`，使用最新的非空值。
- `entity.stages` 为每个阶段指定进入事件。各阶段可以用 `title` 设置显示名称，支持字符串或以 `en`、`ja`、`zh` 为键的对象。同一阶段的重复事件保留原进入时间。`done` 按结果指定结束事件并结束当前阶段，优先于阶段匹配。配置了多个阶段时，未成功结束的运行若以同一标识回到第一个阶段，则视为恢复运行并重新打开。不同运行应使用唯一标识。按事件时间处理，时间相同则按接收顺序。
- 进行中的任务在当前阶段停留达到 `entity.staleAfterMinutes` 时，会列入问题清单。默认值为 30 分钟。
- 进行中的任务在 `entity.expireAfterMinutes` 内未收到关联事件时，会以 `lost` 结束。每个关联事件都会顺延期限。若之后收到结束事件，则以它的结果和结束时间为准。

未配置 `stages` 和 `done` 时，仪表板使用 `queued`、`started`、`verifying`、`publishing`、`done`、`failed` 等内置事件类型。仪表板忽略 `panels`、`layout`、`entity.detail`、`entity.actor`、`entity.flags` 和 `entity.measures`。

任务树根据 `owner/name` 形式的 `repo` 按仓库分组任务，并显示其执行者。所有页面均由面板组成，并适应浏览器的可视区域，无需滚动页面。在进度页面中，任务、主面板、配额、本机和详情面板共享屏幕且互不重叠，较长的列表在面板内滚动。聊天以浮动窗口显示在面板上方，可拖动标题栏移动，拖动边缘调整大小。使用聊天标题栏中的按钮，可将其嵌入为面板或恢复为浮动窗口。拖动面板顶部的手柄或标题栏，放到另一面板的边缘即可置于该侧，放到中央则交换位置，按 **Esc** 取消。拖动分隔线可调整大小。聚焦手柄或分隔线后也可使用方向键。通过顶部的 **面板布局** 按钮可打开或关闭面板，并恢复默认布局（聊天也会恢复为浮动窗口）。在宽度不超过 850px 或高度不超过 520px 的屏幕上，可通过顶部的切换栏每次显示一个面板（进度页面为 **任务**、**主面板** 和 **运行状态**）。中间面板可在流程图、所选任务的阶段与事件、记录（时间线、问题、费用和最新事件）之间切换。在树中选择组织可查看全部聊天，选择仓库可向该仓库发送请求。选择任务会打开任务阶段和会话，选择执行者会打开其详情和所属任务的会话。可通过聊天历史切换会话，也可加载更早的消息。点击 **发布** 可查看上次合入 main 或部署后推送到 develop 的已结束任务，确认后会发送合并和部署请求。计划视图（`?screen=plan`）展示待决定事项、路线图、目标、任务和计划聊天。该聊天默认嵌入为面板，也可改为浮动窗口。发送请求或修改计划需要已配对的浏览器和 `--inbox`。

右上角的选项卡还可切换到评估（`?screen=review`）、组织（`?screen=org`）和定时（`?screen=schedule`）。评估页面会自动显示所选应用已发布的页面（main）。如果机器人配置了 `develop` 的启动方式，点击 **启动** 后会显示其画面。在桌面端，拖动浮动窗口的边缘，或聚焦手柄后按方向键调整大小。双击手柄可恢复默认大小。所有页面的面板都以相同方式移动和调整大小。浏览器会分别记住各页面中面板的大小和位置，以及进度和计划页面的聊天是否已嵌入。点击 **自动** 可按智能体和模型查看运行中的任务和执行者分布。

定时页面按项目列出重复执行的任务，可以启用或停用任务、更改频率，并选择自动执行到哪一步。要自动合并到 main 或执行部署时，会先请求许可。根据最近 14 天记录生成的建议可以添加或忽略，点击柱状图可查看依据。在 **全部** 中的设置适用于所有没有单独设置的项目。选择项目并切换到 **自定义**，可以指定模型、上限和附加说明。频率弹窗中的更改会在关闭时发送。使用前，机器人需要支持发布[定时任务记录](docs/bot-contract.md#schedule)并执行任务。

这些视图还会读取事件中的固定字段。例如，`model` 和 `branch` 用于描述任务；带有 `kind`、`costUsd`、`turns` 且没有 `type` 的事件记录用量。`type` 为 `log`、`worker`、`step` 或 `message` 的事件提供任务活动和聊天内容，`host` 和 `quota` 提供读数，`plan` 提供计划视图的数据。

CLI 运行时约每两秒检查一次 `config.toml`。视图更新有效时，已连接的浏览器会用其重新处理已有事件。无效更新会记入日志，并保留上一次有效视图。其他 CLI 设置在重启后生效。

使用 `--fields` 时，除标识、事件类型、时间和标签外，还需包含仪表板读取的顶层字段。对于上例，任务和用量事件可使用 `--fields timestamp,type,action,task,runId,title,repo,name,model,branch,stage,kind,result,costUsd,turns,failure`。活动、读数和计划事件还需要各自的字段。`history_hours` 限制初次连接及重连时回放的历史范围，应至少覆盖所使用的仪表板时间范围。设为 `0` 可在初次读取时跳过文件中的现有内容。

CLI 和浏览器会优先尝试配置或中继列表中的 localhost 中继。没有可用的 localhost 中继时，两端会改用公共中继。两端公开的发现配置为 `tik-choco-v1` 和 `tik-choco-public-v1`。

## 仪表板开发

```sh
npm ci
npm run dev
```

打开 `http://localhost:5173/tc-livetail/?demo`，可在工作台中查看分布于多个仓库的虚构任务及其执行者、计划聊天、配额和主机读数。也可点击 **菜单 → 加载 JSONL** 或将文件拖到聊天区以外，在本地查看数据。加载的文件使用默认视图设置。去掉 `?demo` 即可使用实时连接。在 **菜单 → 设置** 中可切换英语、日语或简体中文。主题按钮依次切换自动（跟随系统）、深色和浅色。界面会保存选择，并遵循系统的减少动态效果设置。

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
