# Bullshift Connector

Bullshift Connector runs on a computer you control and accepts a private echo from a paired Bullshift Desktop. The connector opens an outbound connection to the account relay. Both applications verify their peer inside this connection.

## Set up on the same computer

For the automatic Linux preview, use a signed-in Bullshift Desktop build with local connector approval enabled and the **Connect this Desktop app** action. It requires the account relay backend with Desktop session support and an unlocked OS keychain.

1. Open the Bullshift Connector Debian package in the system installer, then launch **Bullshift Connector** from the applications menu.
2. Select **Создать код**. Open **Интеграции → Локальный коннектор** in your signed-in Bullshift app and approve the eight-digit code.
3. In the connector, select **Связать с Desktop на этом компьютере**. In Desktop, select **Интеграции → Локальный коннектор → Подключить это приложение Desktop**, then **Pair on this computer**. Return to the connector to display the comparison code. Confirm in both windows after checking that all four groups match.
4. Keep the connector open. Enter a short test message in Desktop and select **Send private echo**. Desktop obtains its relay address and access from the signed-in session. You can reopen or restart Desktop and send another message while that session is active. Signing out ends that Desktop session’s relay access. The connector stays paired to the account.

The setup window saves the connector identity, credential and trusted Desktop certificate together, encrypted through the OS keychain. The local exchange uses two public certificates under the current OS user's application-data directory. Each application rechecks the selected peer before accepting the comparison. Computers on different hosts can use the manual certificate flow.

## Private Gmail search

In the paired connector window, select **Подключить Gmail через Google** and approve read-only access in your system browser. Open **Private Gmail search** in the paired Bullshift Desktop window. Enter a search such as `from:alice@example.org after:2026/01/01`. Results show dates, subjects and attachment names for up to five messages. The connector keeps its refresh token in its encrypted local profile and asks Google directly on each search. Search works while the connector is running. The application does not sync the mailbox or add search history to Bullshift.

**Отключить Gmail от коннектора** removes the local grant and requests revocation at Google. If Google cannot be reached, the window tells you to check the grant in your Google account. Changing the linked Bullshift account or trusted Desktop certificate requires connecting Gmail again. Cloud Gmail is a separate integration.

### Configure Google for a preview build

The release maintainer supplies a Google OAuth client of type **Desktop app** from a dedicated Google Cloud project with the Gmail API enabled. Use a separate project from cloud Gmail: Google revocation can invalidate grants for other clients in the same project. Configure the consent screen and add the intended test users before testing. Put the downloaded installed-app JSON at `setup/gmail-desktop-client.json` before building. The packager validates the installed-app configuration and copies only its client ID and installed-app secret. The original JSON stays outside the package and git. A build or unpackaged development run can also use `BULLSHIFT_GMAIL_DESKTOP_CLIENT_FILE` with a path to the downloaded file. The distributed Desktop OAuth client identifies the application and is public to anyone with the package. Never substitute web-server credentials or put user tokens there.

The consent flow uses a local callback on 127.0.0.1 and PKCE. The scope is `https://www.googleapis.com/auth/gmail.readonly`. A build without its own Desktop OAuth client shows Gmail as unconfigured. Mail bodies, attachments and snippets are excluded from Google’s partial responses. The connector selects at most three filenames from the first eight nested MIME levels of each match. For public release, follow Google's restricted-scope verification requirements. [Google installed-app OAuth](https://developers.google.com/identity/protocols/oauth2/native-app) · [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes)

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
