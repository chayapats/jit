import { containsCredential } from "../../security/credentials";
import { ownerInstructionText } from "../../s15/conversation/intent";
import type { ConversationTool } from "../../s15/conversation/types";
import { vmQuote } from "../../s15/vm/host";

/** A method restriction on an already admitted visual control, never permission to start one. */
export function planningMode(message: string): "required" | "optional" | null {
  const text = ownerInstructionText(message);
  const forbidden = /\b(?:no|without|avoid|skip|never|not|don't|don’t)\b[^.,;\n]{0,32}\b(?:code|scripts?|scripting|automation|solvers?|python3?|programs?)\b|(?:ไม่ใช้|ห้าม|งด|ไม่ต้อง|อย่า).{0,30}(?:python|โค้ด|โปรแกรม|สคริปต์|ตัวช่วย)/iu;
  if (forbidden.test(text)) return null;
  // "Click only one tile" constrains the next input. A request to calculate in
  // Python can coexist with mouse-only execution of the resulting sequence.
  if (/\bpython3?\b/iu.test(text)) {
    return /\b(?:may|can optionally|optionally) use python3?\b|\bpython3? (?:is )?optional\b|ใช้\s*python\s*ก็ได้/iu.test(text) ? "optional" : "required";
  }
  const manual = /\b(?:manual(?:ly)?|visual(?:ly)?|screenshots?|mouse|clicks|keys|keyboard)(?: and (?:mouse|keys|clicks))? only\b|\bonly (?:use )?(?:the )?(?:screen|mouse|keyboard|clicks|computer use)\b|(?:หน้าจอ|ภาพ|เมาส์|มือ)เท่านั้น/iu;
  if (manual.test(text)) return null;
  return /\b(?:puzzle|solve|optimi[sz]e|plan|calculate|shortest|fewest|strategy|sequence|maze|moves)\b|วางแผน|คำนวณ|ปริศนา|สั้นที่สุด|น้อยที่สุด|เขาวงกต/iu.test(text) ? "optional" : null;
}

// Runs only in the placed Linux guest. Start with an empty environment and no site,
// user or working-directory imports. Load the numerical modules before sealing.
// No untrusted source is compiled until the kernel filter is active. After that
// there is no open, read, socket, ioctl, process creation, signal or exec syscall.
// Only the existing output pipes are writable. The guest runner owns the wall limit.
const runner = String.raw`
import sys, os, resource, ctypes as c
import collections, itertools, functools, heapq, bisect, math, operator, json, fractions, decimal, statistics, random, re
try:
    for kind, cap in [(resource.RLIMIT_CPU, 3), (resource.RLIMIT_AS, 192 * 1024**2),
                      (resource.RLIMIT_FSIZE, 0), (resource.RLIMIT_CORE, 0)]:
        resource.setrlimit(kind, (cap, cap))
    os.closerange(3, 1048576)
    lib = c.CDLL("libseccomp.so.2")
    lib.seccomp_init.argtypes = [c.c_uint32]
    lib.seccomp_init.restype = c.c_void_p
    lib.seccomp_rule_add.argtypes = [c.c_void_p, c.c_uint32, c.c_int, c.c_uint]
    lib.seccomp_load.argtypes = [c.c_void_p]
    lib.seccomp_syscall_resolve_name.argtypes = [c.c_char_p]
    deny = 0x00050001  # SCMP_ACT_ERRNO(EPERM)
    allow = 0x7fff0000  # SCMP_ACT_ALLOW
    ctx = lib.seccomp_init(deny)
    if not ctx:
        raise RuntimeError
    for name in b"write exit exit_group brk mmap mremap munmap madvise futex clock_gettime rt_sigreturn getrandom getpid".split():
        nr = lib.seccomp_syscall_resolve_name(name)
        if nr < 0 or lib.seccomp_rule_add(ctx, allow, nr, 0) != 0:
            raise RuntimeError
    if lib.seccomp_load(ctx) != 0:
        raise RuntimeError
except BaseException:
    sys.exit(78)
try:
    exec(compile(sys.argv[1], "<plan>", "exec"), {"__name__": "__main__"})
except BaseException as err:
    print(type(err).__name__, file=sys.stderr)
    sys.exit(1)
`;

const error = (content: string) => ({ content, isError: true });

/** An exact shell argument. The planner receives no guest handles, browser objects, files or environment. */
export function planningCommand(source: unknown) {
  if (typeof source !== "string" || !source.trim() || !source.isWellFormed() || source.includes("\0") ||
      Buffer.byteLength(source) > 6144 || containsCredential(source)) return null;
  return "exec /usr/bin/env -i /usr/bin/python3 -ISBu -c " + vmQuote(runner) + " " + vmQuote(source);
}

/** Only a bounded successful stdout is usable as a proposal. Never return the command, cwd or a raw traceback. */
export async function computePlan(guest: ConversationTool, command: string,
    context: Parameters<ConversationTool["definition"]["execute"]>[1]) {
  const result = await guest.definition.execute({ command, timeout: 5000 }, context);
  const detail = result.details as { exitCode?: number; stdout?: string; stderr?: string; timedOut?: boolean; truncated?: boolean } | undefined;
  if (detail?.exitCode === 78) return error("Isolated Python unavailable. Do not bypass isolation.");
  if (!detail || result.isError || detail.exitCode !== 0 || detail.timedOut || detail.stderr || detail.truncated) {
    const reason = detail?.stderr?.trim();
    return error("Python failed (" + (reason && /^[a-zA-Z]{1,30}Error$/.test(reason) ? reason : "execution limit or error") +
      "). Simplify or correct the plan. No screen input sent.");
  }
  const output = detail.stdout?.trim();
  if (!output || Buffer.byteLength(output) > 3072 || containsCredential(output))
    return error("Print a short non-sensitive plan (1 to 3072 bytes). No screen input sent.");
  return { content: JSON.stringify({ proposal: output }), isError: false };
}
