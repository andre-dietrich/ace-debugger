import { test, expect, type Page } from '@playwright/test'

const status = (page: Page) => page.locator('.acedbg-status')
const gutter = (page: Page, line: number) => page.locator('.ace_gutter-cell', { hasText: new RegExp(`^${line}$`) })

test.beforeEach(async ({ page }) => {
  page.on('pageerror', error => {
    throw error
  })
  await page.goto('/')
})

test('breakpoint, run, step, variable changes', async ({ page }) => {
  await gutter(page, 3).click()
  await expect(page.locator('.ace_gutter-cell.acedbg-breakpoint')).toHaveCount(1)
  await page.getByRole('button', { name: 'Start' }).click()
  await expect(status(page)).toHaveText(/Stopped at line 5/)
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(status(page)).toHaveText('Stopped at line 3 in square')
  await expect(page.locator('.ace_gutter-cell.acedbg-current-gutter')).toHaveText('3')
  await expect(page.locator('.acedbg-current-line')).toBeVisible()
  const result = page.getByRole('treeitem', { name: /^result/ })
  await expect(result).toContainText('1')
  await page.screenshot({ path: 'test-results/light.png' })
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(result).toContainText('4 *')
  await expect(result).toHaveClass(/acedbg-changed/)

  await page.getByRole('option', { name: /program/ }).click()
  await expect(page.locator('.ace_gutter-cell.acedbg-frame-gutter')).toHaveText('7')
  await page.locator('#theme').selectOption('monokai')
  await expect(page.locator('.acedbg-panel')).toHaveClass(/acedbg-dark/)
  await page.screenshot({ path: 'test-results/dark.png' })

  await page.getByRole('button', { name: 'Stop' }).click()
  await expect(status(page)).toHaveText('Program finished')
  await expect(page.locator('.acedbg-frame-line, .acedbg-current-line')).toHaveCount(0)
})

test('keys work in the editor, which cannot be edited during a session', async ({ page }) => {
  await page.locator('.ace_content').click()
  await page.keyboard.press('Control+Home')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('F9')
  await expect(gutter(page, 2)).toHaveClass(/acedbg-breakpoint/)
  await page.keyboard.press('F5')
  await expect(status(page)).toHaveText(/Stopped at line 5/)
  await page.keyboard.press('x')
  await expect(page.locator('.ace_line').first()).toHaveText('function square(x) {')
  await page.keyboard.press('F10')
  await expect(status(page)).toHaveText(/Stopped at line 6/)
  await page.keyboard.press('F5')
  await expect(status(page)).toHaveText('Stopped at line 2 in square')
  await page.keyboard.press('F9')
  await page.keyboard.press('Shift+F11')
  await expect(status(page)).toHaveText(/Stopped at line 7/)
  await page.keyboard.press('Shift+F5')
  await expect(status(page)).toHaveText('Program finished')
  await page.keyboard.press('x')
  await expect(page.locator('.ace_content')).toContainText('x')
})

test('the buttons stay where they are', async ({ page }) => {
  await page.getByRole('button', { name: 'Start' }).click()
  await expect(status(page)).toHaveText(/line 5/)
  const box = () => page.getByRole('button', { name: 'Step into' }).boundingBox()
  const before = await box()
  await gutter(page, 3).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(status(page)).toHaveText('Stopped at line 3 in square')
  expect(await box()).toEqual(before)
})

test('breakpoints are visible next to compiler messages', async ({ page }) => {
  await page.evaluate(() => {
    ;(document.getElementById('editor') as any).env.editor.session.setAnnotations([{ row: 2, type: 'error', text: 'x' }])
  })
  await gutter(page, 3).click()
  const cell = page.locator('.ace_gutter-cell.ace_error')
  await expect(cell).toHaveClass(/acedbg-breakpoint/)
  const mark = await cell.evaluate(e => {
    const { backgroundColor, left, width, height, transform } = getComputedStyle(e, '::after')
    const right = parseFloat(left) + parseFloat(width) + new DOMMatrix(transform).e
    return { backgroundColor, right, height: parseFloat(height) }
  })
  expect(mark.backgroundColor).toBe('rgb(209, 50, 43)')
  // the icon of the message starts 4px from the edge
  expect(mark.right).toBeLessThanOrEqual(4)
  expect(mark.height).toBeGreaterThan(10)
  await page.screenshot({ path: 'test-results/annotation.png' })
})

