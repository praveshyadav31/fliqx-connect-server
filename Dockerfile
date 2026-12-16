FROM golang:alpine AS builder
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o /fliqxconnect-server .

FROM alpine:3.20
RUN apk --no-cache add ca-certificates
COPY --from=builder /fliqxconnect-server /usr/local/bin/fliqxconnect-server
EXPOSE 8080
CMD ["/usr/local/bin/fliqxconnect-server"]
