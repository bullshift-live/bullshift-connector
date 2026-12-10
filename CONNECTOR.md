# Connector process

Run the Connector on Node.js 24.2.0 or later. Its CLI entry point uses `import.meta.main`.

## Create and exchange peer certificates

From the repository root on the Connector host, generate its self-signed certificate. The private key file is generated with restricted permissions.

```sh
(umask 077
 mkdir -p connector-certs
 openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 \
   -noenc -days 30 -subj '/CN=localhost' \
   -addext 'basicConstraints=critical,CA:FALSE' \
   -addext 'keyUsage=critical,digitalSignature' \
   -addext 'extendedKeyUsage=serverAuth' \
   -addext 'subjectAltName=DNS:localhost' \
   -keyout connector-certs/connector.key.pem -out connector-certs/connector.cert.pem)
```

Open **View → Local connector** and expand the manual relay settings in Bullshift Desktop. Save the contents of **Device certificate (PEM)** as `connector-certs/desktop.cert.pem` on the Connector host. Compare its SHA-256 fingerprint with the **Device SHA-256 fingerprint** shown in Desktop over a trusted channel before starting the Connector.

```sh
openssl x509 -in connector-certs/connector.cert.pem -noout -sha256 -fingerprint
openssl x509 -in connector-certs/desktop.cert.pem -noout -sha256 -fingerprint
```

Copy the contents of `connector-certs/connector.cert.pem` into the **Connector certificate (PEM)** field in Desktop. Compare the Connector fingerprint over a trusted channel and enter its colon-separated value into **Verified connector SHA-256 fingerprint**. Keep the corresponding private keys on their own hosts.

## Run locally

Start the [local demo relay](demo/README.md) in a separate terminal. In the repository root, run the Connector with the demo token used by that relay.

```sh
npm ci
RELAY_URL=ws://127.0.0.1:8787/connector \
  RELAY_TOKEN=demo-connector \
  KEY_FILE=connector-certs/connector.key.pem \
  CERT_FILE=connector-certs/connector.cert.pem \
  PEER_CERT_FILE=connector-certs/desktop.cert.pem \
  node connector.mjs
```

| Variable | Value |
| --- | --- |
| `RELAY_URL` | Full Connector WebSocket URL, e.g. `wss://relay.example.com/connector`. Loopback tests can use `ws://127.0.0.1:8080/connector`. |
| `RELAY_TOKEN` | Bearer token provisioned for the Connector by the relay. |
| `KEY_FILE` | Path to the Connector's private key PEM. |
| `CERT_FILE` | Path to the Connector's self-signed certificate PEM with `DNS:localhost` in its SAN. |
| `PEER_CERT_FILE` | Path to the authorized Desktop's self-signed client certificate PEM, obtained out of band. |

The Connector opens only an outbound WebSocket connection. It uses mutual TLS 1.3 through the relay, authorizes the exact Desktop certificate, serves one echo request on each authenticated TLS connection, then reconnects to the relay. SIGTERM and SIGINT stop the process.

Keep the Desktop and Connector clocks synchronized so both certificate validity and request expiry checks succeed.

## Run in Docker

Make the mounted files readable by the container's `node` user, UID 1000. Export `RELAY_URL` and `RELAY_TOKEN` in the launching shell.

```sh
docker build -t bullshift-connector .
docker run --rm --init \
  --env RELAY_URL --env RELAY_TOKEN \
  --env KEY_FILE=/certs/connector.key.pem \
  --env CERT_FILE=/certs/connector.cert.pem \
  --env PEER_CERT_FILE=/certs/desktop.cert.pem \
  --mount "type=bind,src=$PWD/connector-certs,dst=/certs,readonly" \
  bullshift-connector
```

For a host-loopback relay, use the local Node command above. On Linux, you can also add `--network host` to the Docker command to reach that relay at `127.0.0.1`. With the default Docker network, `127.0.0.1` refers to the container.

For a reachable relay with a trusted outer TLS certificate, export the real Connector relay URL and role token in the launching shell. Then start the supplied Compose service.

```sh
export RELAY_URL=wss://relay.example.com/connector
export CONNECTOR_CERT_DIR="$PWD/connector-certs"
docker compose up --build -d
docker compose logs -f connector
```
