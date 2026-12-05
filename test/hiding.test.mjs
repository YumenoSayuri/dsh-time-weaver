// Regression test for the live row-hiding driver in client.js.
//
// Loads the ACTUAL client.js that the profile serves (package.json
// exports["./client"]), extracts the DOM-native driver region, and exercises it
// against a minimal DOM shim. The historical version of this test pointed at
// lib/client.js 鈥?a dead copy that is never loaded 鈥?so it could pass while the
// shipped driver stayed broken.
//
// Run: node test/hiding.test.mjs   (no dependencies)

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = join(HERE, '..', 'client.js')
const src = readFileSync(SRC, 'utf8')

const regionStart = src.indexOf('// ------------------------------------------------ DOM Hiding Driver --')
const regionEnd = src.indexOf('function fmtClock(time) {')
if (regionStart < 0 || regionEnd < 0) {
  console.error('FAIL: could not locate the driver region in client.js')
  process.exit(1)
}
const region = src.slice(regionStart, regionEnd)

// ------------------------------------------------------------------- dom ---
function makeEl(attrs) {
  const m = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]))
  const el = {
    _text: attrs.__text ?? '',
    children: [],
    nodeType: 1,
    tagName: attrs.__tag ?? 'DIV',
    style: {},
    parentElement: null,
    get className() {
      return m.get('class') ?? ''
    },
    get childNodes() {
      return el.children
    },
    getAttribute: (k) => (m.has(k) ? m.get(k) : null),
    setAttribute: (k, v) => m.set(k, String(v)),
    removeAttribute: (k) => m.delete(k),
    hasAttribute: (k) => m.has(k),
    appendChild(child) {
      child.parentElement = el
      el.children.push(child)
      return child
    },
    closest(sel) {
      let cur = el
      while (cur) {
        if (sel === '[data-turn-process-inline]' && cur.hasAttribute('data-turn-process-inline')) return cur
        if (sel === '[data-chat-flow-key]' && cur.hasAttribute('data-chat-flow-key')) return cur
        cur = cur.parentElement
      }
      return null
    },
    querySelector() {
      return null
    },
    querySelectorAll(sel) {
      const out = []
      const walk = (node) => {
        for (const kid of node.children) {
          if (sel === 'div[class*="markdown"]') {
            if (kid.tagName === 'DIV' && kid.className.includes('markdown') && !kid.closest('[data-turn-process-inline]')) out.push(kid)
          } else if (sel === '[data-turn-process-inline]') {
            if (kid.hasAttribute('data-turn-process-inline')) out.push(kid)
          } else if (sel === '[data-tw-collapsed]') {
            if (kid.hasAttribute('data-tw-collapsed')) out.push(kid)
          }
          walk(kid)
        }
      }
      walk(el)
      return out
    },
  }
  Object.defineProperty(el, 'textContent', {
    get() {
      if (el.children.length === 0) return el._text
      return el.children.map((c) => c.textContent).join('')
    },
    set(v) {
      el.children.length = 0
      el._text = String(v)
    },
  })
  return el
}

// A rendered reply: the flow row wraps a markdown container holding the text.
function replyRow(attrs, text) {
  const row = makeEl({ 'data-chat-flow-key': attrs.__key ?? 'a', ...attrs })
  const body = makeEl({ __text: text })
  row.appendChild(body)
  row._body = body
  return row
}

// A DSH 0.2.1 answer row: MarkdownText blocks inside the flow row.
function markdownRow(attrs, paragraphs) {
  const row = makeEl({ 'data-chat-flow-key': attrs.__key ?? 'm', ...attrs })
  const md = makeEl({ class: '_x_markdown' })
  for (const text of paragraphs) md.appendChild(makeEl({ __tag: 'P', __text: text }))
  row.appendChild(md)
  row._md = md
  return row
}

const USER = (seq, key) => makeEl({ 'data-chat-flow-key': key, 'data-chat-flow-kind': 'user', 'data-xsj-seq': String(seq) })
const ASST = (key) => makeEl({ 'data-chat-flow-key': key, 'data-chat-flow-kind': 'assistant-step' })
// An assistant row carrying the stamped seq (what the shadow view supplies).
const ASST_SEQ = (seq, key) => makeEl({ 'data-chat-flow-key': key, 'data-chat-flow-kind': 'assistant-step', 'data-xsj-seq': String(seq) })
const TOOL = (key) => makeEl({ 'data-chat-flow-key': key, 'data-chat-flow-kind': 'tool-call' })

