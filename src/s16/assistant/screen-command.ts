import { vmQuote } from "../../s15/vm/host";
import { containsCredential } from "../../security/credentials";

// The ordinary VM shell can see a shared guest. Never expose it to a turn reading
// pixels. Seal the command before parsing any model text. Workspace changes go
// through Jit's anchored file tools, so the shell cannot invalidate a readback.
const launch = String.raw`
import os, sys, resource, ctypes as c
try:
    if os.uname().machine not in ("x86_64", "aarch64"):
        raise RuntimeError
    # The only directory supplied by CHAT is the root of this exact VM attempt.
    cwd = os.getcwd().split("/")
    if len(cwd) != 6 or cwd[:4] != ["", "var", "lib", "jit-work"] or cwd[5] != "chat_" + cwd[4]:
        raise RuntimeError
    os.closerange(3, 1048576)
    for kind, cap in [(resource.RLIMIT_CPU, 5), (resource.RLIMIT_AS, 256 * 1024**2),
                      (resource.RLIMIT_CORE, 0), (resource.RLIMIT_NOFILE, 128)]:
        resource.setrlimit(kind, (cap, cap))
    libc = c.CDLL(None)
    lib = c.CDLL("libseccomp.so.2")
    def check(value):
        if value < 0: raise RuntimeError
        return value
    # Landlock ABI 3 covers truncate as well as creation and replacement.
    abi = check(libc.syscall(444, 0, 0, 1))
    if abi < 3: raise RuntimeError
    mask = c.c_uint64((1 << 15) - 1)
    rules = check(libc.syscall(444, c.byref(mask), c.sizeof(mask), 0))
    class Path(c.Structure):
        _pack_ = 1
        _fields_ = [('access', c.c_uint64), ('parent', c.c_int)]
    def permit(path, access):
        fd = os.open(path, os.O_PATH | os.O_CLOEXEC)
        check(libc.syscall(445, rules, 1, c.byref(Path(access, fd)), 0))
        os.close(fd)
    permit(".", 4 | 8)
    for path in set(os.path.realpath(p) for p in ("/bin", "/usr/bin", "/lib", "/lib64", "/usr/lib")):
        if os.path.isdir(path): permit(path, 1 | 4 | 8)
    if os.path.isfile("/etc/ld.so.cache"): permit("/etc/ld.so.cache", 4)
    check(libc.prctl(38, 1, 0, 0, 0))
    check(libc.syscall(446, rules, 0))
    os.close(rules)
    # No sockets, signals to other processes, ptrace, namespace changes,
    # filesystem mutation, IPC, device control or kernel administration.
    lib.seccomp_init.restype = c.c_void_p
    lib.seccomp_rule_add.argtypes = [c.c_void_p, c.c_uint32, c.c_int, c.c_uint]
    lib.seccomp_load.argtypes = [c.c_void_p]
    lib.seccomp_syscall_resolve_name.argtypes = [c.c_char_p]
    ctx = lib.seccomp_init(0x00050001)
    if not ctx: raise RuntimeError
    for name in b"""read readv pread64 write writev close close_range fstat stat lstat newfstatat statx
        access faccessat faccessat2 lseek getdents64 openat open readlink readlinkat fcntl
        getcwd chdir fchdir brk mmap mremap munmap madvise mprotect futex arch_prctl rseq
        set_tid_address set_robust_list rt_sigaction rt_sigprocmask rt_sigreturn sigaltstack
        clock_gettime gettimeofday time clock_nanosleep nanosleep getrusage times
        getuid geteuid getgid getegid getpid getppid gettid getpgrp getpgid getsid
        getrlimit getrandom uname sysinfo sched_getaffinity sched_yield
        dup dup2 dup3 pipe pipe2 poll ppoll select pselect6 wait4 waitid execve exit exit_group
        restart_syscall umask""".split():
        nr = lib.seccomp_syscall_resolve_name(name)
        if nr >= 0: check(lib.seccomp_rule_add(ctx, 0x7fff0000, nr, 0))
    # Permit only a normal libc fork for foreground pipelines, no namespaces.
    class Compare(c.Structure):
        _fields_ = [('arg', c.c_uint), ('op', c.c_uint), ('a', c.c_uint64), ('b', c.c_uint64)]
    lib.seccomp_rule_add_array.argtypes = [c.c_void_p, c.c_uint32, c.c_int, c.c_uint, c.POINTER(Compare)]
    nr = check(lib.seccomp_syscall_resolve_name(b"clone"))
    check(lib.seccomp_rule_add_array(ctx, 0x7fff0000, nr, 1, c.byref(Compare(0, 4, 0x01200011, 0))))
    nr = check(lib.seccomp_syscall_resolve_name(b"prlimit64"))
    check(lib.seccomp_rule_add_array(ctx, 0x7fff0000, nr, 1, c.byref(Compare(0, 4, 0, 0))))
    check(lib.seccomp_load(ctx))
    os.execve("/bin/bash", ["bash", "--noprofile", "--norc", "-o", "pipefail", "-c", sys.argv[1]],
              {"PATH":"/usr/bin:/bin","LC_ALL":"C.UTF-8","PYTHONDONTWRITEBYTECODE":"1","PYTHONNOUSERSITE":"1"})
except BaseException:
    sys.exit(78)
`;

/** Wrap a bounded command for the already placed Linux VM. Never run it on the controller. */
export function screenCommand(command: unknown): string | null {
  if (typeof command !== "string" || !command.trim() || !command.isWellFormed() || command.includes("\0") ||
      Buffer.byteLength(command) > 8192 || containsCredential(command)) return null;
  return "exec /usr/bin/env -i /usr/bin/python3 -ISBu -c " + vmQuote(launch) + " " + vmQuote(command);
}
