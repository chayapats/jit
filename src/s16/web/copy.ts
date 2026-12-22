export { copy, type Copy } from "../client/copy";
/** A time that the owner acts on, in their own time zone and the page's language. */
export const shortTime = (at: number) => new Date(at).toLocaleString(document.documentElement.lang || undefined, { dateStyle: "medium", timeStyle: "short" });
