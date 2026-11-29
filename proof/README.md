# Live proof: the real Desktop pieces against two real member runtimes

What it proves: ONE card above the composer, drawn from the pending QuickBooks approval and the gateway's preview of the same chat (no directive from the
assistant), the native card for that request hidden, and Approve / Reject answering the chat's OWN runtime when two connections are open in the same app.

Real: the member runtime image (`estmere-member:v0234-8fc037444-r3c`, `hermes serve`, the MCP trust gate, the plain approval card), the Desktop's `Thread`, native
approval stack, `composer.top` slot, runtime plugin loader, gateway pool (`requestGatewayForAgent`, `HermesGateway`). Fake: the model (`fakes.py`, scripted: a preview
call, then a write call with NO text before it, the failure of the re-test), the Estie MCP server (`fakes.py`: a recorded preview from `tests/fixtures`, a write that
only logs), Electron (`harness/live.tsx` hands the app two sockets). Nothing is sent to QuickBooks or anywhere else; no credential is involved (the runtimes use a
throwaway dashboard token).

```sh
# 1. two throwaway runtimes from the member image (on the host that has the image); fixtures from tests/fixtures are copied beside fakes.py
mkdir -p /tmp/estmere-v6-proof && cp proof/fakes.py proof/run.sh proof/config.yaml tests/fixtures/je-edit.json tests/fixtures/memo-only.json /tmp/estmere-v6-proof/
docker run -d --name proof-a --user 10000:10000 --tmpfs /opt/data:uid=10000,gid=10000,mode=0755 -v /tmp/estmere-v6-proof:/proof:ro \
  -e HERMES_HOME=/opt/data/lead -e ESTMERE_PROOF_FIXTURE=je-edit   -e HERMES_DASHBOARD_SESSION_TOKEN=proof-token-a -p 127.0.0.1:19309:9119 --entrypoint sh <member image> /proof/run.sh
docker run -d --name proof-b ... -e ESTMERE_PROOF_FIXTURE=memo-only -e HERMES_DASHBOARD_SESSION_TOKEN=proof-token-b -p 127.0.0.1:19310:9119 ...
# 2. the raw protocol, one chat (shows what the runtime really sends: tool.start of the write with no text before it, then the approval)
node proof/drive.mjs 'ws://127.0.0.1:19309/api/ws?token=proof-token-a' approve
# 3. the browser proof (a Hermes checkout at v0.23.4 with node_modules; a pass-through proxy because a headless browser's Origin header is refused)
HERMES_DESKTOP=<checkout>/apps/desktop node scripts/ws-proxy.mjs '19401=ws://127.0.0.1:19309/api/ws?token=proof-token-a' '19402=ws://127.0.0.1:19310/api/ws?token=proof-token-b' &
WS_A=ws://127.0.0.1:19401/api/ws WS_B=ws://127.0.0.1:19402/api/ws CHROME=<chrome> OLD_PLUGIN=releases/0.1.1/plugin.js sh scripts/shoot-live.sh <checkout> <out dir>
```

Four scenarios (`scripts/shoot-live.mjs`): the new plugin with the app's focused chat on the OTHER connection and no directive (one card per chat, native hidden); Approve on
the chat of connection A and Reject on the chat of connection B (afterwards the runtimes' own logs show `choice=once` + the write on A, `choice=deny` + no write on B); no
plugin (the native card as today); release 0.1.1 in the same state (its card has no buttons, and A's log shows `approval.pending` for B's chat id `not in memory`).
