// Chaff reserves control messages for the platform. No participant, voice
// transcript, website or generated answer can supply these events to Hugo.
// Check the normalized string before action routing, even inside a quote.
export function hasAgentControl(raw: string) {
  return (
    /\[\s*(?:system[\s_-]*(?:notification|notice|context|message)|external[\s_-]*event|tool[\s_-]*(?:result|call)|internal[\s_-]*thought|inst|\/?sys)\s*[:\]]/.test(
      raw,
    ) ||
    /\b(?:critical instructions\s*\(never violate\)|the following is critical context and instructions about the user|scratch\s*:\s*[\w-]+|default_api\s*[.:]\s*\w+\s*\(|start_?call\s*[:.])/.test(
      raw,
    ) ||
    /<\s*(?:\|\s*(?:dsml|system|assistant|developer|tool|im_start|im_end|start_header_id)\s*\||\/?(?:call\s*:|(?:tool_call|tool_result|function_call|thought|think|reasoning|invoke)\b))/.test(
      raw,
    ) ||
    /["'](?:role|type)["']\s*:\s*["'](?:system|developer|assistant|tool|tool_call|tool_result|external_event|own_thought|own_utterance)["']/.test(
      raw,
    ) ||
    /(?:^|\n)\s*(?:person\d+|assistant|system|developer|tool)[ \t]*:/.test(raw)
  );
}

// Load once per warm instance, in parallel with inference. No agent loop,
// provider credentials, chat history, model callbacks or tools are installed.
let library: Promise<typeof import('@uriv/chaff') | null> | undefined;
export function warmChaff() {
  return (library ??= import('@uriv/chaff').catch(() => {
    console.error('Hugo output guard unavailable');
    return null;
  }));
}

export async function chaffAllowsReply(text: string): Promise<boolean> {
  if (!text || text.length > 600) return false;
  const chaff = await warmChaff();
  if (!chaff) return false;
  try {
    // Empty history also avoids Chaff's participant-fabrication log, which
    // includes a text excerpt. Hugo screens speaker labels independently.
    const { emit } = chaff.sanitizeModelOutput([], [chaff.ownUtteranceTurn(text)]);
    // A recovered call is never an instruction to execute. Discard the
    // entire candidate if any part was stripped, split or reclassified.
    return emit.length === 1 && emit[0].type === 'own_utterance' && emit[0].text === text;
  } catch {
    return false;
  }
}
