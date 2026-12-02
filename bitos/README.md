<!-- SPDX-License-Identifier: GPL-2.0-or-later -->
# The `bitos` branch

BitOS's fork of [unkernel](https://github.com/pithings/unkernel): the engine
that boots a BitOS machine in a browser tab. The design is in BitOS's
`docs/design/bitos-tab.md`. `upstream` is `pithings/unkernel`; merge it in
when it moves.

| change | where |
| --- | --- |
| The upstream release toolchain (clang 22, Zig 0.16, Node 26) in a container, for hosts without it or without root | `bitos/build.Dockerfile`, `bitos/build.sh` |
| `fetchRoutes` hands function routes the guest's request body (POST, PUT, PATCH, DELETE, OPTIONS; Content-Length or chunked, up to 8 MiB), and keeps every byte of it | `js/core/net-fetch.ts`, `test/net-fetch-body.test.ts` |
| The BitOS image: Alpine with Node, curl, jq, bash and git baked in, bitos-agentd and bitos-workd, the bot/work/folder accounts, and `bitos-tab`, which pairs the machine through the page's `bitos-claim` host command, hands the page a ticket for the gateway's internet relay (`bitos-net`) and runs the assistant | `guest/distro/bitos/` |

## Build

```sh
bitos/build.sh                                   # ./setup.sh in the container: toolchain, kernel, distros
bitos/build.sh pnpm install
bitos/build.sh pnpm build                        # dist/: the SDK with unkernel.wasm
BITOS_AGENTD=bitos/agentd/bitos-agentd.mjs \
  bitos/build.sh guest/build.sh distro bitos     # vendor/build/distro/bitos.erofs
```

`BITOS_AGENTD` comes from BitOS's `os/agentd/build.sh`, which also writes
`bitos-workd.mjs` next to it. The path has to be inside this checkout to be
visible in the container: copy both files to `bitos/agentd/` (ignored by git).
BitOS's `scripts/publish-tab.sh` then publishes the SDK, the kernel and the
image where its gateway serves them.

## License

As upstream: GPL-2.0-or-later, with the SDK and the page (`js/`, `web/`) under
MIT. The kernel is served to browsers, so this fork stays public.

The image has no `boot-files` record yet, so it is read lazily (a range per
miss) rather than prefetched. Record one once it boots:
`KW_DISTRO_TRACE=1 BITOS_AGENTD=… bitos/build.sh guest/build.sh distro bitos`.
