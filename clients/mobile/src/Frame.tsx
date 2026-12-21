import { Platform, type ViewProps } from "react-native";
import { requireNativeViewManager } from "expo-modules-core";
/** Transient native PNG view shared by two isolated owner surfaces. */
export const Frame = Platform.OS === "ios" ? requireNativeViewManager<ViewProps & { png: string }>("JitScreen") : null;
/** Base64 bridge payload for a bounded memory-only frame. */
export function encode(bytes: Uint8Array) {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 12288) chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 12288))));
  return chunks.join("");
}
