# syntax=docker/dockerfile:1
# Multistage: сборка mc из исходников. Alpine (не scratch) — minio-init в
# compose использует shell-скрипт (/bin/sh).
# mc заархивирован MinIO — официальные образы сняты с раздачи.
ARG GO_VERSION=1.24
FROM golang:${GO_VERSION}-alpine AS builder
WORKDIR /build
RUN apk add --no-cache git
COPY . .
RUN go build -trimpath -o /out/mc ./cmd

FROM alpine:3.21
RUN apk add --no-cache ca-certificates
COPY --from=builder /out/mc /usr/bin/mc
ENTRYPOINT ["/usr/bin/mc"]