export function limitMcpResponse(response: Response, budget: { remaining: number }): Response {
  if (!response.body) return response;
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      budget.remaining -= chunk.byteLength;
      if (budget.remaining < 0) throw new Error("MCP response budget exceeded");
      controller.enqueue(chunk);
    },
  }));
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
