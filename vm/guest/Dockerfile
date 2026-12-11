FROM alpine:3.22 AS kernel
RUN apk add --no-cache linux-virt kmod && mkdir /boot-files && \
    cp /boot/vmlinuz-virt /boot-files/vmlinuz && \
    version=$(ls /lib/modules) && \
    for module in virtio_blk ext4; do modprobe -S "$version" --show-depends "$module" || exit 1; done > /tmp/modules && \
    awk '$1 == "insmod" {print $2}' /tmp/modules | while read -r module; do \
      mkdir -p "/boot-files$(dirname "$module")" && cp "$module" "/boot-files$module" || exit 1; \
    done && depmod -b /boot-files "$version"

FROM alpine:3.22 AS guest
RUN apk add --no-cache postgresql17 postgresql17-client postgresql-pgvector su-exec blkid && \
    mkdir -p /data /dev/shm /run/postgresql && chown postgres:postgres /run/postgresql
COPY --from=kernel /boot-files/lib /lib
COPY init /init
COPY --from=knowledge schema.sql /etc/bullshift/schema.sql

FROM alpine:3.22 AS pack
RUN apk add --no-cache cpio
COPY --from=guest / /rootfs/
RUN mkdir -p /out && cd /rootfs && find . | sort | cpio -o -H newc > /tmp/initramfs && gzip -1c /tmp/initramfs > /out/initramfs.gz
COPY --from=kernel /boot-files/vmlinuz /out/vmlinuz
RUN cd /out && sha256sum vmlinuz initramfs.gz > SHA256SUMS

FROM scratch
COPY --from=pack /out/ /
