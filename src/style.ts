import css from './style.css?inline'

const ID = 'acedbg-style'

export function injectStyles(doc: Document = document): void {
  if (doc.getElementById(ID)) return
  const style = doc.createElement('style')
  style.id = ID
  style.textContent = css
  // first, so that the styles of the host win
  doc.head.prepend(style)
}

export function removeStyles(doc: Document = document): void {
  doc.getElementById(ID)?.remove()
}
