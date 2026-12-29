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
  const dot = await cell.evaluate(e => getComputedStyle(e, '::after').backgroundColor)
  expect(dot).toBe('rgb(209, 50, 43)')
  await page.screenshot({ path: 'test-results/annotation.png' })
})

test('breakpoints follow inserted lines in real Ace', async ({ page }) => {
  await gutter(page, 3).click()
  await page.locator('.ace_content').click()
  await page.keyboard.press('Control+Home')
  await page.keyboard.press('Enter')
  await expect(page.locator('.ace_gutter-cell.acedbg-breakpoint')).toHaveText('4')
})
