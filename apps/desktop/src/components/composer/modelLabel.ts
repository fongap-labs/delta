// Drop the provider prefix for display (anthropic:claude-opus-4-8 → claude-opus-4-8); full id on hover.
export const shortModel = (m: string) => (m.includes(":") ? m.split(":").slice(1).join(":") : m);
