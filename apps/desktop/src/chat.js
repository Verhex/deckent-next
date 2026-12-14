export const escapeAction = (drawer, busy) => drawer ? 'close' : busy ? 'cancel' : null;

export function append(rows, event) {
  const { kind } = event;
  const last = rows.at(-1);
  if (['text', 'reasoning'].includes(kind) && last?.kind === kind) {
    return [...rows.slice(0,-1), { ...last, text: last.text + event.text }];
  }
  if (kind === 'approval.settled' || kind === 'tool.output' || kind === 'tool.finished') {
    const approval = kind === 'approval.settled';
    const at = rows.findLastIndex(row => approval ? row.kind === 'approval.requested' && row.approvalId === event.approvalId
      : row.kind === 'tool.started' && row.callId === event.callId);
    if (at >= 0) {
      const row = rows[at];
      return rows.with(at, kind === 'tool.output' ? { ...row, output: (row.output ?? '') + event.text }
        : { ...row, ...event, kind: row.kind });
    }
  }
  return [...rows, { ...event, detail: ['message','usage','context','compacted','done'].includes(kind) }];
}

// A small block grammar. Text is always a React text child, including HTML and link targets.
export function blocks(text) {
  const output = [];
  let code;
  for (const line of text.split(/\r?\n/u)) {
    if (line.startsWith('```')) {
      if (code) { output.push({ type:'code', text:code.join('\n') }); code = undefined; }
      else code = [];
    } else if (code) code.push(line);
    else if (/^#{1,6} /u.test(line)) output.push({ type:'heading', text:line.replace(/^#+ /u,'') });
    else if (/^[-*] /u.test(line)) {
      if (output.at(-1)?.type !== 'list') output.push({ type:'list', items:[] });
      output.at(-1).items.push(line.slice(2));
    } else if (line.trim()) output.push({ type:'paragraph', text:line });
  }
  if (code) output.push({ type:'code', text:code.join('\n') });
  return output;
}
