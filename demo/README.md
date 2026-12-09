# Local demo relay

The relay runs on loopback and accepts one connector and one desktop. Start the connector first. The desktop and connector authenticate each WebSocket upgrade with their own bearer token. Once paired, the relay forwards binary messages in both directions. The desktop starts the inner TLS handshake, and the connector and desktop authenticate each other inside that tunnel.

From the connector repository, install the locked dependencies and run the relay in its own terminal with throwaway credentials.

```sh
npm ci
RELAY_CONNECTOR_TOKEN=demo-connector RELAY_DESKTOP_TOKEN=demo-desktop node demo/relay.mjs
```

| Peer | WebSocket URL | Authorization header |
| --- | --- | --- |
| Connector | `ws://127.0.0.1:8787/connector` | `Bearer demo-connector` |
| Desktop | `ws://127.0.0.1:8787/desktop` | `Bearer demo-desktop` |

Set `RELAY_PORT` to change the listening port. For an outer TLS connection, set both `RELAY_TLS_CERT_FILE` and `RELAY_TLS_KEY_FILE` to the relay’s PEM files, use `wss://` in both URLs, and configure both clients to trust that certificate's issuer. Use a certificate valid for the host in the URL. The outer TLS certificate is separate from the certificates the peers use for inner mutual TLS.

The waiting connector has 30 seconds to pair before it is disconnected. The relay accepts binary messages up to 64 KiB with up to 256 KiB queued to each peer. If either peer disconnects or forwarding fails, the relay closes the pair and accepts a new connector.

Use the relay only on a trusted local machine with demo credentials. Plain `ws://` sends the relay bearer tokens in the clear on loopback. Run both clients with outer TLS when testing transport security.
