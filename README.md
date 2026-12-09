# Bullshift Connector

This self-hosted service accepts a private echo request from a paired Bullshift Desktop installation. Gmail, phones and production account routing are planned separately. The prototype uses an isolated, single-user loopback relay for development.

## Try it

1. Install Node.js 24.2 or newer and OpenSSL, then run `npm ci`.
2. Run `npm test` for the local encrypted round trip. Test certificates and tokens are generated for the run.
3. For an interactive run, start the [demo relay](demo/README.md) with two different role tokens. Launch the matching Bullshift Desktop build and open **Private echo**.
4. Exchange the full public certificates directly between the connector host and Desktop. Check their SHA-256 fingerprints through a trusted channel. Keep the corresponding private keys on their respective devices. Follow [connector setup](CONNECTOR.md) to start the service.
5. In Desktop, select the connector certificate and send a short test string through the relay. The forwarded application payload stays encrypted after the relay terminates its WebSocket connection.

The prototype issues one request per mutually authenticated TLS 1.3 connection. The relay can observe endpoints, sizes, timing and availability. It has no endpoint private key. Use separate certificates for the outer relay TLS identity and both inner endpoints.

The debug relay accepts a single pair on loopback. It is not a multi-account backend or an Internet-facing deployment. Desktop and connector keys must be exchanged again if an identity is lost. For the one-device prototype, stop the connector before replacing the trusted Desktop certificate. Storage and access permissions of the connector host remain the operator's responsibility.

[Apache License 2.0](LICENSE)
