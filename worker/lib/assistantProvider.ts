/** Adapter for the provider's OpenAI-compatible response dialect.
 *
 * The rest of the assistant consumes only normalized content/tool calls. Provider quirks such as
 * XML pseudo-tool calls and reasoning fields stop at this boundary and are never application data.
 */

export type ProviderToolCall = { id: string; function: { name: string; arguments: string } };

export type NormalizedProviderMessage = {
  content: string | null;
  tool_calls: ProviderToolCall[];
  reasoning_content?: string | null;
};

export function normalizeProviderMessage(response: unknown): NormalizedProviderMessage {
  const message = (
    response as {
      choices?: Array<{
        message?: { content?: string | null; tool_calls?: unknown[]; reasoning_content?: string | null };
      }>;
    }
  )?.choices?.[0]?.message;
  if (!message) throw new Error("provider_invalid_message");
  const content = typeof message.content === "string" ? message.content : null;
  const structured = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  if (structured.length > 0)
    return { content, tool_calls: structured as ProviderToolCall[], reasoning_content: message.reasoning_content };
  const xml = parseXmlToolCalls(content);
  return xml
    ? { content: xml.content, tool_calls: xml.toolCalls, reasoning_content: message.reasoning_content }
    : { content, tool_calls: [], reasoning_content: message.reasoning_content };
}

/** Compatibility fallback for models that emit pseudo-tools in content. It is deliberately kept
 * inside this adapter: the domain/runtime never sees XML and the UI never receives it. */
export function parseXmlToolCalls(
  content: string | null,
): { content: string | null; toolCalls: ProviderToolCall[] } | null {
  if (!content?.includes("<tool_call>")) return null;
  const calls: ProviderToolCall[] = [];
  const callPattern = /<tool_call>\s*([a-z_]+)([\s\S]*?)<\/tool_call>/g;
  for (const match of content.matchAll(callPattern)) {
    const args: Record<string, unknown> = {};
    const argPattern = /<arg_key>\s*([^<]+?)\s*<\/arg_key>\s*<arg_value>([\s\S]*?)<\/arg_value>/g;
    for (const arg of match[2].matchAll(argPattern)) {
      const key = arg[1].trim();
      const raw = arg[2].trim();
      if (raw === "true") args[key] = true;
      else if (raw === "false") args[key] = false;
      else if ((raw.startsWith("[") && raw.endsWith("]")) || (raw.startsWith("{") && raw.endsWith("}"))) {
        try {
          args[key] = JSON.parse(raw);
        } catch {
          args[key] = raw;
        }
      } else args[key] = raw;
    }
    calls.push({ id: `xml_${calls.length + 1}`, function: { name: match[1], arguments: JSON.stringify(args) } });
  }
  if (calls.length === 0) throw new Error("provider_tool_call_format");
  return { content: content.replace(callPattern, "").trim() || null, toolCalls: calls };
}

export function parseProviderJson(content: string | null): unknown | null {
  if (!content) return null;
  const trimmed = content
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}
