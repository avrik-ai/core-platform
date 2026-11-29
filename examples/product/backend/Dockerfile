# The product's backend (docs/products.md). CORE_PLATFORM_VERSION must equal go.mod's
# github.com/avrik-ai/core-platform/go version; the build fails otherwise, so the pins can't drift.
# GOPROXY and GONOSUMDB are build arguments so a release rehearsal can point them at a local proxy.

FROM golang:1.26@sha256:6e59e17a20f13c102e49d82dffab66d41cffe6c266b225d82794328aea859ab5 AS build
ARG CORE_PLATFORM_VERSION
ARG GOPROXY=https://proxy.golang.org,direct
ARG GONOSUMDB=
ENV CGO_ENABLED=0 GOPROXY=$GOPROXY GONOSUMDB=$GONOSUMDB GOFLAGS=-mod=mod
WORKDIR /src
COPY . .
RUN pinned="$(go list -m -f '{{.Version}}' github.com/avrik-ai/core-platform/go)" \
  && if [ -n "$CORE_PLATFORM_VERSION" ] && [ "$pinned" != "v$CORE_PLATFORM_VERSION" ]; then \
       echo "go.mod requires core-platform/go $pinned, but CORE_PLATFORM_VERSION is $CORE_PLATFORM_VERSION. Change both together." >&2; \
       exit 1; \
     fi \
  && go mod tidy \
  && go vet ./... \
  && go build -trimpath -o /out/backend .

FROM gcr.io/distroless/static-debian12:nonroot@sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab AS runtime
COPY --from=build /out/backend /backend
EXPOSE 8080
ENTRYPOINT ["/backend"]
