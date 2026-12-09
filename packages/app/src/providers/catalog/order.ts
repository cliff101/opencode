// One order for every list that ranks providers: the Popular sections in Settings and the connect dialog, and
// the model pickers.
export const popularProviders = [
  "opencode-go",
  "opencode",
  "google-ai-plan",
  "openai",
  "anthropic",
  "claude-agent",
  "github-copilot",
  "google",
  "openrouter",
  "vercel",
  "lmstudio",
]

// Model servers OpenCode finds running without a saved connection. Found that way, they can still be connected at
// another address or with a key, so the Popular lists keep them.
export const localServers = ["lmstudio", "ollama", "vllm", "llamacpp", "sglang"]
