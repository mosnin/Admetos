FROM golang:1.26-alpine AS build
WORKDIR /build
COPY inspect.go .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /inspect inspect.go

FROM clamav/clamav:stable
COPY --from=build --chmod=0555 /inspect /usr/local/bin/inspect
USER clamav
ENV HOME=/tmp
EXPOSE 8080
HEALTHCHECK NONE
ENTRYPOINT ["/usr/local/bin/inspect"]
CMD []
