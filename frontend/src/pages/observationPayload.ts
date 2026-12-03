export type PayloadSection = {
  label: string;
  text?: string;
  children?: PayloadSection[];
};

type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : undefined;
const words = (value: string) => value.replaceAll('_', ' ');
const text = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? 'Unavailable';

function contentSection(label: string, value: unknown): PayloadSection {
  return { label, text: text(value) };
}

function firstInput(value: unknown): PayloadSection[] {
  if (typeof value !== 'string') return [contentSection('Task input', value)];
  const caseFile = /^CASE FILE \(case .+\)$/m.exec(value);
  if (caseFile) {
    const prefix = value.slice(0, caseFile.index).trim();
    return [
      ...(prefix ? [contentSection('Task instructions', prefix)] : []),
      contentSection('Case file', value.slice(caseFile.index)),
    ];
  }
  const document = /^THE WHOLE DOCUMENT FOLLOWS[^\n]*\n+/m.exec(value);
  if (document) {
    return [
      contentSection('Examination brief', value.slice(0, document.index).trim()),
      contentSection('Document OCR input', value.slice(document.index)),
    ];
  }
  const report = /^EARLIER HISTORY$/m.exec(value);
  if (value.startsWith('Write the Report of Investigation of Title') && report) {
    return [
      contentSection('Report-writing task', value.slice(0, report.index).trim()),
      contentSection('Verified case file for the report', value.slice(report.index)),
    ];
  }
  const prefix = /^<document_ocr>$/m.exec(value);
  if (value.startsWith('CLASSIFICATION OCR PREFIX') && prefix) {
    return [
      contentSection('Classification input', value.slice(0, prefix.index).trim()),
      contentSection('Document OCR prefix', value.slice(prefix.index)),
    ];
  }
  return [contentSection('Task input', value)];
}

function messagePart(part: RecordValue, output: boolean): PayloadSection {
  const tool = typeof part.tool === 'string' ? words(part.tool) : 'unknown tool';
  switch (part.kind) {
    case 'tool-call':
      if (part.tool === 'final_result') {
        return contentSection(output ? 'Structured model output' : 'Earlier structured model output', part.arguments);
      }
      return contentSection(`Tool call: ${tool}`, part.arguments);
    case 'tool-return':
      return contentSection(
        `${part.outcome === 'retried' || part.outcome === 'failed' ? 'Tool retry feedback' : 'Tool result'}: ${tool}`,
        part.content,
      );
    case 'retry-feedback':
    case 'retry-prompt':
      return contentSection('Retry feedback', part.content);
    case 'user-prompt':
      return contentSection('Additional input', part.content);
    case 'text':
      return contentSection(output ? 'Model response' : 'Earlier model response', part.content);
    default:
      return contentSection(typeof part.kind === 'string' ? words(part.kind) : 'Message part', part);
  }
}

export function payloadSections(raw: string, direction: 'input' | 'output'): PayloadSection[] {
  let value: RecordValue | undefined;
  try {
    value = record(JSON.parse(raw));
  } catch {
    return [contentSection('Raw captured payload', raw)];
  }
  if (!value) return [contentSection('Raw captured payload', raw)];

  const sections: PayloadSection[] = [];
  const history: PayloadSection[] = [];
  let hasTask = false;
  const addInput = (input: unknown) => {
    if (hasTask) history.push(contentSection('Additional input', input));
    else sections.push(...firstInput(input));
    hasTask = true;
  };
  if (Array.isArray(value.instructions)) {
    for (const instruction of value.instructions) {
      const playbooks = typeof instruction === 'string' && instruction.startsWith('PLAYBOOKS\n');
      sections.push(contentSection(playbooks ? 'Verification playbooks' : 'System instructions', instruction));
    }
  }
  if (Array.isArray(value.messages)) {
    for (const rawMessage of value.messages) {
      const message = record(rawMessage);
      if (!message) continue;
      if (message.role === 'system') sections.push(contentSection('System instructions', message.content));
      else if (message.role === 'user') addInput(message.content);
      else if (Array.isArray(message.parts)) {
        for (const rawPart of message.parts) {
          const part = record(rawPart);
          if (!part) continue;
          if (part.kind === 'system-prompt') sections.push(contentSection('System instructions', part.content));
          else if (part.kind === 'user-prompt' && !hasTask) addInput(part.content);
          else history.push(messagePart(part, false));
        }
      }
    }
  }
  if (history.length) sections.push({ label: `Conversation history (${history.length})`, children: history });
  const tools = Array.isArray(value.tools) ? value.tools : [];
  const runtimeTools = tools.filter(tool => record(tool)?.name !== 'final_result');
  const outputTool = tools.map(record).find(tool => tool?.name === 'final_result');
  if (runtimeTools.length) {
    sections.push({
      label: `Available tools (${runtimeTools.length})`,
      children: runtimeTools.map(tool => {
        const name = record(tool)?.name;
        return contentSection(typeof name === 'string' ? words(name) : 'Tool definition', tool);
      }),
    });
  }
  const responseSchema = value.output_schema ?? outputTool?.parameters;
  if (responseSchema != null) sections.push(contentSection('Output schema', responseSchema));
  if (outputTool?.parameters != null && text(responseSchema) !== text(outputTool.parameters)) {
    sections.push(contentSection('Output submission schema', outputTool.parameters));
  }
  const fields = {
    arguments: 'Tool arguments', result: 'Tool result', additional_content: 'Additional tool output',
    retry_feedback: 'Retry feedback', response_format: 'Response format',
    content: direction === 'output' ? 'Model response' : 'Input content',
  };
  for (const [key, label] of Object.entries(fields)) {
    if (value[key] !== undefined && value[key] !== null) sections.push(contentSection(label, value[key]));
  }
  if (Array.isArray(value.parts)) {
    for (const rawPart of value.parts) {
      const part = record(rawPart);
      if (part) sections.push(messagePart(part, true));
    }
  }
  return sections.length ? sections : [contentSection('Raw captured payload', raw)];
}
