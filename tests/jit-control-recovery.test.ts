import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vmScreenCommands, type VmScreenDevice } from "../src/s15/vm/screen";
import { composedFixture } from "./fixtures/s15-composition";

const message = (requestId: string) => ({ contract: "s15-conversation/v1", requestId,
  conversationId: "conversation", text: "Check the results in my workspace.", continuation: null });
const control = (kind: string, generation: number, payload: object = {}) => ({
  contract: "s16-screen-command/v1", vmId: "vm", requestId: crypto.randomUUID().replaceAll("-", ""), kind, generation, ...payload,
});
const fixture = (device: VmScreenDevice, blocked?: { entered(): void; wait: Promise<void> }) =>
  composedFixture("default", false, undefined, o => ({
    ...o, computers: { idleStopMs: 1800000, sweepMs: 0 }, screen: {},
    ...(blocked ? { model: { ...o.model, scripted: route => {
      const model = o.model.scripted!(route);
      return { ...model, async *stream(request, call) {
        blocked.entered(); await blocked.wait;
        yield* model.stream(request, call);
      } };
    } } } : {}),
    vm: { ...o.vm, managers: new Map([...o.vm.managers].map(([id, manager]) => [id, Object.assign(manager, { screen: () => device })])) },
  }));

test("reopening the composed service fences owner input and hand-back keeps the named request paused", async () => {
  const f = await fixture({ async unavailable() { return null; }, async capture() { throw Error(); }, async send() { throw Error(); } });
  try {
    const screen = (value: object) => f.service.screen!.command(f.owner, value);
    f.service.conversation.submit(f.owner, message("paused"));
    const path = "/api/s16/client/requests/paused";
    expect((await f.request(path + "/pause", "POST", { version: 0 })).ok).toBe(true);
    const initial = (await screen(control("takeover", 0))).view;
    expect(initial.state).toBe("owner");
    await f.reopen();
    const fenced = await f.service.screen!.view(f.owner, "vm");
    expect(fenced.state).toBe("fenced");
    expect(fenced.generation).toBeGreaterThan(initial.generation);
    expect(() => f.service.screen!.agentInput("vm")).toThrow("takeover_active");
    await expect(screen(control("hand_back", initial.generation, { takeoverId: initial.takeoverId }))).rejects.toThrow("stale_screen");
    await screen(control("hand_back", fenced.generation, { takeoverId: null }));
    await f.service.drain();
    expect((await (await f.request(path)).json()).row.control).toEqual({ state: "paused", version: 1 });
    expect((await f.request(path + "/resume", "POST", { version: 0 })).status).toBe(409);
    expect((await f.request(path + "/stop", "POST", {})).ok).toBe(true);
    expect((await (await f.request(path)).json()).row.state).toBe("stopped");
    expect((await f.request(path + "/resume", "POST", { version: 1 })).status).toBe(409);
  } finally { await f.close(); }
});

// An opt-in, networkless x86 guest. BIOS reads one key per loop. A starts a
// two-second operation. The guest emits only fixed checkpoints on its debug port.
const boot = `
.code16
.global _start
_start:
  xor %ax, %ax
  mov %ax, %ss
  mov $0x7c00, %sp
  sti
  mov $'R', %al
  out %al, $0xe9
read:
  xor %ah, %ah
  int $0x16
  cmp $'a', %al
  jne owner
  mov $'S', %al
  out %al, $0xe9
  mov $0x86, %ah
  mov $0x1e, %cx
  mov $0x8480, %dx
  int $0x15
  jc unexpected
  mov $'D', %al
  out %al, $0xe9
  jmp read
owner:
  cmp $'b', %al
  jne unexpected
  mov $'O', %al
  out %al, $0xe9
  jmp read
unexpected:
  mov $'X', %al
  out %al, $0xe9
  jmp read
.org 510
.word 0xaa55
.org 1474560
`;

