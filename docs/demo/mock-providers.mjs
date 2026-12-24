// Local stand-ins for the Anthropic and OpenAI APIs, used only to record the README demo.
// Opus reads a file and then runs out of quota; GPT gets the "continue" and finishes the job.
import { createServer } from "node:http";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const usage = { input_tokens: 1200, output_tokens: 60 };

async function stream(res, events) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const [event, delay = 0] of events) {
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    if (delay) await sleep(delay);
  }
  res.end();
}

const words = (text) => text.match(/\S+\s*/g);

function anthropicTurn(text, tool) {
  return [
    [{ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "demo", content: [], stop_reason: null, usage } }, 500],
    [{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ...words(text).map((word) => [{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: word } }, 45]),
    [{ type: "content_block_stop", index: 0 }],
    [{ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: tool.name, input: {} } }],
    [{ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } }],
    [{ type: "content_block_stop", index: 1 }],
    [{ type: "message_delta", delta: { stop_reason: "tool_use" }, usage }],
    [{ type: "message_stop" }],
  ];
}

function openaiTurn(id, text, tool) {
  const message = { type: "message", id: `msg_${id}`, role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] };
  const output = [message];
  const events = [
    [{ type: "response.created", response: { id: `resp_${id}`, status: "in_progress", output: [] } }, 500],
    [{ type: "response.output_item.added", output_index: 0, item: { ...message, status: "in_progress", content: [] } }],
    [{ type: "response.content_part.added", item_id: message.id, output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } }],
    ...words(text).map((delta) => [{ type: "response.output_text.delta", item_id: message.id, output_index: 0, content_index: 0, delta }, 45]),
    [{ type: "response.output_item.done", output_index: 0, item: message }],
  ];
  if (tool) {
    const call = { type: "function_call", id: `fc_${id}`, call_id: `call_${id}`, name: tool.name, arguments: JSON.stringify(tool.input), status: "completed" };
    output.push(call);
    events.push(
      [{ type: "response.output_item.added", output_index: 1, item: { ...call, arguments: "", status: "in_progress" } }],
      [{ type: "response.function_call_arguments.delta", item_id: call.id, output_index: 1, delta: call.arguments }],
      [{ type: "response.function_call_arguments.done", item_id: call.id, output_index: 1, arguments: call.arguments }],
      [{ type: "response.output_item.done", output_index: 1, item: call }],
    );
  }
  events.push([{ type: "response.completed", response: { id: `resp_${id}`, status: "completed", output, usage: { ...usage, total_tokens: 1260 } } }]);
  return events;
}

const calls = { anthropic: 0, openai: 0 };
createServer(async (req, res) => {
  for await (const _ of req);
  const provider = req.url.includes("/messages") ? "anthropic" : "openai";
  const call = ++calls[provider];
  console.log(req.method, req.url, provider, call);
  if (provider === "anthropic") {
    if (call === 1) {
      return stream(res, anthropicTurn("Let me look at the cart first.", { name: "read", input: { path: "cart.js" } }));
    }
    await sleep(900);
    res.writeHead(429, { "content-type": "application/json", "retry-after": "3600" });
    return res.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "Usage limit reached." } }));
  }
  return stream(res, call === 1
    ? openaiTurn(1, "The discount is added instead of subtracted. Fixing it.", {
      name: "edit",
      input: { path: "cart.js", edits: [{ oldText: "price + discount", newText: "price - discount" }] },
    })
    : openaiTurn(call, "Done: `total()` now subtracts the discount."));
}).listen(Number(process.env.PORT ?? 8931), "127.0.0.1");
