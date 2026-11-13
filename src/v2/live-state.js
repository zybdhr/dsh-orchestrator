const TEXT_LIMIT = 16000;
const TOOL_LIMIT = 100;
const nameOf = value => typeof value === 'string' && value.length <= 200 && !/[\x00-\x1f]/.test(value) ? value : '';

/** Store bounded display state separately from the final answer and verified evidence. */
export function updateLiveState(call, event, at = new Date().toISOString()) {
  if (!event || typeof event.type !== 'string') return false;
  const live = call.live ??= {phase: 'waiting', text: '', tools: [], lastActivityAt: at};
  live.lastActivityAt = at;
  if (event.type === 'text' && typeof event.text === 'string') {
    const text = live.text + event.text;
    if (!live.previewText && !live.truncated && text.length > TEXT_LIMIT) live.previewText = text.slice(0, 8000);
    live.truncated = live.truncated || text.length > TEXT_LIMIT;
    live.text = text.slice(-TEXT_LIMIT);
    live.phase = 'responding';
  } else if (event.type === 'tool-start' || event.type === 'tool-finish') {
    const id = nameOf(event.id), name = nameOf(event.name);
    if (!id || !name) return false;
    let tool = live.tools.find(tool => tool.id === id);
    if (!tool) {tool = {id, name, startedAt: at}; live.tools.push(tool);}
    tool.status = event.type === 'tool-start' ? 'running' : event.success === true ? 'completed' : 'failed';
    if (event.type === 'tool-finish') tool.endedAt = at;
    live.tools = live.tools.slice(-TOOL_LIMIT);
    live.phase = live.tools.some(tool => tool.status === 'running') ? 'tool' : 'waiting';
  } else if (event.type === 'model' && nameOf(event.model)) {
    live.model = event.model;
  } else if (event.type === 'activity') {
    if (event.phase === 'thinking') live.phase = 'thinking';
    else if (event.phase === 'tool-input') live.phase = 'tool';
    else live.phase = 'waiting';
  } else if (event.type === 'tool' && event.tool?.confirmed === true) {
    call.toolCalls = [...(call.toolCalls ?? []), event.tool].slice(-TOOL_LIMIT);
  }
  return true;
}

export function finishLiveState(call, at = new Date().toISOString()) {
  if (!call.live) return;
  call.live.phase = call.status;
  call.live.lastActivityAt = at;
  for (const tool of call.live.tools) if (tool.status === 'running') {
    tool.status = 'interrupted'; tool.endedAt = at;
  }
}
