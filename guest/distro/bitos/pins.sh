# SPDX-License-Identifier: GPL-2.0-or-later
# Pinned inputs of the BitOS image (build.sh), sourced: Alpine's (the
# minirootfs and doas, from ../alpine/pins.sh) plus what a BitOS machine
# runs, baked in so that nothing is fetched at boot (a browser cannot reach
# Alpine's mirror, which sends no CORS headers): Node for bitos-agentd and
# bitos-workd, curl and jq for bitos-tab, bash and git for the assistant's
# commands. "FILE SHA256" per line, from main of the same release, with
# their dependencies that the minirootfs lacks (apk fetch --recursive,
# 2026-12-02).
. "$(dirname "${BASH_SOURCE[0]}")/../alpine/pins.sh"
BITOS_APKS="
ada-libs-4.0.0-r0.apk 2abf46b79346803a9dbc5dd6de97ddaab907c662805547bff6c6adc76ebb7362
bash-5.3.9-r1.apk 95f4f976bdf2f4ca18ff41c32916eb6d7b12a0dae12504d55d04427460d6542f
brotli-libs-1.2.1-r0.apk f802b9d5a329c216f02e73607cb8f662c434767e41686367ac0afcf6d0d45d64
c-ares-1.34.9-r0.apk 1bda7f36597a3f6d616b0c8bd25cd611299bf353ec5ee2ae102e97694885c2f1
ca-certificates-20261020-r0.apk 6e3a34ed8b40718f9b9291319f7890638156a3d63807284a66d9672d3a8b1d3e
curl-8.23.0-r0.apk 3748c544ab475033cb028e415858b8a671ca7d43756e0149732c860588882ced
git-2.54.1-r0.apk 6a9dc5e00013a8daecedd1c2951ec16fc69f0e5ade6847db81e86a9e658323b7
git-init-template-2.54.1-r0.apk 9b32dbf05e14b1603b6a4206021dfc9c156382d73e3c3e1a27439e39eef3d116
icu-data-en-78.1-r0.apk 3fa1dfb91a081f73c32a46f6ec054196caa37c9fd9569c433ddf6b29415dcf13
icu-libs-78.1-r0.apk 2393882dcf1e3f5be98696665c3468dd0d2a85cd568d50abd232729863df9738
jq-1.8.2-r0.apk 1c146410d19ea643e81414352bc259ef9d2bf75d8c7208334614cca124a13f43
libcurl-8.23.0-r0.apk 64ae89f6e5d318ed5209778232191806ce49644ce9e09540b7d7830a5330d127
libexpat-2.11.0-r0.apk cf19455af9c5c9dcd3915294d299f743553855519431bba38577b8c4a23c4373
libgcc-15.2.0-r5.apk 369aaa6e9d099a737bad6dd3e6c2fe7bb1547ca26d22b94ee0411228f709b403
libidn2-2.3.8-r0.apk d02ffda4510652f89c5fb89cd2e7ff721afb0c74e7d75476ad60bebe7ac0ae20
libncursesw-6.6_p20260516-r0.apk 51a7aa4b3ec40b144d0801c0544e0a9f62e2a41d04b6067bb5e95786040741c6
libpsl-0.21.5-r3.apk b31e91371425d5f80c1db5cba2a849956b65c802add0b49de844b2ca961aa8da
libstdc++-15.2.0-r5.apk 2302e766d4e4926038ec166ecb85837ee884576115236ddb565e3a5fca4a11d7
libunistring-1.4.2-r0.apk 58abfcbce2459071c505771a572a79953d6043d72b643ed0d5285ca39cdaf85c
ncurses-terminfo-base-6.6_p20260516-r0.apk e0c546b9461bdce206a90bc720cb69aa4628b5a5b8d908c3e5084e00f28f6a9d
nghttp2-libs-1.70.0-r0.apk 7ef451f4dcdc065aa872c2f3c78b9d9bb4348caa5bcc70dee0c9e1fcf8e4c1fd
nodejs-24.22.3-r0.apk e5d0dc9749acedadb08ddd48fab57c1c842e0361dc49e7206269bdd2751e29fc
oniguruma-6.9.10-r0.apk df2b17f23b16edb362db6cc4750c4e51afe91573616c2c123365b94fdec29036
pcre2-10.49-r0.apk 03efd0b29f7f38deb10a9ccb54f56e19683eb7ac27eb1f347e6dbd2e59ea000d
readline-8.3.3-r1.apk 9f0ae0923c02b0d6aba62e9173542b65396ba3f0efefcbf087ea32f1120e7b34
simdjson-4.2.4-r0.apk 8e35f0644c8157c0d5ccdaaf001e70bb6640777b1b680e714e6a453d178829fd
simdutf-9.0.0-r0.apk 336f5dfe8b0f784462cbccb4b58f71c15d64388c784ebca8568c8615b6f3c6b2
sqlite-libs-3.53.4-r0.apk b39d8d73c1208838a436f2d481ba605b52a095f8d6ff781556eafc81cd1a13e9
zstd-libs-1.6.0-r1.apk 923a9b5fffbc8272ce65b67fa7f768a9e3ea55c395b36030dc11635f29645eae
"
