<p align="center">
  <a href="https://opencode.ai">
    <picture>
      <source srcset=".github/assets/logo-ornate-dark.svg" media="(prefers-color-scheme: dark)">
      <source srcset=".github/assets/logo-ornate-light.svg" media="(prefers-color-scheme: light)">
      <img src=".github/assets/logo-ornate-light.svg" alt="OpenCode logo">
    </picture>
  </a>
</p>
<p align="center">开源的 AI Coding Agent。</p>
<p align="center">
  <a href="https://opencode.ai/discord"><img alt="Discord" src="https://img.shields.io/discord/1391832426048651334?style=flat-square&label=discord" /></a>
  <a href="https://www.npmjs.com/package/@opencode/cli"><img alt="npm" src="https://img.shields.io/npm/v/@opencode/cli?style=flat-square" /></a>
  <a href="https://github.com/anomalyco/opencode/actions/workflows/release.yml"><img alt="Build status" src="https://img.shields.io/github/actions/workflow/status/anomalyco/opencode/release.yml?style=flat-square&branch=dev" /></a>
</p>

<p align="center">
  <a href="README.md">English</a> |
  <a href="README.zh.md">简体中文</a> |
  <a href="README.zht.md">繁體中文</a> |
  <a href="README.ko.md">한국어</a> |
  <a href="README.de.md">Deutsch</a> |
  <a href="README.es.md">Español</a> |
  <a href="README.fr.md">Français</a> |
  <a href="README.it.md">Italiano</a> |
  <a href="README.da.md">Dansk</a> |
  <a href="README.ja.md">日本語</a> |
  <a href="README.pl.md">Polski</a> |
  <a href="README.ru.md">Русский</a> |
  <a href="README.bs.md">Bosanski</a> |
  <a href="README.ar.md">العربية</a> |
  <a href="README.no.md">Norsk</a> |
  <a href="README.br.md">Português (Brasil)</a> |
  <a href="README.th.md">ไทย</a> |
  <a href="README.tr.md">Türkçe</a> |
  <a href="README.uk.md">Українська</a> |
  <a href="README.bn.md">বাংলা</a> |
  <a href="README.gr.md">Ελληνικά</a> |
  <a href="README.vi.md">Tiếng Việt</a>
</p>

