import ace from 'ace-builds/src-noconflict/ace'
import 'ace-builds/src-noconflict/mode-javascript'
import 'ace-builds/src-noconflict/theme-monokai'
import 'ace-builds/src-noconflict/theme-textmate'
import { attachDebugger } from 'ace-debugger'
import { createJsInterpreterAdapter } from 'ace-debugger/adapters/js-interpreter'

const $ = (id: string) => document.getElementById(id)!

const editor = ace.edit('editor', {
  mode: 'ace/mode/javascript',
  theme: 'ace/theme/textmate',
  useWorker: false,
  value: `function square(x) {
  var result = x * x;
  return result;
}
var sum = 0;
for (var i = 1; i <= 3; i++) {
  sum = sum + square(i);
}
console.log('sum', sum);
`,
})
editor.clearSelection()

attachDebugger(editor, {
  ace,
  adapter: createJsInterpreterAdapter(),
  toolbarContainer: $('panel'),
  panelContainer: $('panel'),
  onOutput: ({ output }) => $('output').append(output),
  onStateChange: state => {
    if (state === 'starting') $('output').textContent = ''
  },
})

$('theme').addEventListener('change', event =>
  editor.setTheme(`ace/theme/${(event.target as HTMLSelectElement).value}`)
)
