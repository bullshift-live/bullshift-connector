# Desktop echo implementation plan

**Goal** — show a private round trip from a packaged Bullshift Desktop screen to a separately installed connector. **Architecture** — a loopback demonstration relay pairs outbound binary WebSockets. The two endpoints authenticate each other using independently exchanged certificates and carry one short-lived echo request over TLS 1.3. **Stack** — Electron main process, Node TLS, ws, OpenSSL and Node test.

- [x] Create connector.mjs and Dockerfile. Load credentials at runtime, check peer identity before reading requests, bound the message size and deadline. Accept only echo.
- [x] Implement demo/relay.mjs. Bind to loopback, use separate role tokens and tear down both sockets after a disconnect. The demo relay is single-pair and must never be used as an account router.
- [x] Implement a packaged Desktop screen in the client feature branch. Keep keys out of the renderer, pin the connector and display the full device fingerprint.
- [x] Run npm test against the actual connector over the relay. Verify a positive round trip, rejection of a different device and an untrusted connector, expiry and malformed input. Check intercepted relay payloads for a unique marker.
- [x] Build and exercise the Desktop entry point. Commit each repository independently and open linked draft PRs against dev.

Mobile pairing, account routing and Gmail follow this transport milestone; production credentials do not enter this prototype.
