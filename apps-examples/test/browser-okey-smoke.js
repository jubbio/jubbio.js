async (page) => {
  const players = [page]
  const frame = (target) => target.locator('iframe[title="Jubbio okey"]').contentFrame()
  await page.goto('http://127.0.0.1:5030')
  await frame(page).getByRole('button', { name: 'Oda oluştur', exact: true }).click()
  await frame(page).getByRole('button', { name: 'Oluştur', exact: true }).click()
  await frame(page).getByRole('button', { name: 'Oyna', exact: true }).click()
  await frame(page).getByRole('button', { name: 'Hazırım', exact: true }).click()
  for (let index = 1; index < 4; index++) {
    const other = await page.context().newPage()
    await other.goto(`http://127.0.0.1:${5030 + index}`)
    await frame(other).getByRole('button', { name: 'Oyna', exact: true }).click()
    await frame(other).getByRole('button', { name: 'Hazırım', exact: true }).click()
    players.push(other)
  }
  const counts = []
  for (const target of players) {
    await frame(target).locator('.rack .tile').first().waitFor()
    counts.push(await frame(target).locator('.rack .tile').count())
  }
  if (JSON.stringify(counts) !== '[15,14,14,14]') throw new Error(`Invalid deal ${counts}`)
  await frame(page).locator('.rack .tile').first().click()
  await frame(page).getByRole('button', { name: 'Taş at', exact: true }).click()
  await frame(players[1]).getByRole('button', { name: 'Ortadan çek', exact: true }).click()
  await frame(players[1]).getByRole('button', { name: 'Taş at', exact: true }).waitFor()
  await page.reload()
  await frame(page).getByRole('button', { name: 'Devam et', exact: true }).click()
  await frame(page).locator('.rack .tile').first().waitFor()
  if ((await frame(page).locator('.rack .tile').count()) !== 14)
    throw new Error('Hand restore failed')
  for (const target of players) {
    if ((await frame(target).getByRole('alert').innerText()).trim())
      throw new Error('Okey UI error')
  }
}
