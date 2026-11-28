# The per-person sandbox (M3-7b): a small base, a non-root user, one writable place.
# It holds no credentials and no Morgan code; the runner starts it read-only with no network.
FROM alpine:3.22
RUN adduser -D -u 1000 -h /work sandbox \
 && mkdir -p /work && chown 1000:1000 /work
USER 1000:1000
WORKDIR /work
CMD ["sleep", "infinity"]
