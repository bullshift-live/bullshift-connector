# Bullshift Connector

Bullshift Desktop runs its local integration service and PostgreSQL search index in an isolated Linux guest. Desktop manages the guest image and keeps the data disk across updates. See the [guest build and verification instructions](vm/README.md).

## Paired echo preview

Bullshift Connector runs on a computer you control and accepts a private echo from a paired Bullshift Desktop. The connector opens an outbound connection to the account relay. Both applications verify their peer inside this connection.

## Set up on the same computer

For the automatic Linux preview, use a signed-in Bullshift Desktop build with local connector approval enabled and the **Connect this Desktop app** action. It requires the account relay backend with Desktop session support and an unlocked OS keychain.

1. Open the Bullshift Connector Debian package in the system installer, then launch **Bullshift Connector** from the applications menu.
2. Select **Создать код**. Open **Интеграции → Локальный коннектор** in your signed-in Bullshift app and approve the eight-digit code.
3. In the connector, select **Связать с Desktop на этом компьютере**. In Desktop, select **Интеграции → Локальный коннектор → Подключить это приложение Desktop**, then **Pair on this computer**. Return to the connector to display the comparison code. Confirm in both windows after checking that all four groups match.
4. Keep the connector open. Enter a short test message in Desktop and select **Send private echo**. Desktop obtains its relay address and access from the signed-in session. You can reopen or restart Desktop and send another message while that session is active. Signing out ends that Desktop session’s relay access. The connector stays paired to the account.

The setup window saves the connector identity, credential and trusted Desktop certificate together, encrypted through the OS keychain. The local exchange uses two public certificates under the current OS user's application-data directory. Each application rechecks the selected peer before accepting the comparison. Computers on different hosts can use the manual certificate flow.

## Development

Run `npm ci` and `npm run setup` for the setup window. `npm run setup:linux` builds an AppImage and a Debian package under `release/`. The packaged app connects to `https://api.bullshift.live`. For local development, set `BULLSHIFT_CONNECTOR_TEST_ORIGIN` to an HTTP origin on 127.0.0.1 or [::1]. The unpackaged app uses a separate test profile for this origin.

## Headless echo demo

1. Install Node.js 24.2 or newer and OpenSSL, then run `npm ci`.
2. Run `npm test` for the local encrypted round trip. Test certificates and tokens are generated for the run.
3. For an interactive run, start the [demo relay](demo/README.md) with two different role tokens. Launch the matching Bullshift Desktop build and open **Private echo**.
4. Exchange the full public certificates directly between the connector host and Desktop. Check their SHA-256 fingerprints through a trusted channel. Keep the corresponding private keys on their respective devices. Follow [connector setup](CONNECTOR.md) to start the service.
5. In Desktop, select the connector certificate and send a short test string through the relay. The forwarded application payload stays encrypted after the relay terminates its WebSocket connection.

The prototype issues one request per mutually authenticated TLS 1.3 connection. The relay can observe endpoints, sizes, timing and availability. It has no endpoint private key. Use separate certificates for the outer relay TLS identity and both inner endpoints.

The debug relay accepts a single pair on loopback. It is not a multi-account backend or an Internet-facing deployment. Desktop and connector keys must be exchanged again if an identity is lost. For the one-device prototype, stop the connector before replacing the trusted Desktop certificate. Storage and access permissions of the connector host remain the operator's responsibility.

[Apache License 2.0](LICENSE)
