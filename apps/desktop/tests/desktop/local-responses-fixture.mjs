export function sendResponses(response, model, text, id = "terminal_fixture") {
  const part = { type: "output_text", text, annotations: [] };
  const item = {
    id: "msg_" + id,
    type: "message",
    role: "assistant",
    status: "completed",
    content: [part],
  };
  const result = { id: "resp_" + id, model, object: "response" };
  const index = { output_index: 0, content_index: 0, item_id: item.id };
  const events = [
    {
      type: "response.created",
      response: { ...result, status: "in_progress", output: [] },
    },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { ...item, status: "in_progress", content: [] },
    },
    {
      type: "response.content_part.added",
      ...index,
      part: { ...part, text: "" },
    },
    { type: "response.output_text.delta", ...index, delta: text },
    { type: "response.output_text.done", ...index, text },
    { type: "response.output_item.done", output_index: 0, item },
    {
      type: "response.completed",
      response: {
        ...result,
        status: "completed",
        output: [item],
        usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
      },
    },
  ];
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.end(
    events
      .map(
        (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
      )
      .join(""),
  );
}
