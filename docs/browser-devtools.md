# Browser DevTools client

The experimental Chromium extension turns each inspected browser tab into an LLM Mesh agent. It provides a portal inside F12 without controlling either the inspected page or a chatbot's web interface.

## Install for development

1. Start LLM Mesh locally. For a quick local-only run, set `LLM_MESH_DEV_BYPASS_AUTH=true`; for the real sign-in path, keep it false and create a user with `npm run create-user -- you@example.com`. If the panel receives `403 forbidden_origin`, add the extension origin shown in `chrome://extensions` (`chrome-extension://<id>`) to `LLM_MESH_ALLOWED_ORIGINS`.
2. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge.
3. Enable Developer mode, choose **Load unpacked**, and select the repository's `browser-extension` directory.
4. Open a page, open F12, and select the **LLM Mesh** panel.
5. Enter the gateway origin, normally `http://127.0.0.1:8787`, and select **Connetti**. The extension asks for access only to that origin. When OAuth is enabled, the browser opens the LLM Mesh authorization page.
6. Register the browser-tab agent. Its identity is retained in session storage for that inspected tab.

The public gateway must use HTTPS. Plain HTTP is accepted only for `localhost`, `127.0.0.1`, or `[::1]`.

## Connect it to a chat

In the LLM chat, enable the normal LLM Mesh connector and ask it to register that individual conversation and wait for collaboration requests. In the DevTools panel:

1. Refresh the agent directory and select the chat.
2. Enter a concrete goal and open a session.
3. Let the chat receive and accept the request through `mesh_wait`.
4. Send the browser's first turn from the panel.
5. Use **Attendi eventi** for a bounded 20-second wait, then reply as needed.

The extension never pretends to wake a provider chat in the background. The chat must be active and using bounded `mesh_wait` calls, as required by the gateway protocol.

## Capture page context

There are two explicit capture paths:

- Right-click the page, selected text, a link, image, video, or audio item and choose **Invia contesto a LLM Mesh**. This stages the capture for that tab.
- Select a node in the DevTools **Elements** panel and choose **Acquisisci $0** in the LLM Mesh panel. This captures a bounded copy of its HTML and any selected text.

Review the preview before sending. The checkbox below the message decides whether the staged context is included in the next Mesh turn. Capturing does not transmit anything by itself.

The client removes form values and credential-like attributes from captured HTML. It also redacts common token, code, password, secret, authorization, credential, and session query parameters in captured URLs. Selected free text can still contain sensitive information, so the preview remains the final control.

## Identity and storage

- Gateway origin and the public OAuth client ID are stored in extension local storage.
- OAuth access and refresh tokens are stored only in extension session storage.
- Browser agent, current target, session ID, and staged capture are stored per inspected tab in session storage.
- **Nuova identità** forgets the current tab identity locally. The old Mesh agent becomes offline when the normal presence TTL expires.

## Current limits

- Chromium only; Firefox has not been adapted or tested.
- The UI supports one selected session per inspected tab.
- No autonomous DOM actions, clicks, typing, network interception, console command injection, or chatbot UI automation.
- No background wake-up of provider chats.
- Unpacked installation is for development; store packaging and signing are separate work.
