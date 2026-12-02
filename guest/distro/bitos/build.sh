#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
# The BitOS image: vendor/build/distro/bitos.erofs (and bitos.ext4), the
# machine a BitOS account boots in a browser tab (BitOS's
# docs/design/bitos-tab.md). It is the Alpine image (../alpine/build.sh,
# whose steps this follows) with:
#
#   BITOS_APKS (pins.sh)      Node, curl, jq, bash, git and their libraries,
#                             installed at build time like doas
#   /opt/bitos/bin/           bitos-agentd.mjs and bitos-workd.mjs, built by
#                             BitOS (os/agentd/build.sh) and given here as
#                             BITOS_AGENTD=path/to/bitos-agentd.mjs (workd
#                             is next to it); the build stops without them
#   bot (1000), work (1001),  the accounts BitOS Lite has: agentd runs as
#   folder (1100)             bot, the assistant's commands as work, and
#                             /home/bot is shared through folder. There is
#                             no "user": sessions the page opens are root's
#                             unless they name bot or work
#   rootfs/                   /usr/local/sbin/bitos-tab and an inittab that
#                             respawns it; /etc/bitos/gateway
#   /usr/lib/bitos-image      the image's version (BITOS_IMAGE_VERSION, else
#                             today's date as YYYY.MM.DD), which agentd reports

set -euo pipefail

. "$(dirname "$0")/../../lib/env.sh"   # root, build, guest, dl, base_bundle, fetch_verified
. "$guest/lib/stage.sh"                # distro_unpack, install_tree, install_common
. "$guest/lib/image.sh"                # distro_images
. "$guest/distro/bitos/pins.sh"        # ALPINE_*, BITOS_APKS
umask 022
here="$guest/distro/bitos"

agentd="${BITOS_AGENTD:-}"
workd="$(dirname "${agentd:-.}")/bitos-workd.mjs"
# Without agentd there is no BitOS image to make: skipped, so that building
# every distro (./setup.sh, guest/build.sh distro) still works upstream's way.
if [ -z "$agentd" ]; then
	echo "bitos: skipped (BITOS_AGENTD is not set: see bitos/README.md)" >&2
	exit 0
fi
if [ ! -f "$agentd" ] || [ ! -f "$workd" ]; then
	echo "bitos: BITOS_AGENTD must name bitos-agentd.mjs, with bitos-workd.mjs next to it" \
		"(BitOS: os/agentd/build.sh)" >&2
	exit 1
fi
image_version="${BITOS_IMAGE_VERSION:-$(date -u +%Y.%m.%d)}"
ALPINE_APKS="$ALPINE_APKS$BITOS_APKS"

distro_unpack bitos ALPINE   # $stage, $ALPINE_TARBALL
# apk starts with main only. Every apk command that loads the indexes parses
# all of them, and community (21k packages to main's 6k) makes that ~2.7 s
# instead of ~0.65 s under kwemu. Its line moves to /etc/kw-apk-lazy, and
# /etc/kw-apk-enable adds it back the first time something needs it
# (kw-apk-install, kw-qemu).
r="$stage/etc/apk/repositories"
grep '/community$' "$r" > "$stage/etc/kw-apk-lazy" || { echo "alpine: no community line in $r" >&2; exit 1; }
grep -v '/community$' "$r" > "$r.kw" && cat "$r.kw" > "$r" && rm "$r.kw"

install_tree "$guest/distro/alpine/rootfs" "$stage"
install_tree "$here/rootfs" "$stage"
chmod 400 "$stage/etc/doas.d/kw-user.conf"
install -D -m 0644 "$agentd" "$stage/opt/bitos/bin/bitos-agentd.mjs"
install -D -m 0644 "$workd" "$stage/opt/bitos/bin/bitos-workd.mjs"
printf '%s\n' "$image_version" > "$stage/usr/lib/bitos-image"
echo bitos > "$stage/etc/hostname"
install_common "$stage"
echo 'hvc0' >> "$stage/etc/securetty"

