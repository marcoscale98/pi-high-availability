import assert from "node:assert/strict";
import test from "node:test";

import extension from "../extensions/index.ts";

test("extension exposes /ha as the only failover command", () => {
  const commands: string[] = [];
  const pi = {
    registerCommand(name: string) {
      commands.push(name);
    },
    on() {},
    appendEntry() {},
  };

  extension(pi as never);

  assert.deepEqual(commands, ["ha"]);
});
