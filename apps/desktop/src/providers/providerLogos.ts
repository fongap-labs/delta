// Provider gallery order (UX-DECISIONS §39): recognition first, long tail behind the
// scroll fold. Keys are Rust provider-authority names; the gallery shows a neutral
// monogram for every provider.

export const PROVIDER_ORDER = [
  "anthropic",
  "openai",
  "meta",
  "openrouter",
  "fireworks",
  "together",
  "zai",
  "kimi",
  "deepseek",
  "mistral",
  "qwen",
  "minimax",
  "xai",
];

export function providerRank(name: string): number {
  const i = PROVIDER_ORDER.indexOf(name);
  return i === -1 ? PROVIDER_ORDER.length : i;
}
