// Opens a viewer link. Guests name themselves first (blank keeps "Viewer N");
// signed-in viewers and browsers that remember a name join straight away.
export async function openViewer(page, url, name = '') {
  await page.goto(url)
  await page.waitForFunction(() => document.querySelector('#expert-status')?.textContent !== 'Create a room or enter a room code')
  const form = page.locator('#guest-name-form')
  if (await form.isHidden()) return
  if (name) await page.locator('#guest-name').fill(name)
  await form.getByRole('button', {name: 'Join', exact: true}).click()
}
