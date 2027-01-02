// Tiny MCP client over streamable HTTP against a stateless Shinobi: one JSON-RPC request per call.
export function mcpClient(url) {
  let rid = 0;
  async function rpc(method, params = {}) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method, params }),
    });
    const text = await res.text();
    const line = text.split('\n').find((l) => l.startsWith('data: '));
    const msg = JSON.parse(line ? line.slice(6) : text);
    if (msg.error) throw new Error(`${method}: ${JSON.stringify(msg.error)}`);
    return msg.result;
  }
  async function tool(name, args = {}) {
    const r = await rpc('tools/call', { name, arguments: args });
    const body = r.content?.[0]?.text ?? '';
    if (r.isError) throw new Error(`${name}: ${body}`);
    try { return JSON.parse(body); } catch { return body; }
  }
  return { rpc, tool };
}
