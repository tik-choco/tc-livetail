# Livetail

[English](README.md) · [日本語](README.ja.md) · [简体中文](README.zh.md)

Livetail 持续读取本地 JSONL 事件日志，并通过端到端加密将事件发送到已配对的浏览器。Rust CLI 读取文件，基于 Preact 和 TypeScript 的仪表板显示事件趋势、类型分布、进行中的任务、耗时、失败类别和最新事件。Livetail 使用 mistlib 的 Nostr 信令模式，仪表板可作为静态网站部署。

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

```jsonl
{"timestamp":"2026-01-26T17:00:56.250Z","type":"started","id":"job-001","service":"export"}
```

默认时间戳字段是 `timestamp`，接受 RFC 3339 字符串和非负整数 Unix 时间。低于 1000 亿的整数按秒处理，其余整数按毫秒处理。时间戳缺失或无效时，初次读取优先使用文件修改时间，其他情况使用读取时间。用 `--fields type,id,service` 限制转发的顶层字段，用 `--max-string-chars 128` 限制字符串值的长度。CLI 在筛选字段前读取时间戳。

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
string_chars = 512

view = '''
{
  "typeField": "type",
  "groupBy": ["service"],
  "duration": {"start":"started","end":["finished","failed"],"idField":"id"},
  "failures": {"type":"failed","path":"error.category"}
}
'''
```

配置使用扁平 TOML，`view` 是包含 JSON 的字符串。事件字段支持用点号访问嵌套路径。`groupBy` 用于划分事件类型统计及匹配任务的开始和结束。`history_hours` 限制初次连接和重连时回放的历史范围。设为 `0` 可跳过初次读取时文件中的现有内容。

发现过程使用 mistlib 的默认 Nostr 中继。两端公开的发现配置为 `tik-choco-v1` 和 `tik-choco-public-v1`。

## 仪表板开发

```sh
npm ci
npm run dev
```

打开 `http://localhost:5173/tc-livetail/?demo` 查看内置示例。也可点击 **加载 JSONL** 或将文件拖入页面，在本地查看数据。去掉 `?demo` 即可使用实时连接。在 **设置** 中可切换英语、日语或简体中文，以及浅色或深色主题。界面会保存选择，并遵循系统的减少动态效果设置。

要添加面板，请在 [src/panels/](src/panels/) 默认导出一个接收 `../view` 中 `PanelFrame` 的 Preact 组件。仪表板会自动将其放在已有面板之后。使用公共的 `Panel` 组件和 `useT()` 翻译文本。可参考 [by-type.tsx](src/panels/by-type.tsx)。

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

协议测试每次都从 Rust fixture 生成测试向量，验证两个方向的互操作，包括带 mistl 委托的浏览器证明。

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
