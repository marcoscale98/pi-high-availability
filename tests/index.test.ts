import assert from "node:assert/strict";
import test from "node:test";

import extension from "../extensions/index.ts";

test("extension exposes provider failover commands only", () => {
  const commands: string[] = [];
  const pi = {
    registerCommand(name: string) {
      commands.push(name);
    },
    on() {},
    appendEntry() {},
  };

  extension(pi as never);

  assert.deepEqual(commands, ["ha", "ha-route", "ha-route-delete"]);
});
