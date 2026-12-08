async (page) => {
  const players = [page]
  const frame = (target) => target.locator('iframe[title="Jubbio okey101"]').contentFrame()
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
  if (JSON.stringify(counts) !== '[22,21,21,21]') throw new Error(`Invalid deal ${counts}`)
  const hand = await frame(page).locator('.rack .tile').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))
  const response = await page.request.post('http://127.0.0.1:5090/test/restart-worker', { headers: { 'X-Test-Key': 'local-fixture-only' } })
  if (!response.ok()) throw new Error('Worker restart failed')
  // Actual worker is killed without releasing its lease. Existing clients retry
  // automatically; a new worker acquires authority only after the fence expires.
  await frame(page).getByRole('status').filter({ hasText: /^connected$/ }).waitFor({ timeout: 35000 })
  await frame(page).locator('.rack .tile').first().click()
  await frame(page).getByRole('button', { name: 'Taş at', exact: true }).click()
  await frame(players[1]).getByRole('button', { name: 'Ortadan çek', exact: true }).waitFor()
  await frame(players[1]).getByRole('button', { name: 'Ortadan çek', exact: true }).click()
  await frame(players[1]).getByRole('button', { name: 'Taş at', exact: true }).waitFor()
  const retained = await frame(page).locator('.rack .tile').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))
  if (retained.length !== 21 || retained.some(tile => !hand.includes(tile))) throw new Error('Private hand did not survive restart')
  if ((await frame(page).getByRole('alert').innerText()).trim()) throw new Error('Player 1 command failed')
  if ((await frame(players[1]).getByRole('alert').innerText()).trim()) throw new Error('Player 2 command failed')
  console.log(JSON.stringify({ initialHandCounts: counts, privateHandRetained: true, workerCrashRecovered: true, turnAndDrawAfterRestart: true }))
}
