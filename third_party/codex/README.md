# Codex app-server protocol subset

Source [openai/codex at 50c90d2](https://github.com/openai/codex/tree/50c90d2e9294930c2a5ee77eb106498f1e2a096e), release rust-v0.177.4. See the unmodified upstream [LICENSE](LICENSE) and [NOTICE](NOTICE). Only the generated TypeScript leaf declarations used in the client are distributed. There is no vendor binary or editor runtime in this directory.

Generated from the unmodified Linux x86_64 Codex CLI 0.177.4 executable, SHA-256
`3a06dba71debee8e224a2456767df20081b94478eae5341af05a8ba5f132885f`.
The files under types are byte-for-byte outputs of `codex app-server generate-ts` without experimental schemas or formatting. Paths in [SHA256SUMS](SHA256SUMS) are relative to this directory. No upstream files were modified.

To reproduce, verify the executable hash and use an empty home, no network credentials and no formatter on PATH. Run from this directory in Bash.

~~~sh
set -eu
binary=$(command -v codex)
printf '%s  %s\n' 3a06dba71debee8e224a2456767df20081b94478eae5341af05a8ba5f132885f "$binary" | sha256sum -c -
scratch=$(mktemp -d)
mkdir "$scratch/home" "$scratch/out"
env -i PATH=/usr/bin:/bin HOME="$scratch/home" CODEX_HOME="$scratch/home" "$binary" app-server generate-ts --out "$scratch/out"
sha256sum -c SHA256SUMS
for source in types/*.ts types/v2/*.ts; do
  cmp "$source" "$scratch/out/$(realpath --relative-to=types "$source")"
done
~~~

Review the source revision, terms, generated diff, inventory and fixtures together before changing the supported protocol.