(process.env.JIT_QEMU_SCREEN_TESTS === "1" ? test : test.skip)("Stop during a busy QEMU guest retains the fence until independent guest settlement", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "jit-screen-"));
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let f: Awaited<ReturnType<typeof fixture>> | undefined;
  const start = () => Bun.spawn(["qemu-system-x86_64", "-accel", "tcg", "-m", "32M", "-display", "none", "-nic", "none",
    "-no-reboot", "-serial", "none", "-monitor", "none", "-boot", "a", "-drive", "file=guest.img,format=raw,if=floppy,readonly=on",
    "-debugcon", "file:checkpoints", "-qmp", "stdio"], { cwd, stdin: "pipe", stdout: "pipe", stderr: "pipe", timeout: 20000 });
  let guest: ReturnType<typeof start> | undefined;
  try {
    expect(Bun.spawnSync(["as", "--32", "-o", "boot.o"], { cwd, stdin: Buffer.from(boot) }).success).toBe(true);
    expect(Bun.spawnSync(["ld", "-m", "elf_i386", "-Ttext", "0x7c00", "--oformat", "binary", "-o", "guest.img", "boot.o"], { cwd }).success).toBe(true);
    guest = start();
    const reader = guest.stdout.getReader();
    let buffer = "";
    async function response() {
      for (;;) {
        while (!buffer.includes("\n")) {
          const { value, done } = await reader.read();
          if (done) throw Error("guest_exited");
          buffer += Buffer.from(value).toString();
        }
        const i = buffer.indexOf("\n"), line = JSON.parse(buffer.slice(0, i));
        buffer = buffer.slice(i + 1);
        if (!line.event) return line;
      }
    }
    const qmp = async (value: object) => {
      guest!.stdin.write(JSON.stringify(value) + "\n"); await guest!.stdin.flush();
      const result = await response(); expect(result).toHaveProperty("return");
      return result.return;
    };
    expect(await response()).toHaveProperty("QMP");
    await qmp({ execute: "qmp_capabilities" });
    const checkpoints = () => readFileSync(join(cwd, "checkpoints"), "utf8");
    async function until(expected: string) {
      for (let i = 0; i < 500 && checkpoints() !== expected; i++) await Bun.sleep(10);
      expect(checkpoints()).toBe(expected);
    }
    await until("R");
    const device: VmScreenDevice = {
      async unavailable() { return (await qmp({ execute: "query-status" })).running ? null : "vm_not_running"; },
      async capture() { throw Error("input_only"); },
      async send(input) { for (const command of vmScreenCommands(input)) await qmp(command); },
    };
    f = await fixture(device, { entered: () => entered.resolve(), wait: release.promise });
    const screen = f.service.screen!, owner = f.owner;
    f.service.conversation.submit(owner, message("stalled"));
    const draining = f.service.conversation.drain();
    await entered.promise;
    const ticket = screen.agentInput("vm");
    ticket.current();
    await device.send({ kind: "key", keys: ["a"] });
    await until("RS");
    const { view } = await screen.command(owner, control("takeover", 0));
    expect(view.state).toBe("settling");
    const press = () => screen.command(owner, control("input", view.generation, { takeoverId: view.takeoverId, input: { kind: "key", keys: ["b"] } }));
    await expect(press()).rejects.toThrow("takeover_settling");
    expect((await f.request("/api/s16/client/requests/stalled/stop", "POST", {})).ok).toBe(true);
    expect(checkpoints()).toBe("RS");
    expect(() => ticket.current()).toThrow("takeover_active");
    await until("RSD");
    ticket.end();
    await press(); await until("RSDO");
    release.resolve(); await draining;
    expect(f.service.conversation.view(owner, "stalled").state).toBe("stopped");
    expect((await screen.view(owner, "vm")).state).toBe("owner");
    await screen.command(owner, control("hand_back", view.generation, { takeoverId: view.takeoverId }));
    await expect(press()).rejects.toThrow("takeover_state_changed");
    expect(checkpoints()).toBe("RSDO");
  } finally {
    release.resolve();
    if (guest) { guest.kill(); await guest.exited; }
    await f?.close();
    rmSync(cwd, { recursive: true, force: true });
  }
}, 30000);
