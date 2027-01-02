# vti-push-gateway at a fixed commit, unchanged, for the wake test bench
# (binding/README.md, "Waking, part 2: the gateway"). The source and the crates
# are fetched while the image is built; the run needs neither.
FROM rust:1.101-bookworm@sha256:2c873f08f668851095c2df73442a1a3097ba696d5a3ad46b05b52b69cf6b2e19 AS build
ARG GATEWAY_COMMIT=a29632ade0a5467ee46479e56d9ff2964d869e61
# libdbus-sys (pulled in by the keyring backend) builds against the D-Bus headers, as in the gateway's CI
RUN apt-get update && apt-get install -y --no-install-recommends libdbus-1-dev pkg-config && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git init -q . && git fetch -q --depth 1 https://github.com/OpenVTC/vti-push-gateway.git "$GATEWAY_COMMIT" \
 && git checkout -q FETCH_HEAD && test "$(git rev-parse HEAD)" = "$GATEWAY_COMMIT"
RUN cargo build --locked --release && cp target/release/vti-push-gateway /vti-push-gateway

FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c
RUN apt-get update && apt-get install -y --no-install-recommends libdbus-1-3 ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=build /vti-push-gateway /usr/local/bin/vti-push-gateway
ARG GATEWAY_COMMIT=a29632ade0a5467ee46479e56d9ff2964d869e61
LABEL org.real-life.gateway-commit=$GATEWAY_COMMIT
ENTRYPOINT ["/usr/local/bin/vti-push-gateway"]