let flow = []
const doc = {
  createElement: (tag) => makeEl({ __tag: String(tag).toUpperCase() }),
  querySelectorAll: (sel) => {
    if (sel === '[data-chat-flow-key]') return flow.filter((r) => r.hasAttribute('data-chat-flow-key'))
    if (sel === '[data-xsj-seq]') return flow.filter((r) => r.hasAttribute('data-xsj-seq'))
    if (sel.indexOf('data-chat-flow-kind') !== -1 || sel.indexOf('data-turn-process-answer') !== -1) {
      return flow.filter((r) => ['assistant-step', 'turn-process'].includes(r.getAttribute('data-chat-flow-kind')) || r.hasAttribute('data-turn-process-answer'))
    }
    if (sel.indexOf(',') !== -1) return flow.filter((r) => r.hasAttribute('data-chat-flow-key') || r.hasAttribute('data-xsj-seq'))
    return []
  },
}

const states = new Map()
const shim = { window: { dispatchEvent() {} } }

// Minimal React / MarkdownText / react-dom stubs: the edit layer renders the
// host MarkdownText component, so the test records the element it was asked to
// render and exposes its text on the layer.
function Component(props) {
  this.props = props
  this.state = {}
}
Component.prototype.setState = function (patch) {
  this.state = Object.assign({}, this.state, patch)
}
const ReactStub = {
  createElement: (type, props, ...children) => ({
    type,
    props: Object.assign({}, props, { children: children.length === 1 ? children[0] : children }),
  }),
  Component,
}
const UiStub = { MarkdownText: function MarkdownText() {} }
function markdownTextOf(node) {
  if (!node) return null
  if (node.props && typeof node.props.text === 'string') return node.props.text
  const children = node.props && node.props.children
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = markdownTextOf(child)
      if (found !== null) return found
    }
  } else if (children && typeof children === 'object') {
    return markdownTextOf(children)
  }
  return null
}
function hasMarkdownNode(node) {
  if (!node) return false
  if (node.type === UiStub.MarkdownText) return true
  const children = node.props && node.props.children
  if (Array.isArray(children)) return children.some(hasMarkdownNode)
  return children && typeof children === 'object' ? hasMarkdownNode(children) : false
}
const ReactDOMStub = {
  createRoot: (el) => ({
    render(node) {
      el.__reactNode = node
      const text = markdownTextOf(node)
      el.textContent = text === null ? '' : text
    },
    unmount() {},
  }),
}
const labelsStub = { code: { copyLabel: '', copiedLabel: '', toolbarLabels: {} }, footnotes: '' }

const factory = new Function('document', 'store', 'window', 'post', 'React', 'UiPrimitives', 'ReactDOMClient', 'TW_MD_LABELS', 'TW_EDIT_VERSION', `
${region}
return { rwApply, rwRestoreAll, twApplyTexts };
`)
const D = factory(doc, states, shim.window, () => Promise.resolve(null), ReactStub, UiStub, ReactDOMStub, labelsStub, 'test')

// ------------------------------------------------------------------ cases --
// Rows: u0 a1 u2 a3 t3 u4 a5 鈥?only user rows carry a seq stamp.
function scene() {
  flow = [USER(0, 'u0'), ASST('a1'), USER(2, 'u2'), ASST('a3'), TOOL('t3'), USER(4, 'u4'), ASST('a5')]
}
const shown = () => flow.map((r) => (r.style.display === 'none' ? 'H' : '.')).join('')

