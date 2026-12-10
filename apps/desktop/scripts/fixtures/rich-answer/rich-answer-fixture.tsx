import { useState } from 'react';
import { mountPage } from '../../ui-page/harness';
import { RichAnswer } from '../../../src/renderer/components/chat/RichAnswer';
import { SessionQuickSendProvider } from '../../../src/renderer/components/chat/SessionQuickSendContext';

const nodes = [
  { id: 'title', kind: 'heading', props: { text: '周末去哪儿' } },
  { id: 'where', kind: 'select', props: { label: '目的地', default: '公园', options: [{ label: '公园', value: '公园' }, { label: '博物馆', value: '博物馆' }] } },
  { id: 'note', kind: 'input', props: { label: '补充要求', default: '慢慢逛，不赶时间' } },
  { id: 'send', kind: 'button', props: { label: '请帮我安排', send: { op: 'concat', args: ['请安排周末去', { ref: 'where' }, '。', { ref: 'note' }] } } },
];
function answerSource(overLimit: boolean) {
  return nodes.map((node, i) => JSON.stringify({
    version: 1, seq: i + 1, op: 'create', ...node,
    props: overLimit && node.id === 'send'
      ? { ...node.props, send: { op: 'concat', args: Array.from({ length: 33 }, () => ({ ref: 'where' })) } }
      : node.props,
  })).join('\n');
}
const invalidImageSource = JSON.stringify({ version: 1, seq: 1, op: 'create', id: 'image', kind: 'image', props: { src: 'aibert-media://__SCALE__', alt: '图片对比' } });
const choiceSource = [
  { id: 'choices', kind: 'grid', props: { columns: 3 } },
  { id: 'short', kind: 'button', parent: 'choices', props: { label: '采用摘要', send: '请采用摘要。' } },
  { id: 'long', kind: 'button', parent: 'choices', props: {
    label: 'ReviewDesktopCompatibilityAndProviderAccess 先核对权限再发布',
    send: '请先核对兼容性。',
  } },
  { id: 'later', kind: 'button', parent: 'choices', props: { label: '晚些处理', send: '请晚些处理。' } },
].map((node, i) => JSON.stringify({ version: 1, seq: i + 1, op: 'create', ...node })).join('\n');

function Example({ readOnly, variant }: { readOnly: boolean; variant: string }) {
  const choices = variant.startsWith('choices');
  const source = choices ? choiceSource : variant.startsWith('invalid-image')
    ? invalidImageSource : answerSource(variant === 'argument-limit');
  const [messages, setMessages] = useState<string[]>([]);
  return <main style={{ padding: 16, maxWidth: choices ? 760 : 560, margin: '0 auto' }}>
    <SessionQuickSendProvider value={readOnly ? null : { send: async text => { setMessages(current => [...current, text]); return true; } }}>
      <RichAnswer source={source} complete stateKey={`${variant}:${readOnly}`} renderMarkdown={text => <p>{text}</p>} />
    </SessionQuickSendProvider>
    <div data-testid="sent-messages">{messages.map((text, i) => <p key={i}>{text}</p>)}</div>
  </main>;
}
mountPage({ render: ctx => <Example readOnly={ctx.case.endsWith('readonly')} variant={ctx.case} /> });
