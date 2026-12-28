# syntax=docker/dockerfile:1
# Multistage: сборка mc из исходников, финальный scratch-образ.
# mc заархивирован MinIO — официальные образы сняты с раздачи.
ARG GO_VERSION=1.24
FROM golang:${GO_VERSION}-alpine AS builder
WORKDIR /build
RUN apk add --no-cache git
COPY . .
RUN go build -trimpath -o /out/mc ./cmd

FROM scratch
COPY --from=builder /out/mc /usr/bin/mc
ENTRYPOINT ["/usr/bin/mc"]