[![OpenCode Terminal UI](services/site/public/v1/docs/assets/lander/screenshot.png)](https://opencode.ai)

---

### 安装

```bash
# 直接安装 (YOLO)
curl -fsSL https://opencode.ai/v2/install | bash

# 软件包管理器
npm i -g @opencode/cli@latest      # 也可使用 bun/pnpm/yarn
brew install anomalyco/tap/opencode-v2 # macOS 和 Linux（推荐，始终保持最新）
brew install opencode              # macOS 和 Linux（官方 brew formula，更新频率较低）
sudo pacman -S opencode            # Arch Linux (Stable)
paru -S opencode-beta              # Arch Linux (Latest from AUR)
mise use -g opencode               # 任意系统
nix run github:anomalyco/opencode  # Nix
```

> [!TIP]
> 安装前请先移除 0.1.x 之前的旧版本。

### 桌面应用程序 (BETA)

OpenCode 也提供桌面版应用。可从 [opencode.ai/download](https://opencode.ai/download) 下载。

| 平台                  | 下载文件                           |
| --------------------- | ---------------------------------- |
| macOS (Apple Silicon) | `opencode-desktop-mac-arm64.dmg`   |
| macOS (Intel)         | `opencode-desktop-mac-x64.dmg`     |
| Windows               | `opencode-desktop-win-x64.exe`     |
| Linux                 | `.deb`、`.rpm` 或 AppImage         |

```bash
# macOS (Homebrew Cask)
brew install --cask opencode-desktop
```

#### 安装目录

安装脚本将 OpenCode 安装到 `$HOME/.opencode/bin`。

### 本地与自定义模型服务器

在这台电脑上、以默认地址运行的模型服务器，OpenCode 会自动列出它们的模型：

| 服务器    | 默认地址                 |
| --------- | ------------------------ |
| LM Studio | `http://127.0.0.1:1234`  |
| Ollama    | `http://127.0.0.1:11434` |
| vLLM      | `http://127.0.0.1:8000`  |
| llama.cpp | `http://127.0.0.1:8080`  |
| SGLang    | `http://127.0.0.1:30000` |

#### LM Studio

1. 启动 LM Studio 的服务器：**Developer** → **Start Server**，或运行 `lms server start`。
2. 已加载的模型会出现在模型选择器的 **LM Studio** 下，名称是它加载时的标识符；已下载但没有加载的模型不会列出。**集成**对话框的**热门**也列有 LM Studio。
3. LM Studio 为某个模型列出推理选项时，该模型会把它们作为变体提供，所选的值以 `reasoning_effort` 发送。

要连接其他地址的 LM Studio（例如另一台电脑，该电脑的 LM Studio 要开启 **Serve on Local Network**）：

1. 打开**集成**对话框（命令面板 → **连接提供商**），选择 **LM Studio**。
2. 选择连接方式：
   - **Server without an API key**：在 **Server URL** 填入地址，例如 `http://192.168.1.20:1234`。
   - **API key**：服务器要求密钥时使用。**Server URL** 可留空，留空即 `http://127.0.0.1:1234`。
3. 只填主机和端口即可，OpenCode 会自动加上 `/v1`。连接时保存的地址优先于配置文件。

Ollama、vLLM、llama.cpp 与 SGLang 的连接方式相同。地址也可以写在 `opencode.jsonc`，这时要包含 `/v1`：

```jsonc
{
  "providers": {
    "lmstudio": { "settings": { "baseURL": "http://192.168.1.20:1234/v1" } },
  },
}
```

#### 任意 OpenAI 兼容服务器（自定义地址）

其他支持 OpenAI Chat Completions API 的服务器，在 `opencode.jsonc` 中添加为一个提供商：

```jsonc
{
  "providers": {
    "my-server": {
      "name": "My Server",
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "http://127.0.0.1:1235/v1" },
    },
  },
}
```

- `baseURL` 要包含 API 路径，例如 `/v1`。
- OpenCode 会读取服务器的 `/v1/models`，把其中的对话模型列为 `my-server/<模型 ID>`，上下文长度取自列表的
  `context_length`、`context_window`、`max_context_length` 或 `max_model_len`。嵌入、图像与音频模型不会列出。
- 你在 `models` 下自行添加的模型，会保留你给的设置。
- 服务器需要密钥时，在 `settings` 加上 `"apiKey"`，或用 `"env": ["MY_SERVER_API_KEY"]` 指定存放密钥的环境变量。
  密钥以 `Authorization: Bearer <密钥>` 发送；没有密钥时不发送 `Authorization` 标头。
- 使用 OpenAI Responses API 的服务器，改用 `@opencode/ai/providers/openai-compatible/responses`。

> [!NOTE]
> 以地址连接、发现 llama.cpp 与 SGLang、LM Studio 的推理变体，以及列出自定义服务器的模型，都需要 `model_discovery`
> 标志。它在本地与开发版构建中默认开启；在正式版构建中，请设置 `"experimental": { "model_discovery": true }` 或
> `OPENCODE_FLAGS=model_discovery`。

### Agents

OpenCode 内置两种 Agent，可用 `Tab` 键快速切换：

- **build** - 默认模式，具备完整权限，适合开发工作
- **plan** - 只读模式，适合代码分析与探索
  - 默认拒绝修改文件
  - 运行 bash 命令前会询问
  - 便于探索未知代码库或规划改动

另外还包含一个 **general** 子 Agent，用于复杂搜索和多步任务，内部使用，也可在消息中输入 `@general` 调用。

了解更多 [Agents](https://opencode.ai/docs/agents) 相关信息。

### 文档

更多配置说明请查看我们的 [**官方文档**](https://opencode.ai/docs)。

### 参与贡献

如有兴趣贡献代码，请在提交 PR 前阅读 [贡献指南 (Contributing Docs)](./CONTRIBUTING.md)。

### 基于 OpenCode 进行开发

如果你在项目名中使用了 “opencode”（如 “opencode-dashboard” 或 “opencode-mobile”），请在 README 里注明该项目不是 OpenCode 团队官方开发，且不存在隶属关系。

---

**加入我们的社区** [飞书](https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=a53kb082-3aff-41fb-b412-b3e669334f16&qr_code=true) | [X.com](https://x.com/opencode)