# --- doas and sudo ---------------------------------------------------------------
# The image's apk installs the pinned packages (signed: it checks them
# with the image's keys) in a boot of the tree as it is (an uncompressed
# erofs image of it, on the base bundle), and what that changed in the
# root overlay's upper layer (ctime after a stamp: the files, the
# directories they are in, apk's database; deletions as whiteouts) comes
# out as a tar and goes into the tree. apk records a package added from a
# file as pinned to it in /etc/apk/world ("doas><Q1..."): the names stay,
# so that apk upgrade upgrades them. busybox's find has no -cnewer, hence
# stat. mktree.py then gives the new files root:root and the upstream
# epoch, so a rebuild is identical.
gen=bitos-apkgen
if [ ! -f "$base_bundle" ] || ! command -v node >/dev/null; then
	echo "bitos: WARNING: no $base_bundle (kernel/build.sh base) or no node: no doas, no sudo," \
		"so no user: every session is root's" >&2
else
	mkdir "$stage/kw-apks"
	while read -r f sum; do
		[ -n "$f" ] || continue
		fetch_verified "$ALPINE_APKS_URL/$f" "$dl/alpine-apks/$f" "$sum"
		cp "$dl/alpine-apks/$f" "$stage/kw-apks/"
	done <<< "$ALPINE_APKS"
	(KW_DISTRO_FORMATS=erofs KW_EROFS_COMPRESS=none KW_DISTRO_HINT=0 \
		distro_images "$gen" "$stage" "$ALPINE_TARBALL" "alpine-$ALPINE_VERSION") >/dev/null
	u=/run/kw-lower/kw/tmp/upper
	node "$guest/tools/vm-run.ts" "$base_bundle" "$distro_out/$gen.erofs" --timeout 300 \
		--get /tmp/kw-pkgs.tar="$distro_out/$gen.pkgs.tar" --get /tmp/kw-gone="$distro_out/$gen.gone" "
		set -e
		[ -d $u ]
		t=\$(date +%s)
		sleep 1
		apk add -q --no-network --no-cache /kw-apks/*.apk
		addgroup -g 1100 folder
		adduser -D -u 1000 -h /home/bot -s /bin/sh -g 'BitOS bot' bot
		adduser -D -H -u 1001 -h /home/bot -s /bin/bash -G folder -g 'BitOS assistant' work
		addgroup bot folder
		sed -i 's/><.*//' /etc/apk/world
		cd $u
		: > /tmp/kw-list
		: > /tmp/kw-gone
		find . -mindepth 1 ! -path './kw-apks*' | sort | while IFS= read -r p; do
			[ \$(stat -c %Z \"\$p\") -ge \$t ] || continue
			if [ -c \"\$p\" ]; then echo \"\$p\" >> /tmp/kw-gone; else echo \"\$p\" >> /tmp/kw-list; fi
		done
		tar -cf /tmp/kw-pkgs.tar --no-recursion --numeric-owner -T /tmp/kw-list" ||
		{ echo "bitos: installing the packages in the image failed" >&2; exit 1; }
	rm -rf "$stage/kw-apks"
	while read -r p; do rm -rf "${stage:?}/${p#./}"; done < "$distro_out/$gen.gone"
	tar -xpf "$distro_out/$gen.pkgs.tar" -C "$stage" --no-same-owner
	rm -f "$distro_out/$gen".{erofs,tar,id,pkgs.tar,gone}
fi

# --- no "user": the machine's accounts are bot and work (above) -----------------------
[ -d "$stage/home/bot" ] || { echo "bitos: the accounts were not created in the image" >&2; exit 1; }
bitos_owner=(--owner home/bot=1000:1100)

distro_images bitos "$stage" "$ALPINE_TARBALL" "bitos-$image_version-alpine-$ALPINE_VERSION" "${bitos_owner[@]}"
