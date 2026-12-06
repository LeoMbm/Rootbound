# Rootbound Studio — local session proof

This isolated macOS Electron lab is a capability experiment, not a second production runtime. It does not import, read or send messages to consumer ChatGPT conversations. It proves a different route: user-authorized ChatGPT plan usage through the official Sign in with ChatGPT DevKit, with Rootbound-owned text sessions, exact local session IDs, real response deltas and persisted completed history. No project files, command tools, native Teams calls, automatic dispatch, background requests or API keys. Requests only start on Send. Each successful inference consumes the connected plan's applicable allowance; eligibility and model access must be tested. The live OAuth flow and inference are not exercised by CI.

## Run locally

Keep the DevKit separate from the installed Rootbound runtime. These commands use the upstream revision reviewed for the SDK interface (Node 22.12+ and macOS 14+ per upstream):

```bash
git clone https://github.com/openai/sign-in-with-chatgpt-devkit.git "$HOME/rootbound-siwc-devkit-test"
cd "$HOME/rootbound-siwc-devkit-test"
git checkout --detach 0a36fefeb913055c8c7a1a29b63d82b96b2e841a
npm ci
npm run build -w @siwc/local

cd "$HOME/rootbound-teams-test"
git switch design/orchestration-v1
git pull --ff-only
node test/studio-session-proof.mjs
ROOTBOUND_SIWC_DEVKIT="$HOME/rootbound-siwc-devkit-test" \
  "$HOME/rootbound-siwc-devkit-test/node_modules/.bin/electron" "$PWD/labs/studio-session-proof"
```

If the DevKit checkout already exists, fetch and check out the pinned revision instead of cloning over it. If Electron was not hoisted, use the installed binary in its `examples/paste-perfect/node_modules/.bin` directory. Only use the reviewed checkout. Do not copy tokens or provide credentials in a shell command. The OAuth flow opens the official authorization page and requests explicit plan usage consent.

1. Click Connect ChatGPT, authorize the account and plan if offered. A connected account or model catalog is not proof of inference.
2. Select an available model. Create Alpha, send "Remember the word ALPHA. Reply with ALPHA." Observe actual streamed chunks and Completed.
3. Create Beta using the same model, send "Remember the word BETA. Reply with BETA." Select Alpha while Beta receives; no deltas should appear in Alpha.
4. Close and reopen the lab; click Refresh models if necessary. Select Alpha and send "What word did I ask you to remember?" Then select Beta and send the same question. Inspect the two separate histories and the chunk counts. Results should be ALPHA and BETA, respectively. If not, report actual output; no synthetic success.
5. Optional: stop a running request, or close the lab before completion and reopen it. The pending turn must become interrupted and must not be automatically resent. Failed or interrupted replies are excluded from later completed conversation context.

The proof stores credentials using the official SDK with Electron safeStorage, in a distinct local app data folder (`~/Library/Application Support/Rootbound Studio Session Proof`). The separate local JSON journal contains the typed prompts, completed answers, model, profile ID and turn metadata, not OAuth tokens. Its access mode is 0600; transcript data is not encrypted by the lab. Only use non-sensitive diagnostic prompts. Disconnect revokes/disconnects the selected SDK profile; the local diagnostic history remains. Use the OS to delete that separate lab directory if you choose to discard the diagnostic history. Do not delete the Rootbound application data directory.

## Acceptance and next step

CI tests only the journal contract and syntax. A live macOS run is needed to validate authorization, model access, actual streaming and targeted follow-ups with the selected account. This lab uses the DevKit's public Responses streaming API with locally reconstructed completed message history, not Codex App Server. It does not prove Codex tool execution, multi-agent concurrency, integration into MCP, or consumer chat import. If it passes, next integrate a separately authorized Codex App Server adapter using OpenAI's documented provider configuration and exact thread/turn IDs, while preserving the Native Chat path. Do not read the SDK's encrypted credentials directly to bypass its API.

Official references:
- https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt
- https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server
- https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations
- https://github.com/openai/sign-in-with-chatgpt-devkit/tree/0a36fefeb913055c8c7a1a29b63d82b96b2e841a
