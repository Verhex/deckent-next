import { test } from 'node:test';
import assert from 'node:assert/strict';
import { append, escapeAction, blocks } from '../src/chat.js';

test('deltas join, tools follow their call, decisions replace a single waiting row and details stay separate', () => {
  const chat = [{kind:'text', text:'a'}, {kind:'text',text:'b'}, {kind:'tool.started',callId:'c',name:'read'},
    {kind:'approval.requested',approvalId:'a'}, {kind:'tool.output',callId:'c',text:'output'}, {kind:'approval.settled',approvalId:'a',outcome:'deny'},
    {kind:'tool.finished',callId:'c',status:'denied'}, {kind:'usage',promptTokens:0}].reduce(append, []);
  assert.equal(chat[0].text,'ab');
  assert.equal(chat[1].output,'output');
  assert.equal(chat[1].status,'denied');
  assert.equal(chat[2].outcome,'deny');
  assert.equal(chat[3].detail,true);
  assert.equal(chat.length,4);
  assert.equal(escapeAction(true,true),'close');
  assert.equal(escapeAction(false,true),'cancel');
  assert.equal(escapeAction(false,false),null);
});
test('markup stays text, incomplete fences are safe and headings and lists keep their roles', () => {
  const parsed=blocks('# Hi\n- One\n- Two\n\n```html\n<script>alert(1)</script>');
  assert.deepEqual(parsed.map(b=>b.type),['heading','list','code']);
  assert.equal(parsed[2].text,'<script>alert(1)</script>');
});
