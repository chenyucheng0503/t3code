import * as NodeFS from "node:fs";
import * as NodeReadline from "node:readline";
import * as NodeNet from "node:net";

const record = (text) => NodeFS.appendFileSync(process.env.SUGGESTION_LOG, text + "\n");
if (process.argv.includes("list")) {
  record("mcp list");
  console.log('[{"name":"test","enabled":true}]');
  process.exit(0);
}
const requireMcpOverride = process.argv.includes("mcp_servers.test.enabled=true");
if (
  !process.argv.includes("app-server") ||
  ![
    "features.plugins=false",
    "features.codex_hooks=false",
    "features.hooks=false",
    "features.memories=false",
    "agents.enabled=false",
    "project_doc_max_bytes=0",
    ...(requireMcpOverride ? ["mcp_servers.test.enabled=false"] : []),
  ].every((arg) => process.argv.includes(arg))
)
  process.exit(2);
const args = process.argv.slice(2);
if (
  args.includes("--enable=hooks") ||
  args.includes("--listen") ||
  !args.includes("thread_unload_delay_secs=0") ||
  (requireMcpOverride &&
    (!args.includes("--cloud-skills-snapshot") ||
      args.lastIndexOf("mcp_servers.test.enabled=false") <
        args.indexOf("mcp_servers.test.enabled=true")))
)
  process.exit(5);
if (process.env.EXPECT_SHADOW_HOME === "1") {
  const codexHome = process.env.CODEX_HOME;
  if (
    !codexHome ||
    codexHome === process.env.SOURCE_CODEX_HOME ||
    process.env.HOME !== codexHome ||
    !NodeFS.existsSync(`${codexHome}/auth.json`) ||
    !NodeFS.readFileSync(`${codexHome}/config.toml`, "utf8").includes("project_doc_max_bytes = 0")
  )
    process.exit(7);
}
record("app-server");
let count = 0;
const send = (frame) => console.log(JSON.stringify(frame));
for await (const line of NodeReadline.createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (!method) {
    if (id === "approval") record("approval response");
    continue;
  }
  record(method);
  const reply = (result) => send({ id, result });
  if (method === "initialize")
    reply({
      codexHome: process.cwd(),
      platformFamily: "unix",
      platformOs: "test",
      userAgent: "test/1.0",
    });
  if (method === "thread/start") {
    if (
      !params.ephemeral ||
      params.sandbox !== "read-only" ||
      params.approvalPolicy !== "never" ||
      NodeFS.realpathSync(params.cwd) !== NodeFS.realpathSync(process.cwd()) ||
      !params.baseInstructions
    )
      process.exit(3);
    record(JSON.stringify(params.baseInstructions));
    reply({ thread: { id: String(++count) } });
  }
  if (method === "turn/start") {
    const { threadId } = params;
    if (params.effort !== "low" || params.model !== "gpt-6-luna") process.exit(4);
    record(`turn/start:${threadId}:${params.input.length}`);

    const notify = (method, fields) =>
      send({ method, params: { threadId, turnId: "turn", ...fields } });

    const mode = JSON.parse(params.input[0].text).recentTurns[0].text;
    if (params.serviceTier !== (mode === "managed" ? undefined : "priority")) process.exit(6);
    if (mode === "hang" || mode === "tool") {
      reply({ turn: { id: "turn" } });
      notify("turn/started", { turn: { id: "turn" } });
    }
    const socket = NodeNet.createConnection(Number(process.env.SUGGESTION_PROBE), "127.0.0.1", () =>
      socket.write(process.pid + "\n"),
    );
    if (mode === "tool")
      send({
        id: "approval",
        method: "item/commandExecution/requestApproval",
        params: { threadId, turnId: "turn" },
      });
    else if (mode !== "hang") {
      send({
        id: "unrelated",
        method: "item/commandExecution/requestApproval",
        params: { threadId: "older-thread", turnId: "old" },
      });
      notify("item/agentMessage/delta", { delta: "“运行" });
      notify("item/agentMessage/delta", { delta: "测试”" });
      notify("turn/completed", { turn: { id: "turn", status: "completed" } });
      reply({ turn: { id: "turn" } });
    }
  }
  if (method === "thread/unsubscribe") {
    record(`thread/unsubscribe:${params.threadId}`);
    reply({});
  } else if (method === "turn/interrupt") {
    reply({});
  }
}
