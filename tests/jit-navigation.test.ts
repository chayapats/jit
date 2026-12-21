import { expect, test } from "bun:test";
import { addressOf, destinationAt, fragmentId, type Destination } from "../src/s16/web/navigation";

test("one address format for direct navigation, history and reload", () => {
  const routes: Destination[] = [
    { kind: "chat", id: "conversation" }, { kind: "search" }, { kind: "computers" }, { kind: "connections" },
    { kind: "artifacts", id: null }, { kind: "artifacts", id: "my-file" }, { kind: "memory", id: "claim_1" },
    { kind: "routines", id: "schedule" }, { kind: "bots", page: { kind: "list" } },
    { kind: "bots", page: { kind: "new" } }, { kind: "bots", page: { kind: "bot", id: "writer" } },
  ];
  for (const route of routes) {
    const url = new URL(addressOf(route, "pending"), "https://fixture.invalid");
    expect(destinationAt(url, () => "unexpected")).toEqual(route);
    expect(url.hash === "#pending").toBe(route.kind === "chat");
  }
  expect(destinationAt({ pathname: "/s16", hash: "" }, () => "fresh")).toEqual({ kind: "chat", id: "fresh" });
  for (const hash of ["#conversation-main", "#browser-card-values-1", "#oauth=abc", "#skill-command=xyz", "#../../", "#" + "a".repeat(129)]) {
    expect(fragmentId(hash)).toBeUndefined();
  }
  expect(fragmentId("#request-id")).toBe("request-id");
});

test("prefilled review data never enters a shareable address", () => {
  expect(addressOf({ kind: "connections", seed: { kind: "github", endpoint: null, label: "private", conversationId: "c", requestId: "r" } })).toBe("/s16/connections");
  expect(addressOf({ kind: "routines", id: null, seed: { conversationId: "c", instruction: "private", nonce: 1 } })).toBe("/s16/routines");
});
