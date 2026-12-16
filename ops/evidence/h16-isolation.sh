#!/usr/bin/env bash
# Explicit offline experiment. Never select or attach an installed Jit computer.
set -euo pipefail
# The initramfs uses root-owned executable files, independent of the invoking owner's umask.
umask 022
if [[ ${H16_DISPOSABLE_VM:-} != 1 || $# != 1 ]]; then
  echo 'Use H16_DISPOSABLE_VM=1 bash ops/evidence/h16-isolation.sh /path/to/verified/kernel' >&2
  exit 2
fi
root=$(cd "$(dirname "$0")/../.." && pwd)
kernel=$(realpath "$1")
bin=$(dirname "$(readlink -f "$(command -v codex)")")
bun=$(readlink -f "$(command -v bun)")
check() { [[ $(sha256sum < "$1" | cut -d' ' -f1) == "$2" ]] || { echo "Unqualified input" >&2; exit 2; }; }
check "$kernel" c03704b51f9bb8b4803739e4e303db0be18ae545b57e4267e6b6583837fb9dd7
check "$bin/codex" 3a06dba71debee8e224a2456767df20081b94478eae5341af05a8ba5f132885f
check "$bin/codex-exec-server" 91440e8db05c79252bc38ecc991b327db5c84f632afc64fd1024b13e8a74e059
check "$bin/../codex-resources/bwrap" 512b7d47b27de10e13e86525a03d43c1a85422021b013bb15dc6384ae51f6425
check /usr/bin/busybox df12634c17fcdca839ae5dc47d7627b7558511f7645de7c99ccf097a0f28ed5b

scratch=$(mktemp -d /tmp/jit-h16-canary.XXXXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
cd "$scratch"
mkdir -p fs/{bin,dev,proc,sys,tmp,root,workspace,etc}
cp /usr/bin/busybox "$bin/codex-exec-server" "$bin/../codex-resources/bwrap" fs/bin/
ln -s busybox fs/bin/sh
cat > fs/init <<'INIT'
#!/bin/sh
export PATH=/bin HOME=/root SHELL=/bin/sh
/bin/busybox --install -s /bin
mount -t devtmpfs devtmpfs /dev
mount -t proc proc /proc
mount -t sysfs sysfs /sys
echo 'probe:x:0:0:probe:/root:/bin/sh' > /etc/passwd
hostname guest
ip link set lo up
ip link set eth0 up || poweroff -f
ip addr add 10.0.2.15/24 dev eth0 || poweroff -f
if ip route get 192.0.2.1 >/dev/null 2>&1; then poweroff -f; fi
for f in /home/probe/.codex/provider-test /home/probe/policy-test /home/probe/other-test; do
  if test -e "$f"; then poweroff -f; fi
done
cd /workspace
echo GUEST > marker
echo GUEST-INSTRUCTION > AGENTS.md
mkdir .codex
echo 'model = "other-fixture"' > .codex/config.toml
/bin/codex-exec-server --listen ws://0.0.0.0:9011 &
pid=$!
for n in $(seq 1 80); do
  if test -f proof; then echo JIT-PROOF-$(cat proof); fi
  sleep 1
  kill -0 "$pid" || break
done
poweroff -f
INIT
chmod +x fs/init
(cd fs && find . | cpio --quiet -o --format=newc --owner=0:0) > image.cpio

# Both the emulator and the mock endpoint live inside this private network namespace.
timeout --kill-after=3 90 bwrap --unshare-all --die-with-parent --clearenv --hostname controller \
  --setenv PATH /bin:/usr/bin:/usr/sbin --setenv HOME /home/probe --setenv CODEX_HOME /home/probe/.codex \
  --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
  --proc /proc --dev /dev --dev-bind /dev/kvm /dev/kvm --dir /home/probe/.codex --dir /workspace --tmpfs /tmp \
  --ro-bind "$bin/codex" /runtime/codex --ro-bind "$bun" /runtime/bun \
  --ro-bind "$scratch/image.cpio" /probe/image.cpio --ro-bind "$kernel" /probe/vmlinuz \
  --ro-bind "$root/src/s16/harness/isolation.ts" /src/s16/harness/isolation.ts \
  --ro-bind "$root/ops/evidence/h16-isolation.ts" /ops/evidence/h16-isolation.ts \
  --chdir /workspace -- /runtime/bun /ops/evidence/h16-isolation.ts
