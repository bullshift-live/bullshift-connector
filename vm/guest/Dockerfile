FROM alpine:3.22 AS kernel
RUN apk add --no-cache linux-virt kmod && mkdir /boot-files && \
    cp /boot/vmlinuz-virt /boot-files/vmlinuz && \
    version=$(ls /lib/modules) && \
    for module in squashfs virtio_blk virtio_net virtio_console ext4 nf_tables nft_ct nf_conntrack dm_crypt xts; do modprobe -S "$version" --show-depends "$module" || exit 1; done > /tmp/modules && \
    awk '$1 == "insmod" {print $2}' /tmp/modules | while read -r module; do \
      mkdir -p "/boot-files$(dirname "$module")" && cp "$module" "/boot-files$module" || exit 1; \
    done && depmod -b /boot-files "$version"

RUN version=$(ls /lib/modules) && modprobe -S "$version" --show-depends virtio_balloon >/tmp/balloon && \
    awk '$1 == "insmod" {print $2}' /tmp/balloon | while read -r module; do \
      mkdir -p "/boot-files$(dirname "$module")" && cp "$module" "/boot-files$module" || exit 1; \
    done && depmod -b /boot-files "$version"

FROM node:24-alpine3.22 AS service-dependencies
RUN apk add --no-cache openssl
WORKDIR /app
COPY --from=service package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM service-dependencies AS service-build
COPY --from=service tsconfig.json ./
COPY --from=service prisma ./prisma
COPY --from=service src ./src
RUN npm run build && test -f dist/vm-main.js

COPY runtime.cjs /tmp/runtime.cjs
RUN node /tmp/runtime.cjs /runtime

FROM alpine:3.22 AS guest
RUN apk add --no-cache postgresql17 postgresql17-client postgresql-pgvector su-exec blkid cryptsetup e2fsprogs nftables libstdc++ openssl ca-certificates python3 poppler-utils && \
    mkdir -p /data /dev/shm /run/postgresql && chown postgres:postgres /run/postgresql
COPY --from=kernel /boot-files/lib /lib
RUN adduser -S -D -H bullshift
COPY --from=service-build /usr/local/bin/node /usr/local/bin/node
COPY --from=service-build /runtime/ /app/
COPY --from=service scripts/extract-knowledge.py /app/scripts/extract-knowledge.py
COPY init /init
COPY bridge.mjs egress.nft /etc/bullshift/
COPY --from=knowledge schema.sql /etc/bullshift/schema.sql

FROM alpine:3.22 AS pack
RUN apk add --no-cache cpio squashfs-tools
COPY --from=guest / /rootfs/
COPY --from=kernel /boot-files/vmlinuz /out/vmlinuz
COPY --from=kernel /boot-files/lib/modules /bootstrap/lib/modules
COPY boot /bootstrap/init
RUN mkdir -p /bootstrap/bin /bootstrap/dev /bootstrap/sys /bootstrap/proc /bootstrap/newroot && \
    cp /bin/busybox /bootstrap/bin && cp /lib/ld-musl-*.so.1 /bootstrap/lib && \
    for cmd in sh mount modprobe seq sleep switch_root; do ln -s busybox "/bootstrap/bin/$cmd"; done && \
    cd /bootstrap && find . | sort | cpio -o -H newc | gzip -6 > /out/initramfs.gz
RUN mkdir -p /rootfs/proc /rootfs/sys /rootfs/dev /rootfs/tmp /rootfs/run /rootfs/data && \
    echo 'nameserver 10.0.2.3' > /rootfs/etc/resolv.conf && \
    mksquashfs /rootfs /out/rootfs.squashfs -noappend -comp xz -b 256K -processors 1 -mem 64M -no-progress && \
    cd /out && sha256sum vmlinuz initramfs.gz rootfs.squashfs > SHA256SUMS

FROM scratch
COPY --from=pack /out/ /
