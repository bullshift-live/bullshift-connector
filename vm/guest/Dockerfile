FROM alpine:3.22 AS kernel
RUN apk add --no-cache linux-virt kmod && mkdir /boot-files && \
    cp /boot/vmlinuz-virt /boot-files/vmlinuz && \
    version=$(ls /lib/modules) && \
    for module in virtio_blk virtio_net virtio_console ext4 nf_tables nft_ct nf_conntrack; do modprobe -S "$version" --show-depends "$module" || exit 1; done > /tmp/modules && \
    awk '$1 == "insmod" {print $2}' /tmp/modules | while read -r module; do \
      mkdir -p "/boot-files$(dirname "$module")" && cp "$module" "/boot-files$module" || exit 1; \
    done && depmod -b /boot-files "$version"

FROM node:24-alpine3.22 AS backend-dependencies
RUN apk add --no-cache openssl
WORKDIR /app
COPY --from=backend package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM backend-dependencies AS backend-build
COPY --from=backend tsconfig.json ./
COPY --from=backend prisma ./prisma
COPY --from=backend src ./src
RUN npm run build && test -f dist/vm-main.js

FROM alpine:3.22 AS guest
RUN apk add --no-cache postgresql17 postgresql17-client postgresql-pgvector su-exec blkid nftables libstdc++ openssl ca-certificates python3 poppler-utils && \
    mkdir -p /data /dev/shm /run/postgresql && chown postgres:postgres /run/postgresql
COPY --from=kernel /boot-files/lib /lib
RUN adduser -S -D -H bullshift
COPY --from=backend-build /usr/local/bin/node /usr/local/bin/node
COPY --from=backend-build /app/node_modules /app/node_modules
COPY --from=backend-build /app/dist /app/dist
COPY --from=backend-build /app/prisma /app/prisma
COPY --from=backend-build /app/package.json /app/package.json
COPY --from=backend scripts/extract-knowledge.py /app/scripts/extract-knowledge.py
COPY init /init
COPY bridge.mjs egress.nft /etc/bullshift/
COPY --from=knowledge schema.sql /etc/bullshift/schema.sql

FROM alpine:3.22 AS pack
RUN apk add --no-cache cpio
COPY --from=guest / /rootfs/
RUN mkdir -p /out && cd /rootfs && find . | sort | cpio -o -H newc > /tmp/initramfs && gzip -1c /tmp/initramfs > /out/initramfs.gz
COPY --from=kernel /boot-files/vmlinuz /out/vmlinuz
RUN cd /out && sha256sum vmlinuz initramfs.gz > SHA256SUMS

FROM scratch
COPY --from=pack /out/ /
