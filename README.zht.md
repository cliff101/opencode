<p align="center">
  <a href="https://opencode.ai">
    <picture>
      <source srcset=".github/assets/logo-ornate-dark.svg" media="(prefers-color-scheme: dark)">
      <source srcset=".github/assets/logo-ornate-light.svg" media="(prefers-color-scheme: light)">
      <img src=".github/assets/logo-ornate-light.svg" alt="OpenCode logo">
    </picture>
  </a>
</p>
<p align="center">開源的 AI Coding Agent。</p>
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

### 安裝

```bash
# 直接安裝 (YOLO)
curl -fsSL https://opencode.ai/v2/install | bash

# 套件管理員
npm i -g @opencode/cli@latest      # 也可使用 bun/pnpm/yarn
brew install anomalyco/tap/opencode-v2 # macOS 與 Linux（推薦，始終保持最新）
brew install opencode              # macOS 與 Linux（官方 brew formula，更新頻率較低）
sudo pacman -S opencode            # Arch Linux (Stable)
paru -S opencode-beta              # Arch Linux (Latest from AUR)
mise use -g opencode               # 任何作業系統
nix run github:anomalyco/opencode  # Nix
```

> [!TIP]
> 安裝前請先移除 0.1.x 以前的舊版本。

### 桌面應用程式 (BETA)

OpenCode 也提供桌面版應用程式。您可以從 [opencode.ai/download](https://opencode.ai/download) 下載。

| 平台                  | 下載連結                           |
| --------------------- | ---------------------------------- |
| macOS (Apple Silicon) | `opencode-desktop-mac-arm64.dmg`   |
| macOS (Intel)         | `opencode-desktop-mac-x64.dmg`     |
| Windows               | `opencode-desktop-win-x64.exe`     |
| Linux                 | `.deb`, `.rpm`, 或 AppImage        |

```bash
# macOS (Homebrew Cask)
brew install --cask opencode-desktop
```

#### 安裝目錄

安裝腳本將 OpenCode 安裝到 `$HOME/.opencode/bin`。

### 本機與自訂模型伺服器

在這台電腦上、以預設位址執行的模型伺服器，OpenCode 會自動列出它們的模型：

| 伺服器    | 預設位址                 |
| --------- | ------------------------ |
| LM Studio | `http://127.0.0.1:1234`  |
| Ollama    | `http://127.0.0.1:11434` |
| vLLM      | `http://127.0.0.1:8000`  |
| llama.cpp | `http://127.0.0.1:8080`  |
| SGLang    | `http://127.0.0.1:30000` |

#### LM Studio

1. 啟動 LM Studio 的伺服器：**Developer** → **Start Server**，或執行 `lms server start`。
2. 已載入的模型會出現在模型選單的 **LM Studio** 底下，名稱是它載入時的識別名稱；已下載但沒有載入的模型不會列出。**整合**對話框的**熱門**也列有 LM Studio。
3. LM Studio 為某個模型列出推理選項時，該模型會把它們當成變體提供，選擇的值以 `reasoning_effort` 送出。

要連到其他位址的 LM Studio（例如另一台電腦，該電腦的 LM Studio 要開啟 **Serve on Local Network**）：

1. 開啟**整合**對話框（命令選單 → **連線提供者**），選 **LM Studio**。
2. 選擇連線方式：
   - **Server without an API key**：在 **Server URL** 填入位址，例如 `http://192.168.1.20:1234`。
   - **API key**：伺服器要求金鑰時使用。**Server URL** 可留空，留空即 `http://127.0.0.1:1234`。
3. 只填主機和埠即可，OpenCode 會自動加上 `/v1`。連線時存下的網址優先於設定檔。

Ollama、vLLM、llama.cpp 與 SGLang 的連線方式相同。位址也可以寫在 `opencode.jsonc`，這時要包含 `/v1`：

```jsonc
{
  "providers": {
    "lmstudio": { "settings": { "baseURL": "http://192.168.1.20:1234/v1" } },
  },
}
```

#### 任何 OpenAI 相容伺服器（自訂網址）

其他支援 OpenAI Chat Completions API 的伺服器，在 `opencode.jsonc` 加成一個提供者：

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

- `baseURL` 要包含 API 路徑，例如 `/v1`。
- OpenCode 會讀取伺服器的 `/v1/models`，把其中的對話模型列為 `my-server/<模型 ID>`，上下文長度取自清單的
  `context_length`、`context_window`、`max_context_length` 或 `max_model_len`。嵌入、圖片與音訊模型不會列出。
- 你在 `models` 底下自行加入的模型，會保留你給的設定。
- 伺服器需要金鑰時，在 `settings` 加上 `"apiKey"`，或用 `"env": ["MY_SERVER_API_KEY"]` 指定存放金鑰的環境變數。
  金鑰以 `Authorization: Bearer <金鑰>` 送出；沒有金鑰時不送 `Authorization` 標頭。
- 使用 OpenAI Responses API 的伺服器，改用 `@opencode/ai/providers/openai-compatible/responses`。

> [!NOTE]
> 以網址連線、偵測 llama.cpp 與 SGLang、LM Studio 的推理變體，以及列出自訂伺服器的模型，都需要 `model_discovery`
> 旗標。它在本機與開發版建置中預設開啟；在正式版建置中，請設定 `"experimental": { "model_discovery": true }` 或
> `OPENCODE_FLAGS=model_discovery`。

### Agents

OpenCode 內建了兩種 Agent，您可以使用 `Tab` 鍵快速切換。

- **build** - 預設模式，具備完整權限的 Agent，適用於開發工作。
- **plan** - 唯讀模式，適用於程式碼分析與探索。
  - 預設禁止修改檔案。
  - 執行 bash 指令前會詢問權限。
  - 非常適合用來探索陌生的程式碼庫或規劃變更。

此外，OpenCode 還包含一個 **general** 子 Agent，用於處理複雜搜尋與多步驟任務。此 Agent 供系統內部使用，亦可透過在訊息中輸入 `@general` 來呼叫。

了解更多關於 [Agents](https://opencode.ai/docs/agents) 的資訊。

### 線上文件

關於如何設定 OpenCode 的詳細資訊，請參閱我們的 [**官方文件**](https://opencode.ai/docs)。

### 參與貢獻

如果您有興趣參與 OpenCode 的開發，請在提交 Pull Request 前先閱讀我們的 [貢獻指南 (Contributing Docs)](./CONTRIBUTING.md)。

### 基於 OpenCode 進行開發

如果您正在開發與 OpenCode 相關的專案，並在名稱中使用了 "opencode"（例如 "opencode-dashboard" 或 "opencode-mobile"），請在您的 README 中加入聲明，說明該專案並非由 OpenCode 團隊開發，且與我們沒有任何隸屬關係。

---

**加入我們的社群** [飞书](https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=a53kb082-3aff-41fb-b412-b3e669334f16&qr_code=true) | [X.com](https://x.com/opencode)
