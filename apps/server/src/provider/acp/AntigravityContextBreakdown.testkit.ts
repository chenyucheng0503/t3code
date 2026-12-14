// oxlint-disable effecttsgo/node-builtin-import -- fixtures write native SQLite metadata in temporary directories.
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeFS from "node:fs";

const varint = (value: number) => {
  const parts = [];
  while (value >= 128) {
    parts.push((value % 128) + 128);
    value = Math.floor(value / 128);
  }
  return [...parts, value];
};
const f = (id: number, value: number | string | number[]) => {
  if (typeof value === "number") return [...varint(id * 8), ...varint(value)];
  const bytes = typeof value === "string" ? [...new TextEncoder().encode(value)] : value;
  return [...varint(id * 8 + 2), ...varint(bytes.length), ...bytes];
};
const category = (id: number, name: string, items: readonly (readonly [string, number])[]) =>
  f(1, [
    ...f(1, name),
    ...f(2, id),
    ...f(3, 1),
    ...f(
      4,
      items.reduce((sum, [, n]) => sum + n, 0),
    ),
    ...items.flatMap(([key, n]) => f(5, [...f(1, key), ...f(3, n)])),
  ]);
export const nativeGeneration = f(1, [
  ...f(21, "Gemini Neon"),
  ...f(19, "neon"),
  ...f(4, [...f(2, 60), ...f(3, 5), ...f(4, 15), ...f(5, 20)]),
  ...f(
    9,
    f(10, [
      ...f(1, 80),
      ...f(4, 512000),
      ...f(3, [
        ...category(2, "Tools", [
          ["exec", 18],
          ["mcp__git__status", 10],
        ]),
        ...category(4, "MCP", [["git", 2]]),
        ...category(7, "History", [
          ["3872: CHECKPOINT", 5],
          ["3873: PLANNER_RESPONSE", 10],
          ["3874: GENERIC", 25],
          ["3877: SYSTEM_MESSAGE", 10],
        ]),
      ]),
    ]),
  ),
]);
export const legacyGeneration = f(1, [
  ...f(19, "legacy"),
  ...f(16, [...f(1, "Project rules"), ...f(2, "用户规则"), ...f(6, 3)]),
  ...f(8, f(1, "exec")),
  ...f(8, f(1, "mcp_example")),
  ...f(2, [...f(2, "user"), ...f(4, 7)]),
]);
export function seedGeneration(directory: string, id: string, data: number[]) {
  NodeFS.mkdirSync(directory, { recursive: true });
  const db = new NodeSqlite.DatabaseSync(NodePath.join(directory, id + ".db"));
  try {
    db.exec("CREATE TABLE IF NOT EXISTS gen_metadata(idx INTEGER PRIMARY KEY, data BLOB)");
    db.prepare("INSERT INTO gen_metadata(data) VALUES (?)").run(Uint8Array.from(data));
  } finally {
    db.close();
  }
}