test('a session with the keyboard only', async ({ page }) => {
  const said = page.locator('.acedbg-announcer')
  await expect(said).toHaveAttribute('aria-live', 'polite')
  await page.locator('.ace_text-input').focus()
  await page.keyboard.press('F9')
  await expect(said).toHaveText('Breakpoint set, line 1')
  await page.keyboard.press('F9')
  await expect(said).toHaveText('Breakpoint removed, line 1')
  await page.keyboard.press('F5')
  await expect(said).toHaveText('Line 5 in (program): var sum = 0;')
  await page.keyboard.press('F10')
  await expect(said).toHaveText('Line 6 in (program): for (var i = 1; i <= 3; i++) {. Changed: sum 0')
  // the cursor is there, too
  const row = await page.evaluate(() => (document.getElementById('editor') as any).env.editor.getCursorPosition().row)
  expect(row).toBe(5)

  const scope = page.getByRole('treeitem', { name: 'Global' })
  await scope.focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('F10')
  await expect(said).toHaveText(/^Line 7 in \(program\): sum = sum \+ square\(i\);/)
  await expect(page.getByRole('treeitem', { name: /^square/ })).toBeFocused()
  await page.keyboard.press('Shift+F5')
  await expect(said).toHaveText('Program finished')
})

test('shows a line that is hidden in a fold', async ({ page }) => {
  await page.locator('.ace_fold-widget').first().click()
  await expect(page.locator('.ace_line', { hasText: 'return result' })).toHaveCount(0)
  await page.evaluate(() => (document.getElementById('editor') as any).env.editor.focus())
  await page.keyboard.press('F5')
  await page.keyboard.press('F10')
  await page.keyboard.press('F10')
  await page.keyboard.press('F11')
  await expect(status(page)).toHaveText(/line 2 in square/)
  await expect(page.locator('.ace_line', { hasText: 'return result' })).toHaveCount(1)
})

test('scrolls to the line where the program stops', async ({ page }) => {
  await page.evaluate(() => {
    const { editor } = (document.getElementById('editor') as any).env
    editor.session.setValue('var a = 1;\n'.repeat(90))
    editor.gotoLine(80, 0, false)
    editor.focus()
  })
  await page.keyboard.press('F9')
  await page.evaluate(() => (document.getElementById('editor') as any).env.editor.gotoLine(1, 0, false))
  await page.keyboard.press('F5')
  await expect(status(page)).toHaveText(/line 1 in/)
  await page.keyboard.press('F5')
  await expect(status(page)).toHaveText(/line 80 in/)
  await expect(page.locator('.acedbg-current-gutter')).toBeInViewport()
  await expect(page.locator('.acedbg-current-gutter')).toHaveText('80')
})

test('the active line of Ace does not cover the marked line', async ({ page }) => {
  await page.getByLabel('Theme').selectOption({ label: 'monokai' })
  await page.getByRole('button', { name: 'Start' }).click()
  await expect(status(page)).toHaveText(/line 5/)
  await expect(page.locator('.ace_active-line')).toHaveCount(1)
  const order = await page.evaluate(() => {
    const z = (selector: string) => Number(getComputedStyle(document.querySelector(selector)!).zIndex) || 0
    return z('.acedbg-current-line') - z('.ace_marker-layer .ace_active-line')
  })
  expect(order).toBeGreaterThan(0)
  await page.screenshot({ path: 'test-results/dark-current.png' })
})

test('breakpoints follow inserted lines in real Ace', async ({ page }) => {
  await gutter(page, 3).click()
  await page.locator('.ace_content').click()
  await page.keyboard.press('Control+Home')
  await page.keyboard.press('Enter')
  await expect(page.locator('.ace_gutter-cell.acedbg-breakpoint')).toHaveText('4')
})