let failed = 0
function check(label, got, want) {
  const ok = got === want
  if (!ok) failed++
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${label.padEnd(52)} ${got.padEnd(9)} (want ${want})`)
}

const setState = (sid, patch) => states.set(sid, { pending: null, ranges: [], edits: new Map(), userEdits: new Map(), retractions: new Map(), regenerates: new Set(), sourceTexts: new Map(), ...patch })

console.log('rewind row hiding - regression against client.js\n')

console.log('committed hidden range')
scene(); setState('s', { ranges: [{ start: 2, end: 5 }] })
D.rwApply('s')
check('answer rows follow their prompt', shown(), '..HHHHH')

console.log('\npending rewind (before send)')
scene(); setState('s', { pending: { targetSeq: 2, markSeq: 100 } })
D.rwApply('s')
check('tail hidden while the mark is pending', shown(), '..HHHHH')

console.log('\ncancel / idle')
scene(); setState('s')
D.rwApply('s')
check('everything visible', shown(), '.......')

console.log('\nidle short-circuit must still release hidden rows')
// rwApply 在「无任何状态」时会早退（它挂在 body 的 MutationObserver 上，
// 流式输出每帧都会触发）。但早退不能发生在「还有行被藏着」的时候 ——
// 取消回溯正是这条路径：状态刚清空，上一次隐藏留下的 display:none 还挂着。
scene(); setState('s', { ranges: [{ start: 2, end: 5 }] })
D.rwApply('s')
check('range hides the tail first', shown(), '..HHHHH')
setState('s')
D.rwApply('s')
check('clearing state releases the hidden rows', shown(), '.......')
// 再跑一次：此时既无状态、也没有隐藏行，走的是早退分支，屏幕不该变。
D.rwApply('s')
check('a second idle pass is a no-op', shown(), '.......')

console.log('\nprevious row state must not leak into the next row')
// Range [2,3] hides u2 and the assistant row after it. u4/a5 come after the
// range and previously inherited the previous row's hidden verdict.
scene(); setState('s', { ranges: [{ start: 2, end: 3 }] })
D.rwApply('s')
check('rows after the range stay visible', shown(), '..HHH..')

console.log('\ndisjoint ranges')
scene(); setState('s', { ranges: [{ start: 0, end: 1 }, { start: 4, end: 5 }] })
D.rwApply('s')
check('two ranges', shown(), 'HH...HH')

console.log('\nregenerate stays an exact-seq match')
scene(); flow = [USER(0, 'u0'), ASST_SEQ(1, 'a1'), USER(2, 'u2')]
setState('s', { regenerates: new Set([1]) })
D.rwApply('s')
check('only the marked reply hides', shown(), '.H.')

console.log('\ncold load before /state answers')
scene(); states.delete('s')
D.rwApply('s')
check('nothing asserted (no flash)', shown(), '.......')

console.log('teardown')
scene(); setState('s', { ranges: [{ start: 2, end: 5 }] })
D.rwApply('s')
D.rwRestoreAll()
check('restore releases hidden rows', shown(), '.......')

console.log('\nedited reply text (short single-character reply)')
flow = [USER(0, 'u0'), replyRow({ 'data-chat-flow-kind': 'assistant-step', 'data-chat-turn': '1' }, '1')]
setState('s', { edits: new Map([[1, '2']]), sourceTexts: new Map([[1, '1']]) })
D.twApplyTexts('s')
check('"1" is rewritten to "2"', flow[1].textContent, '2')

console.log('\nedited reply text after a reload (no stamp, unique text)')
flow = [USER(0, 'u0'), replyRow({ 'data-chat-flow-kind': 'assistant-step', 'data-chat-turn': '1' }, 'original answer')]
setState('s', { edits: new Map([[1, 'rewritten answer']]), sourceTexts: new Map([[1, 'original answer']]) })
D.twApplyTexts('s')
check('unique original text is located', flow[1].textContent, 'rewritten answer')

console.log('\nambiguous short text must not be guessed')
flow = [
  USER(0, 'u0'),
  replyRow({ 'data-chat-flow-kind': 'assistant-step', 'data-chat-turn': '1' }, '1'),
  replyRow({ 'data-chat-flow-kind': 'assistant-step', 'data-chat-turn': '2' }, '1'),
]
setState('s', { edits: new Map([[9, '2']]), sourceTexts: new Map([[9, '1']]) })
D.twApplyTexts('s')
check('two identical candidates stay untouched', flow[1].textContent + flow[2].textContent, '11')

console.log('\nturn scope disambiguates the same text')
setState('s', { edits: new Map([[9, '2']]), sourceTexts: new Map([[9, '1']]), turnBySeq: new Map([[9, 2]]) })
D.twApplyTexts('s')
check('only the turn-scoped row changes', flow[1].textContent + flow[2].textContent, '12')

console.log('\nreply text folded into a turn-process row')
flow = [USER(0, 'u0'), replyRow({ 'data-chat-flow-kind': 'turn-process', 'data-chat-turn': '3', 'data-turn-process-answer': '' }, 'folded answer')]
setState('s', { edits: new Map([[21, 'rewritten folded answer']]), sourceTexts: new Map([[21, 'folded answer']]), turnBySeq: new Map([[21, 3]]) })
D.twApplyTexts('s')
check('grouped reply is still rewritten', flow[1].textContent, 'rewritten folded answer')

console.log('\nDSH 0.2.1 folded turn: the controller row must not swallow the edit')
flow = [
  USER(0, 'u0'),
  replyRow({ 'data-chat-flow-kind': 'turn-process', 'data-chat-turn': '6', __key: 'c6' }, '已完成已完成，用时 25秒'),
  markdownRow({ 'data-chat-flow-kind': 'assistant-step', 'data-chat-turn': '6', 'data-turn-process-answer': '', __key: 'a6' }, ['第一段内容', '第二段内容']),
]
setState('s', {
  edits: new Map([[31, '改好的第一段\n\n**改好的第二段**']]),
  sourceTexts: new Map([[31, '第一段内容\n\n**第二段内容**']]),
  turnBySeq: new Map([[31, 6]]),
})
D.twApplyTexts('s')
check('controller header untouched', flow[1].textContent, '已完成已完成，用时 25秒')
const layer6 = flow[2]._md.children.find((c) => c.getAttribute('data-tw-edit-body') === '1')
check('answer block rewritten despite raw markdown', layer6 ? layer6.textContent : null, '改好的第一段\n\n**改好的第二段**')
check('original paragraphs hidden', flow[2]._md.children[0].style.display, 'none')
check('edit layer uses host MarkdownText', String(hasMarkdownNode(layer6 && layer6.__reactNode)), 'true')
check('markdown syntax reaches MarkdownText', markdownTextOf(layer6 && layer6.__reactNode), '改好的第一段\n\n**改好的第二段**')

console.log('\ncontroller row after the answer row')
flow = [
  USER(0, 'u0'),
  markdownRow({ 'data-chat-flow-kind': 'assistant-step', 'data-chat-turn': '7', 'data-turn-process-answer': '', __key: 'a7' }, ['旧答案']),
  replyRow({ 'data-chat-flow-kind': 'turn-process', 'data-chat-turn': '7', __key: 'c7' }, '已完成已完成，用时 8秒'),
]
setState('s', { edits: new Map([[32, '新答案']]), sourceTexts: new Map([[32, '旧答案']]), turnBySeq: new Map([[32, 7]]) })
D.twApplyTexts('s')
const layer7 = flow[1]._md.children.find((c) => c.getAttribute('data-tw-edit-body') === '1')
check('answer row still wins', layer7 ? layer7.textContent : null, '新答案')
check('controller stays intact', flow[2].textContent, '已完成已完成，用时 8秒')

console.log('\nexpanded answer row without the compact-answer marker')
flow = [
  USER(0, 'u0'),
  markdownRow({ 'data-chat-flow-kind': 'assistant-step', 'data-chat-turn': '8', __key: 'a8' }, ['展开态旧答案']),
]
setState('s', { edits: new Map([[33, '展开态新答案']]), sourceTexts: new Map([[33, '展开态旧答案']]), turnBySeq: new Map([[33, 8]]) })
D.twApplyTexts('s')
const layer8 = flow[1]._md.children.find((c) => c.getAttribute('data-tw-edit-body') === '1')
check('assistant-step answer is rewritten', layer8 ? layer8.textContent : null, '展开态新答案')

console.log('\nretracted reply leaves the transcript')
flow = [USER(0, 'u0'), replyRow({ 'data-chat-flow-kind': 'assistant-step', 'data-chat-turn': '1', __key: 'r1' }, 'long reply text')]
setState('s', { retractions: new Map([[1, '.']]), edits: new Map(), sourceTexts: new Map([[1, 'long reply text']]) })
D.rwApply('s')
check('retracted row is hidden, not rewritten', shown(), '.H')
check('the reply text is untouched on screen', flow[1].textContent, 'long reply text')

console.log('\nre-applying is idempotent')
D.rwApply('s')
check('no drift on the second pass', shown(), '.H')

console.log('\nedited multi-line text keeps its line breaks')
flow = [USER(0, 'u0'), replyRow({ 'data-chat-flow-kind': 'assistant-step', 'data-chat-turn': '2', __key: 'r2' }, 'first paragraph')]
setState('s', { edits: new Map([[2, 'first paragraph\n\nsecond paragraph']]), sourceTexts: new Map([[2, 'first paragraph']]), turnBySeq: new Map([[2, 2]]) })
D.rwApply('s')
const layer2 = flow[1]._body.children.find((c) => c.getAttribute('data-tw-edit-body') === '1')
check('markdown renderer receives line breaks', markdownTextOf(layer2 && layer2.__reactNode), 'first paragraph\n\nsecond paragraph')
check('edited text applied', flow[1].textContent, 'first paragraph\n\nsecond paragraph')

console.log('\nregenerated reply is hidden once located by its text')
flow = [USER(0, 'u0'), replyRow({ 'data-chat-flow-kind': 'assistant-step', 'data-chat-turn': '4', __key: 'r4' }, 'the reply being redone')]
setState('s', { regenerates: new Set([7]), sourceTexts: new Map([[7, 'the reply being redone']]), turnBySeq: new Map([[7, 4]]) })
D.rwApply('s')
check('the regenerated row leaves the transcript', shown(), '.H')
check('the row is anchored to its seq', flow[1].getAttribute('data-tw-seq'), '7')

console.log('\nregenerated reply with no usable text still resolves by turn')
// The stored original text never matches what the row actually renders
// (reasoning/tool chrome included) — the turn anchor must carry it alone.
flow = [USER(0, 'u0'), replyRow({ 'data-chat-flow-kind': 'turn-process', 'data-chat-turn': '5', __key: 'r5' }, 'rendered answer with extras')]
setState('s', { regenerates: new Set([12]), sourceTexts: new Map([[12, 'a completely different stored text']]), turnBySeq: new Map([[12, 5]]) })
D.rwApply('s')
check('turn anchor alone hides the row', shown(), '.H')
check('no text was rewritten', flow[1].textContent, 'rendered answer with extras')

console.log('\nrepeated passes stay stable (no flicker)')
D.rwApply('s'); D.rwApply('s')
check('still hidden on later passes', shown(), '.H')

// ------------------------------------------------- editing a user prompt --
// A user bubble is stamped with its own seq and its text is located by content,
// so an attachment sharing the bubble keeps rendering.
function userBubbleRow(seq, key, text) {
  const row = makeEl({ 'data-chat-flow-key': key, 'data-chat-flow-kind': 'user', 'data-xsj-seq': String(seq) })
  const factory = makeEl({ class: 'tw-factory' })
  const bubble = makeEl({ class: 'tw-bubble' })
  const body = makeEl({ class: 'tw-text', __text: text })
  bubble.appendChild(body)
  factory.appendChild(bubble)
  row.appendChild(factory)
  row._factory = factory
  row._bubble = bubble
  row._bodyEl = body
  return row
}
const editLayerIn = (el) => el.children.find((c) => c.getAttribute && c.getAttribute('data-tw-edit-body') === '1')

console.log('\nediting a sent user prompt')
flow = [userBubbleRow(0, 'u0', '原始提问'), ASST('a1')]
setState('s', { userEdits: new Map([[0, '改过的提问']]), sourceTexts: new Map([[0, '原始提问']]) })
D.twApplyTexts('s')
check('the prompt text is rewritten', editLayerIn(flow[0]._bodyEl)?.textContent, '改过的提问')
check('the bubble keeps its single text node', String(flow[0]._bubble.children.length), '1')

console.log('\nuser prompt edit keeps attachments')
flow = [userBubbleRow(0, 'u0', '看看这张图'), ASST('a1')]
const attachedImage = makeEl({ __tag: 'IMG', class: 'tw-image' })
flow[0]._bubble.appendChild(attachedImage)
setState('s', { userEdits: new Map([[0, '看看这张截图']]), sourceTexts: new Map([[0, '看看这张图']]) })
D.twApplyTexts('s')
check('the attachment stays visible', String(attachedImage.style.display), 'undefined')
check('the prompt text still changes', editLayerIn(flow[0]._bodyEl)?.textContent, '看看这张截图')

console.log('\nuser prompt edit is idempotent')
D.twApplyTexts('s')
const userLayers = flow[0]._bodyEl.children.filter((c) => c.getAttribute && c.getAttribute('data-tw-edit-body') === '1')
check('no duplicate edit layer', String(userLayers.length), '1')

console.log('\nuser text stays literal (no markdown rendering)')
flow = [userBubbleRow(0, 'u0', 'a*b*c'), ASST('a1')]
setState('s', { userEdits: new Map([[0, '2*3=6']]), sourceTexts: new Map([[0, 'a*b*c']]) })
D.twApplyTexts('s')
const literalLayer = editLayerIn(flow[0]._bodyEl)
check('asterisks survive verbatim', literalLayer?.textContent, '2*3=6')
check('no MarkdownText render for user text', String(hasMarkdownNode(literalLayer && literalLayer.__reactNode)), 'false')

console.log('\nuser prompt whose rendered text drifted still gets the edit')
flow = [userBubbleRow(0, 'u0', '渲染后的样子'), ASST('a1')]
setState('s', { userEdits: new Map([[0, '新内容']]), sourceTexts: new Map([[0, '完全不同的原文']]) })
D.twApplyTexts('s')
check('the text container is rewritten', editLayerIn(flow[0]._bodyEl)?.textContent, '新内容')
check('the bubble chrome survives', String(flow[0]._bubble.style.display), 'undefined')
check('the bubble keeps one child', String(flow[0]._factory.children.length), '1')

console.log('\nreplaying an edit must not stack layers or hide the bubble')
flow = [userBubbleRow(0, 'u0', '原始提问'), ASST('a1')]
setState('s', { userEdits: new Map([[0, '改过的提问']]), sourceTexts: new Map([[0, '原始提问']]) })
D.twApplyTexts('s')
// The second pass can no longer find the original text: the edit layer holds
// the only copy. It must resolve by its seq tag, not by content.
D.twApplyTexts('s')
D.twApplyTexts('s')
const replayLayers = []
const collectLayers = (el) => {
  for (const kid of el.children) {
    if (kid.getAttribute && kid.getAttribute('data-tw-edit-body') === '1') replayLayers.push(kid)
    collectLayers(kid)
  }
}
collectLayers(flow[0])
check('only one edit layer after replays', String(replayLayers.length), '1')
check('the bubble stays visible', String(flow[0]._bubble.style.display), 'undefined')
check('the factory keeps one child', String(flow[0]._factory.children.length), '1')
check('the text still reads the edit', replayLayers[0]?.textContent, '改过的提问')

console.log('\nan unstamped prompt is never guessed at')
const orphanRow = userBubbleRow(9, 'u9', '别的消息')
orphanRow.removeAttribute('data-xsj-seq')
flow = [orphanRow, ASST('a1')]
setState('s', { userEdits: new Map([[0, '不该出现']]), sourceTexts: new Map([[0, '别的消息']]) })
D.twApplyTexts('s')
check('no edit layer is invented', String(orphanRow.children.length), '1')

console.log('\nuser bubble width guards')
check('stack has a definite width', String(/\.tw-stack\{[^}]*width:100%/.test(src)), 'true')
check('factory has a definite width', String(/\.tw-factory\{[^}]*width:100%/.test(src)), 'true')
check('factory right-aligns the host stack', String(/\.tw-factory\{[^}]*align-items:flex-end/.test(src)), 'true')
// The percentage width cap must live on the fallback bubble, not on .tw-stack:
// factory content is the native userStack, which carries the same
// min(chat-width * .702, 82%) cap itself. Capping .tw-stack as well nests the
// 82% term twice and narrows long bubbles to ~82% of the native width.
check('stack carries no width cap', String(/\.tw-stack\{[^}]*max-width/.test(src)), 'false')
check('the fallback bubble carries the width cap', String(/\.tw-bubble\{[^}]*max-width:min\(calc\(var\(--dsh-chat-content-width,748px\) \* \.702\),82%\)/.test(src)), 'true')

console.log(failed === 0 ? '\nall checks passed' : `\n${failed} check(s) FAILED`)
process.exit(failed === 0 ? 0 : 1)
