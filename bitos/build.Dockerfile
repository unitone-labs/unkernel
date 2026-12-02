# The BitOS build workshop for the unkernel fork: the same toolchain the
# upstream release workflow installs (.github/workflows/release.yml), in a
# container, so a host without clang 22 or Zig 0.16 (and without root) can
# build the kernel bundle and the distro images.
FROM ubuntu:24.04

ARG ZIG_VERSION=0.16.0
ARG NODE_MAJOR=26

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update -q && apt-get install -y -q --no-install-recommends \
      ca-certificates curl gnupg xz-utils git sudo \
      build-essential cmake ninja-build flex bison bc m4 e2fsprogs patch meson pkg-config \
      python3 perl bzip2 zstd erofs-utils lz4 rsync file cpio unzip \
 && install -d -m 0755 /etc/apt/keyrings \
 && curl -fsSL https://apt.llvm.org/llvm-snapshot.gpg.key > /etc/apt/keyrings/apt.llvm.org.asc \
 && echo "deb [signed-by=/etc/apt/keyrings/apt.llvm.org.asc] http://apt.llvm.org/noble/ llvm-toolchain-noble-22 main" \
      > /etc/apt/sources.list.d/llvm-22.list \
 && apt-get update -q && apt-get install -y -q --no-install-recommends clang-22 lld-22 llvm-22 \
 && rm -rf /var/lib/apt/lists/*
ENV PATH=/usr/lib/llvm-22/bin:$PATH

RUN curl -fsSL "https://ziglang.org/download/${ZIG_VERSION}/zig-x86_64-linux-${ZIG_VERSION}.tar.xz" \
      | tar -xJ -C /opt && ln -s /opt/zig-x86_64-linux-${ZIG_VERSION}/zig /usr/local/bin/zig

RUN curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash - \
 && apt-get install -y -q nodejs && rm -rf /var/lib/apt/lists/* \
 && npm install -g pnpm@10

# The host user's uid, so the build's files in the mounted checkout stay theirs.
ARG UID=1000
ARG GID=1000
RUN (getent group $GID || groupadd -g $GID b) && (id -u $UID >/dev/null 2>&1 || useradd -m -u $UID -g $GID b) \
 && echo "$(id -un $UID) ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/builder
USER $UID
WORKDIR /src
