/** Choices for one message. No account, provider, launch options or permission fields cross this boundary. */
export interface ChatChoice { model: string; effort: string }
export interface ChatModel { model: string; efforts: string[] }
export const chatEfforts = ["low", "medium", "high", "xhigh", "max", "ultra"] as const;
const name = /^gpt-\d+(?:\.\d+)?-(?:sol|astra|luna|terra)$/;

/** Accept only a closed, finite list projected from the protected catalog. */
export function chatModels(value: unknown): value is ChatModel[] {
  if (!Array.isArray(value) || !value.length || value.length > 16) return false;
  let count = 0;
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object" || Object.keys(item).length !== 2 || typeof item.model !== "string" ||
        item.model.length > 40 || !name.test(item.model) || seen.has(item.model) ||
        !Array.isArray(item.efforts) || !item.efforts.length || item.efforts.length > chatEfforts.length ||
        item.efforts.some((v: unknown) => !chatEfforts.some(e => e === v)) || new Set(item.efforts).size !== item.efforts.length) return false;
    seen.add(item.model);
    count += item.efforts.length;
  }
  return count <= 64;
}

/** A display label is never accepted as a route identifier. */
export function modelName(id: string) {
  return id.replace(/^gpt-/, "GPT-").replace(/-([a-z])([a-z]+)$/, (_, first, rest) => " " + first.toUpperCase() + rest);
}

/** Use the same label for the composer, review details and picker. */
export function effortName(value: string) {
  return value === "xhigh" ? "XHigh" : value.charAt(0).toUpperCase() + value.slice(1);
}
